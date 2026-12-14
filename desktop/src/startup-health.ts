/**
 * Helpers for reporting a failed Studio load from the shell.
 *
 * The retry page is the one place every load failure ends up, and it is shown
 * exactly when Studio (and its in-page reporting) is unavailable. These helpers
 * classify the failure, mint a short reference the user can read back to
 * support, and tell "this machine is offline" apart from "Studio is unreachable".
 */

import { randomBytes } from "node:crypto";
import type { DesktopTelemetryOutcome } from "../../shared/desktop-telemetry.ts";
import type { HostReleaseChannel } from "../../shared/desktop-contract.ts";
import { parseExplicitLoopbackOrigin } from "./env-switcher.ts";

// No 0/O, 1/I/L: the reference is read aloud and copied from screenshots.
const INCIDENT_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const INCIDENT_LENGTH = 8;

export function createIncidentId(bytes: Uint8Array = randomBytes(INCIDENT_LENGTH)): string {
  let out = "";
  for (let index = 0; index < INCIDENT_LENGTH; index += 1) {
    if (index === INCIDENT_LENGTH / 2) out += "-";
    out += INCIDENT_ALPHABET[(bytes[index] ?? 0) % INCIDENT_ALPHABET.length];
  }
  return out;
}

export type LoadFailureClass = {
  outcome: Extract<DesktopTelemetryOutcome, "timeout" | "network_error" | "error">;
  /** Whether a reachability check can say anything useful about this failure. */
  network: boolean;
};

export function classifyLoadFailure(code: string | undefined): LoadFailureClass {
  if (code === "NET_TIMEOUT") return { outcome: "timeout", network: true };
  if (code === "LOAD_FAILED" || code?.startsWith("NET_")) {
    return { outcome: "network_error", network: true };
  }
  return { outcome: "error", network: false };
}

/** A newer top-level load supersedes every earlier load's watchdog and error handling. */
export function createStudioLoadGeneration() {
  let generation = 0;
  return {
    begin(): () => boolean {
      const current = ++generation;
      return () => generation === current;
    },
  };
}

/** Electron may report an empty error code for a canceled overlapping load. */
export function isElectronNavigationAbort(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "errno" in error && error.errno === -3)
    return true;
  // Electron rejects some canceled loads with text only and no code or errno (#1386).
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message.startsWith("ERR_ABORTED (-3)");
}

/** A canceled navigation is not a load failure when its trusted document remains available. */
export function isRetainedDocumentLoadAbort(options: {
  error: unknown;
  previousUrl: string;
  currentUrl: string;
  studioOrigin: string;
}): boolean {
  if (!isElectronNavigationAbort(options.error)) return false;
  if (!options.previousUrl || options.previousUrl !== options.currentUrl) return false;
  const previous = URL.parse(options.previousUrl);
  return Boolean(
    previous &&
    previous.protocol === "https:" &&
    !previous.username &&
    !previous.password &&
    previous.origin === options.studioOrigin,
  );
}

export type ConnectivityVerdict =
  | "offline"
  | "studio_unreachable"
  | "local_unreachable"
  | "not_checked";

export function isLocalStudioRefusal(options: {
  code: string;
  targetUrl?: string;
  activeStudioUrl: string;
  channel: HostReleaseChannel;
}): boolean {
  if (options.code !== "NET_-102" || options.channel === "stable" || !options.targetUrl)
    return false;
  const target = parseExplicitLoopbackOrigin(options.targetUrl);
  return target !== null && target === parseExplicitLoopbackOrigin(options.activeStudioUrl);
}

export function studioLoadReportLevel(connectivity: ConnectivityVerdict): "warning" | "error" {
  return connectivity === "offline" || connectivity === "local_unreachable" ? "warning" : "error";
}

type ProbeFetch = (
  url: string,
  init: { method: "HEAD"; cache: "no-store"; signal: AbortSignal },
) => Promise<unknown>;

/**
 * Probes a host the shell already depends on (the release bucket). Any HTTP
 * response proves the network path works, so the failure is on the Studio side;
 * a transport error means the machine itself is offline or blocked.
 */
export async function probeConnectivity(
  referenceUrl: string,
  fetchImpl: ProbeFetch,
  timeoutMs = 3_000,
): Promise<"offline" | "studio_unreachable"> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetchImpl(referenceUrl, { method: "HEAD", cache: "no-store", signal: controller.signal });
    return "studio_unreachable";
  } catch {
    return "offline";
  } finally {
    clearTimeout(timer);
  }
}

/** Startup phases reported with the desktop launch transaction. */
export function buildStartupSpans(
  marks: {
    appStartupStartedAt: number;
    appReadyAt: number | null;
    windowCreatedAt: number | null;
    studioLoadStartedAt: number | null;
    domReadyAt: number | null;
    didFinishLoadAt: number | null;
  },
  outcome: "ok" | "timeout" | "network_error" | "error",
  finishedAt: number,
  errorCode?: string,
) {
  const spans: Array<{
    op: string;
    description: string;
    startMs: number;
    endMs: number;
    status?: "ok" | "deadline_exceeded" | "internal_error";
  }> = [];
  if (marks.appReadyAt !== null) {
    spans.push({
      op: "electron.ready",
      description: "Electron app.whenReady",
      startMs: marks.appStartupStartedAt,
      endMs: marks.appReadyAt,
    });
  }
  if (marks.appReadyAt !== null && marks.windowCreatedAt !== null) {
    spans.push({
      op: "window.create",
      description: "Create main BrowserWindow",
      startMs: marks.appReadyAt,
      endMs: marks.windowCreatedAt,
    });
  }
  if (marks.studioLoadStartedAt !== null) {
    if (marks.domReadyAt !== null) {
      spans.push({
        op: "studio.dom_ready",
        description: "Studio DOM ready",
        startMs: marks.studioLoadStartedAt,
        endMs: marks.domReadyAt,
      });
    }
    if (marks.didFinishLoadAt !== null) {
      spans.push({
        op: "studio.did_finish_load",
        description: "Studio did-finish-load",
        startMs: marks.domReadyAt ?? marks.studioLoadStartedAt,
        endMs: marks.didFinishLoadAt,
      });
    }
    spans.push({
      op: "studio.load",
      description:
        outcome === "ok" ? "Studio load to ready" : `Studio load failed (${errorCode ?? outcome})`,
      startMs: marks.studioLoadStartedAt,
      endMs: finishedAt,
      status:
        outcome === "ok" ? "ok" : outcome === "timeout" ? "deadline_exceeded" : "internal_error",
    });
  }
  return spans;
}

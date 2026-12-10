import { shell, type BrowserWindow } from "electron";
import {
  DesktopAuthHandoffManager,
  probeDesktopHandoffSupport,
  sanitizeAuthReturnPath,
  verifyElectronSessionDelivered,
} from "./auth-handoff.ts";
import type { DesktopAnalyticsOutbox } from "./analytics-outbox.ts";
import type { DesktopLogger } from "./logger.ts";
import type { DesktopSentryReporter } from "./sentry.ts";
import type { DesktopTelemetryCollector } from "./telemetry.ts";

import { createOdLoginStartGate, shouldRetainOdDocumentAfterLogin } from "./od-login.ts";

export function createDesktopAuthRuntime(deps: {
  getMainWindow(): BrowserWindow | null;
  getPricingUrl(): string | undefined;
  resolveStudioOrigin(): string;
  isOdShellPrototypeActive(): boolean;
  isTransitioning(): boolean;
  getAuthFallback(): boolean;
  setAuthFallback(active: boolean): void;
  focusOrRestoreMainWindow(): void;
  loadStudioIntoMainWindow(path?: string): Promise<void>;
  logger: DesktopLogger;
  telemetry: DesktopTelemetryCollector;
  analytics: DesktopAnalyticsOutbox;
  desktopSentry: DesktopSentryReporter;
}) {
  const {
    resolveStudioOrigin,
    isOdShellPrototypeActive,
    focusOrRestoreMainWindow,
    loadStudioIntoMainWindow,
    logger,
    telemetry,
    analytics,
    desktopSentry,
  } = deps;
  const activeWindow = () => {
    const win = deps.getMainWindow();
    return win && !win.isDestroyed() ? win : null;
  };
  let pendingLoginReturnPath: string | undefined;
  let pendingLoginAttempt = 0;
  const odLoginStart = createOdLoginStartGate<Record<string, unknown>>();
  const handoffSupportCache = new Map<string, { supported: boolean; checkedAt: number }>();
  const HANDOFF_PROBE_CACHE_TTL_MS = 30_000;

  const authHandoff = new DesktopAuthHandoffManager({
    getStudioOrigin: () => resolveStudioOrigin(),
    getPricingUrl: deps.getPricingUrl,
    openExternal: async (url) => {
      await shell.openExternal(url);
    },
    exchangeFetch: async (url, init) => {
      const win = activeWindow();
      if (!win) {
        throw new Error("Main window is unavailable for session exchange");
      }
      const response = await win.webContents.session.fetch(url, {
        ...init,
        credentials: "include",
      });
      if (response.ok) {
        await win.webContents.session.cookies.flushStore().catch(() => {
          logger.warn("main", "Could not flush session cookies after login");
        });
      }
      return response;
    },
    verifySessionDelivered: (context) => verifyElectronSessionDelivered(activeWindow, context),
    onFocusMainWindow: () => {
      deps.setAuthFallback(false);
      const returnPath = pendingLoginReturnPath;
      pendingLoginReturnPath = undefined;
      focusOrRestoreMainWindow();
      const win = activeWindow();
      if (win) {
        const currentUrl = win.webContents.getURL();
        if (
          isOdShellPrototypeActive() &&
          shouldRetainOdDocumentAfterLogin(currentUrl, resolveStudioOrigin(), returnPath)
        ) {
          return;
        }
        void loadStudioIntoMainWindow(returnPath);
      }
    },
  });

  async function isDesktopHandoffSupportedForOrigin(studioOrigin: string): Promise<boolean> {
    const cached = handoffSupportCache.get(studioOrigin);
    if (cached && Date.now() - cached.checkedAt < HANDOFF_PROBE_CACHE_TTL_MS) {
      return cached.supported;
    }
    const win = activeWindow();
    const probeFetch = win
      ? (url: string, init: { method: "GET"; redirect: "manual"; signal?: AbortSignal }) =>
          win.webContents.session.fetch(url, init)
      : globalThis.fetch;
    const supported = await probeDesktopHandoffSupport(studioOrigin, probeFetch);
    handoffSupportCache.set(studioOrigin, { supported, checkedAt: Date.now() });
    return supported;
  }

  async function openInWindowLoginFlow(params?: {
    returnPath?: string;
    switchAccount?: boolean;
  }): Promise<Record<string, unknown>> {
    const startedAt = Date.now();
    const origin = resolveStudioOrigin();
    const returnPath = sanitizeAuthReturnPath(params?.returnPath);
    deps.setAuthFallback(true);
    const loginUrl = authHandoff.openInWindowFallback({
      returnPath,
      switchAccount: params?.switchAccount,
    });
    const win = activeWindow();
    if (win) {
      try {
        await win.loadURL(loginUrl);
      } catch (error) {
        deps.setAuthFallback(false);
        throw error;
      }
    }
    analytics.record(origin, "desktop_auth_handoff_result", {
      outcome: "fallback",
      duration_ms: Date.now() - startedAt,
    });
    return { mode: "in-window", state: "in-window", url: loginUrl };
  }

  async function startDesktopSignInAttempt(
    params?: {
      returnPath?: string;
      switchAccount?: boolean;
    },
    isCurrent?: () => boolean,
  ): Promise<Record<string, unknown>> {
    if (isCurrent && !isCurrent()) return { mode: "browser-handoff", state: "canceled" };
    const studioOrigin = resolveStudioOrigin();
    const odWindow = isOdShellPrototypeActive() ? deps.getMainWindow() : undefined;
    const returnPath = sanitizeAuthReturnPath(params?.returnPath);
    const supported = await isDesktopHandoffSupportedForOrigin(studioOrigin);
    if (
      (isCurrent && !isCurrent()) ||
      (odWindow !== undefined &&
        (deps.getMainWindow() !== odWindow ||
          deps.isTransitioning() ||
          studioOrigin !== resolveStudioOrigin()))
    ) {
      return { mode: "browser-handoff", state: "canceled" };
    }
    if (!supported) {
      logger.info(
        "main",
        "Desktop PKCE handoff route unavailable on Studio origin; using in-window sign-in",
        {
          studioOrigin,
        },
      );
      return await openInWindowLoginFlow({
        returnPath,
        switchAccount: params?.switchAccount,
      });
    }

    const startedAt = Date.now();
    const attempt = ++pendingLoginAttempt;
    pendingLoginReturnPath = returnPath;
    desktopSentry.addBreadcrumb({
      category: "auth",
      message: "Started desktop browser sign-in",
      data: { switchAccount: Boolean(params?.switchAccount) },
    });
    try {
      const result = await authHandoff.startLogin({
        switchAccount: params?.switchAccount,
      });
      void result.completion
        .then((finalState) => {
          if (finalState.status !== "authenticated" && attempt === pendingLoginAttempt) {
            pendingLoginReturnPath = undefined;
          }
          const endedAt = Date.now();
          const outcome =
            finalState.status === "authenticated"
              ? "authenticated"
              : finalState.status === "canceled"
                ? "cancelled"
                : finalState.errorCode === "TIMEOUT"
                  ? "timeout"
                  : "error";
          analytics.record(studioOrigin, "desktop_auth_handoff_result", {
            outcome,
            duration_ms: endedAt - startedAt,
          });
          telemetry.record({
            category: "auth.handoff",
            outcome,
            durationMs: endedAt - startedAt,
          });
          desktopSentry.addBreadcrumb({
            category: "auth",
            message: `Desktop sign-in finished: ${outcome}`,
            level: outcome === "error" || outcome === "timeout" ? "warning" : "info",
          });
          void desktopSentry.captureTransaction({
            name: "desktop.auth.handoff",
            op: "auth.handoff",
            startMs: startedAt,
            endMs: endedAt,
            status:
              outcome === "authenticated"
                ? "ok"
                : outcome === "cancelled"
                  ? "cancelled"
                  : outcome === "timeout"
                    ? "deadline_exceeded"
                    : "internal_error",
            tags: { outcome },
            measurements: {
              auth_handoff_ms: { value: Math.max(0, endedAt - startedAt), unit: "millisecond" },
            },
          });
        })
        .catch(() => {
          const endedAt = Date.now();
          if (attempt === pendingLoginAttempt) pendingLoginReturnPath = undefined;
          analytics.record(studioOrigin, "desktop_auth_handoff_result", {
            outcome: "error",
            duration_ms: endedAt - startedAt,
          });
          telemetry.record({
            category: "auth.handoff",
            outcome: "error",
            durationMs: endedAt - startedAt,
          });
          void desktopSentry.captureTransaction({
            name: "desktop.auth.handoff",
            op: "auth.handoff",
            startMs: startedAt,
            endMs: endedAt,
            status: "internal_error",
            tags: { outcome: "error" },
          });
        });
      // Return only structuredClone-safe plain fields over Electron IPC (never return the completion Promise).
      return {
        mode: "browser-handoff",
        url: result.startUrl,
        startUrl: result.startUrl,
        redirectUri: result.redirectUri,
        state: result.state,
        codeChallenge: result.codeChallenge,
      };
    } catch (error) {
      if (attempt === pendingLoginAttempt) pendingLoginReturnPath = undefined;
      analytics.record(studioOrigin, "desktop_auth_handoff_result", {
        outcome: "error",
        duration_ms: Date.now() - startedAt,
      });
      telemetry.record({
        category: "auth.handoff",
        outcome: "error",
        durationMs: Date.now() - startedAt,
      });
      throw error;
    }
  }

  function startDesktopSignIn(
    params?: {
      returnPath?: string;
      switchAccount?: boolean;
    },
    source: "native" | "navigation" = "native",
  ): Promise<Record<string, unknown>> {
    if (!isOdShellPrototypeActive()) return startDesktopSignInAttempt(params);
    return odLoginStart.start(deps.getMainWindow(), async (isCurrent) => {
      if (!isCurrent()) return { mode: "browser-handoff", state: "canceled" };
      const status = authHandoff.getState().status;
      if (status === "exchanging" || (status === "pending" && source === "navigation")) {
        return { mode: "browser-handoff" };
      }
      if (deps.getAuthFallback()) {
        return { mode: "in-window", state: "in-window" };
      }
      return startDesktopSignInAttempt(params, isCurrent);
    });
  }

  function cancelDesktopSignIn(): Record<string, unknown> {
    const canceledProbe = odLoginStart.cancel();
    return authHandoff.cancelLogin(canceledProbe) as unknown as Record<string, unknown>;
  }

  return {
    authHandoff,
    startDesktopSignIn,
    cancelDesktopSignIn,
    openInWindowLoginFlow,
    cancelLoginStart: () => odLoginStart.cancel(),
  };
}

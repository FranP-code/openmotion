// @vitest-environment happy-dom
import { connectServiceBase } from "../../../shared/motion-service-url";
import { connectMotionSession } from "../motion/sessionSdk";
import { createFakeHost } from "@opendesignai/contracts/testing";
import { afterEach, expect, it, vi } from "vitest";
import {
  buildBrowserTrackingRuntimeConfig,
  TRACKING_RUNTIME_CONFIG_ELEMENT_ID,
} from "../../../shared/tracking-runtime-config";
import * as transport from "../legacy-shell/tracking/tracking";
import { flushMotionTracking, trackMotion, tracker } from "../motion/shell/tracking";
import { trackHostEvent } from "./tracking";
import { connectLegacyTracking } from "./standaloneTestHelpers";

const view = {
  page_name: "skills",
  view_id: "11111111-1111-4111-8111-111111111111",
  embedded: false,
  has_project: false,
} as const;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  transport.resetMotionTrackingForTests();
});

function standalone() {
  cleanups.push(connectLegacyTracking());
}

it.each(["queued", "disabled", "invalid", "duplicate", "full", "config_unavailable"] as const)(
  "hands Motion the standalone receipt %s for the same event",
  async (receipt) => {
    const sent = vi.spyOn(transport, "trackMotion").mockResolvedValue(receipt);
    standalone();
    expect(await trackMotion("page_view", view)).toBe(receipt);
    expect(sent).toHaveBeenCalledExactlyOnceWith("page_view", view);
  },
);

it.each([
  ["accepted", "accepted"],
  ["empty", "accepted"],
  ["retry", "retry"],
  ["disabled", "disabled"],
  ["drop", "drop"],
] as const)("maps the standalone flush receipt %s to %s", async (receipt, expected) => {
  vi.spyOn(transport, "flushMotionTracking").mockResolvedValue(receipt);
  standalone();
  expect(await flushMotionTracking()).toBe(expected);
});

it("applies the dynamic cloud allowlist in the standalone host, not in Motion", async () => {
  const config = document.createElement("script");
  config.type = "application/json";
  config.id = TRACKING_RUNTIME_CONFIG_ELEMENT_ID;
  config.textContent = JSON.stringify(
    buildBrowserTrackingRuntimeConfig({ posthogEnabled: true, allowlistEnabled: true }),
  );
  document.body.append(config);
  cleanups.push(() => config.remove());
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ enabled: true })),
  );

  standalone();
  expect(await trackMotion("keyboard_shortcut", { action: "undo" })).toBe("disabled");
  expect(await trackMotion("page_view", view)).toBe("queued");
  cleanups.pop()?.();

  const shell = createFakeHost({ product: "motion", trackingProduct: "openmotion" });
  cleanups.push(tracker.connect(shell.context()));
  expect(await trackMotion("keyboard_shortcut", { action: "undo" })).toBe("queued");
  expect(shell.state.tracked.map(({ event }) => event)).toEqual(["keyboard_shortcut"]);
});

it("sends standalone shell events without a mounted Motion", async () => {
  const sent = vi.spyOn(transport, "trackMotion").mockResolvedValue("queued");
  trackHostEvent("session_start");
  trackHostEvent("unhandled_error", { error_message: "boom", stack_trace: "private" });
  trackHostEvent("not_registered");
  await vi.waitFor(() =>
    expect(sent.mock.calls.map(([event]) => event)).toEqual(["session_start", "unhandled_error"]),
  );
  expect(await trackMotion("page_view", view)).toBe("config_unavailable");
});

it.each(["", "/motion/_svc"])(
  "resolves the tracking destination at flush time (%s)",
  async (base) => {
    const host = createFakeHost({ product: "motion" });
    cleanups.push(connectMotionSession(host.bridge, false), connectServiceBase(base));
    const send = vi.fn(
      async (_url: URL, _init: RequestInit) => new Response(null, { status: 403 }),
    );
    vi.stubGlobal("fetch", send);
    transport.setMotionTrackingEnabled(true);
    expect(await transport.trackMotion("page_view", view)).toBe("queued");
    await transport.flushMotionTracking();
    expect(send).toHaveBeenCalledTimes(1);
    const [url, options] = send.mock.calls[0];
    expect(url.href).toBe(`${location.origin}${base}/motion-api/tracking`);
    expect(options).toMatchObject({ method: "POST", keepalive: true, redirect: "error" });
    const reports = host.calls.filter(
      (call) => call.kind === "invoke" && call.method === "reportAuthFailure",
    );
    expect(reports).toHaveLength(base ? 1 : 0);
  },
);

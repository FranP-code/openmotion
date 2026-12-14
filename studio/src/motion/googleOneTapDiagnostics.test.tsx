// @vitest-environment jsdom

import { safeLocalStorage, safeSessionStorage } from "../utils/safeStorage";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { validProperties } from "../../../tracking/core.ts";
import { studioEvents } from "../../../tracking/events.ts";

import {
  MotionGoogleOneTap,
  resetOneTapStateForTests,
  retryMotionOneTap,
  suppressOneTapAfterConfirmedLogout,
  type GoogleAccountsIdInitializeConfig,
  type GooglePromptMomentNotification,
} from "../legacy-shell/session/googleOneTap";

import { resetAccountSummaryCacheForTest } from "../legacy-shell/settings/AccountSettings";
import { setCachedCloudDisklessMode } from "./runtime/cloudRuntime";
import { resetOdSilentSignInForTest } from "../legacy-shell/session/odSilentSignIn";

const dispatchDocument = document.dispatchEvent.bind(document);

const tracked: Array<{ event: string; properties: Record<string, unknown> }> = [];
const syncedIdentities = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("../legacy-shell/tracking/trackingIdentity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../legacy-shell/tracking/trackingIdentity")>();
  return {
    ...actual,
    syncMotionTrackingIdentity: vi.fn((identity: Record<string, unknown>) => {
      syncedIdentities.push(identity);
    }),
  };
});
vi.mock("../legacy-shell/tracking/tracking", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../legacy-shell/tracking/tracking")>();
  return {
    ...actual,
    trackMotion: vi.fn(async (event: string, properties: Record<string, unknown>) => {
      tracked.push({ event, properties });
      return "queued";
    }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
}

beforeEach(() => {
  vi.useFakeTimers();
  tracked.length = 0;
  resetOneTapStateForTests();
  resetOdSilentSignInForTest();
  resetAccountSummaryCacheForTest();
  syncedIdentities.length = 0;
  safeSessionStorage()?.clear();
  safeLocalStorage()?.clear();
  document.cookie = "od_attr=; max-age=0; path=/";
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  delete window.google;
  delete window.__OPENMOTION_HOST__;
  setViewportWidth(1280);
  history.replaceState(null, "", "/templates?ref=INVITE1&utm_source=twitter&utm_campaign=opengame");
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  resetOneTapStateForTests();
  resetOdSilentSignInForTest();
  setCachedCloudDisklessMode(null);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.google;
  delete window.__OPENMOTION_HOST__;
});

function mountOneTap(props: Partial<Parameters<typeof MotionGoogleOneTap>[0]> = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const fullProps: Parameters<typeof MotionGoogleOneTap>[0] = {
    account: { state: "signed-out", consoleUrl: "https://open-design.ai/cloud", authMode: "oidc" },
    accountError: false,
    allowAutomaticPrompt: true,
    bfBannerVisible: false,
    refreshAccount: vi.fn(async () => {}),
    pageAgeMs: () => 0,
    ...props,
  };
  act(() => {
    root!.render(<MotionGoogleOneTap {...fullProps} />);
  });
  return { container, props: fullProps };
}

it.each([
  {
    status: 503,
    payload: { code: "AUTH_UNAVAILABLE", reason: "upstream_timeout" },
    reason: "upstream_timeout",
    code: "AUTH_UNAVAILABLE",
  },
  { status: 502, payload: { code: "UNREGISTERED" }, reason: "http_error", code: "UNKNOWN" },
  {
    status: 503,
    payload: { code: "AUTH_UNAVAILABLE", reason: "upstream_network_error" },
    reason: "upstream_network_error",
    code: "AUTH_UNAVAILABLE",
  },
  { status: 429, payload: { code: "RATE_LIMITED" }, reason: "http_error", code: "UNKNOWN" },
  {
    status: 200,
    payload: { nonce: "incomplete" },
    reason: "invalid_response",
    code: "ONE_TAP_UNAVAILABLE",
  },
])(
  "classifies pre-credential HTTP $status as $reason without a login result",
  async ({ status, payload, reason, code }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(payload, { status })),
    );
    const onError = vi.fn();
    mountOneTap({ onError });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(onError).not.toHaveBeenCalled();
    expect(tracked.map((row) => row.event)).toEqual([
      "onetap_request_result",
      "onetap_prompt_observed",
    ]);
    expect(tracked[0].properties).toMatchObject({
      stage: "challenge",
      outcome: "failure",
      error_code: code,
      failure_reason: reason,
      http_status: status,
    });
    expect(tracked[1].properties).toMatchObject({
      stage: "challenge",
      outcome: "challenge_failed",
      reason: code,
      failure_reason: reason,
      http_status: status,
    });
    for (const row of tracked)
      expect(validProperties(studioEvents, row.event, row.properties)).toBe(true);
  },
);

it.each([
  {
    error: new DOMException("deadline", "TimeoutError"),
    reason: "browser_timeout",
    code: "NETWORK_TIMEOUT",
  },
  {
    error: new TypeError("network unavailable"),
    reason: "network_error",
    code: "AUTH_UNAVAILABLE",
  },
])("distinguishes pre-credential $reason", async ({ error, reason, code }) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw error;
    }),
  );
  mountOneTap();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(tracked[0].properties).toMatchObject({
    stage: "challenge",
    failure_reason: reason,
    error_code: code,
  });
  expect(tracked[1].properties).toMatchObject({ outcome: "challenge_failed", reason: code });
});

it("records a cancelled challenge separately without interpreting logout as a timeout", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        }),
    ),
  );
  mountOneTap();
  await act(async () => {
    suppressOneTapAfterConfirmedLogout();
  });
  expect(tracked.map((row) => row.event)).toEqual([
    "onetap_request_result",
    "onetap_prompt_observed",
  ]);
  expect(tracked[0].properties).toMatchObject({
    stage: "challenge",
    outcome: "cancelled",
    failure_reason: "cancelled",
  });
  expect(tracked[0].properties).not.toHaveProperty("error_code");
  expect(tracked[1].properties).toMatchObject({
    outcome: "challenge_cancelled",
    reason: "cancelled",
    failure_reason: "cancelled",
  });
});

it.each([false, true])(
  "refreshes an expired live prompt without exchanging the old credential (suspended timer: %s)",
  async (suspendedTimer) => {
    const configurations: GoogleAccountsIdInitializeConfig[] = [];
    const cancel = vi.fn();
    window.google = {
      accounts: { id: { initialize: (cfg) => configurations.push(cfg), prompt: vi.fn(), cancel } },
    };
    let seq = 0;
    const fetchSpy = vi.fn(async (url: string) => {
      if (url === "/auth/one-tap/challenge") {
        seq += 1;
        return Response.json({
          challengeId: `challenge-${seq}`,
          nonce: `nonce-${seq}`,
          clientId: "gid",
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        });
      }
      return Response.json({ authenticated: true, planTier: "plus" });
    });
    vi.stubGlobal("fetch", fetchSpy);
    mountOneTap({ delayMs: 0 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(configurations).toHaveLength(1);
    const old = configurations[0];
    await act(async () => {
      if (suspendedTimer) {
        vi.setSystemTime(Date.now() + 15 * 60_000);
        old.callback({ credential: "old" });
        await vi.advanceTimersByTimeAsync(0);
      } else {
        await vi.advanceTimersByTimeAsync(15 * 60_000);
      }
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(configurations).toHaveLength(2);
    expect(configurations[1].nonce).toBe("nonce-2");
    expect(fetchSpy.mock.calls.map((call) => call[0])).toEqual([
      "/auth/one-tap/challenge",
      "/auth/one-tap/challenge",
    ]);
    const prompts = tracked.filter((row) => row.event === "onetap_prompt_attempt");
    expect(prompts).toHaveLength(2);
    expect(prompts[0].properties.attempt_id).not.toBe(prompts[1].properties.attempt_id);
    await act(async () => {
      old.callback({ credential: "old-again" });
      configurations[1].callback({ credential: "new" });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchSpy.mock.calls.map((call) => call[0])).toEqual([
      "/auth/one-tap/challenge",
      "/auth/one-tap/challenge",
      "/auth/one-tap",
    ]);
    // A credential callback from the still-current (but expired) prompt is a real user
    // interaction. A callback from an already-invalidated prompt is ignored entirely.
    expect(tracked.filter((row) => row.event === "onetap_credential_received")).toHaveLength(
      suspendedTimer ? 2 : 1,
    );
    expect(tracked.filter((row) => row.event === "onetap_login_failed")).toHaveLength(0);
  },
);

it("does not renew a dismissed prompt or a prompt cancelled by logout", async () => {
  let momentListener: ((n: GooglePromptMomentNotification) => void) | undefined;
  window.google = {
    accounts: {
      id: {
        initialize: vi.fn(),
        prompt: (listener) => {
          momentListener = listener;
        },
        cancel: vi.fn(),
      },
    },
  };
  const fetchSpy = vi.fn(async () =>
    Response.json({
      challengeId: "challenge",
      nonce: "nonce",
      clientId: "gid",
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    }),
  );
  vi.stubGlobal("fetch", fetchSpy);
  mountOneTap({ delayMs: 0 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  momentListener!({ isDismissedMoment: () => true });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15 * 60_000);
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  await act(async () => {
    retryMotionOneTap();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  await act(async () => {
    suppressOneTapAfterConfirmedLogout();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
  });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

it("uses server time rather than a skewed browser clock to schedule challenge expiry", async () => {
  const initialize = vi.fn();
  window.google = { accounts: { id: { initialize, prompt: vi.fn(), cancel: vi.fn() } } };
  const serverNow = Date.now() - 60 * 60_000;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        {
          challengeId: "challenge",
          nonce: "nonce",
          clientId: "gid",
          expiresAt: new Date(serverNow + 15 * 60_000).toISOString(),
        },
        { headers: { date: new Date(serverNow).toUTCString() } },
      ),
    ),
  );
  mountOneTap({ delayMs: 0 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(initialize).toHaveBeenCalledTimes(1);
  expect(tracked[0].properties).toMatchObject({ stage: "challenge", outcome: "success" });
});

it("records an already expired challenge as unusable without repeatedly requesting it", async () => {
  const fetchSpy = vi.fn(async () =>
    Response.json({
      challengeId: "challenge",
      nonce: "nonce",
      clientId: "gid",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    }),
  );
  vi.stubGlobal("fetch", fetchSpy);
  mountOneTap({ delayMs: 0 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15 * 60_000);
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(tracked[0].properties).toMatchObject({
    stage: "challenge",
    outcome: "failure",
    failure_reason: "challenge_expired",
  });
  expect(tracked[1].properties).toMatchObject({
    outcome: "challenge_failed",
    reason: "CHALLENGE_INVALID",
  });
});

it("defers expiry renewal while hidden and resumes only if still eligible", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const cancel = vi.fn();
  window.google = { accounts: { id: { initialize: vi.fn(), prompt: vi.fn(), cancel } } };
  const fetchSpy = vi.fn(async () =>
    Response.json({
      challengeId: "challenge",
      nonce: "nonce",
      clientId: "gid",
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    }),
  );
  vi.stubGlobal("fetch", fetchSpy);
  mountOneTap({ delayMs: 0 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  visibility.mockReturnValue("hidden");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15 * 60_000);
  });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  visibility.mockReturnValue("visible");
  await act(async () => {
    dispatchDocument(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(fetchSpy).toHaveBeenCalledTimes(2);

  // Start a fresh user-requested run; expiry is pending while hidden.
  await act(async () => {
    retryMotionOneTap();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(fetchSpy).toHaveBeenCalledTimes(3);
  visibility.mockReturnValue("hidden");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15 * 60_000);
  });
  suppressOneTapAfterConfirmedLogout();
  visibility.mockReturnValue("visible");
  await act(async () => {
    dispatchDocument(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(fetchSpy).toHaveBeenCalledTimes(3);
});

it("preserves status and exchange stage when the response body hits the browser deadline", async () => {
  let cfg: GoogleAccountsIdInitializeConfig | undefined;
  window.google = {
    accounts: {
      id: {
        initialize: (config) => {
          cfg = config;
        },
        prompt: vi.fn(),
      },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/auth/one-tap/challenge") {
        return Response.json({
          challengeId: "challenge",
          nonce: "nonce",
          clientId: "gid",
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        });
      }
      const response = new Response(null, { status: 200 });
      response.json = async () => {
        throw new DOMException("deadline", "TimeoutError");
      };
      return response;
    }),
  );
  const onError = vi.fn();
  mountOneTap({ delayMs: 0, onError });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    cfg!.callback({ credential: "test" });
    await vi.advanceTimersByTimeAsync(0);
  });
  const failure = tracked.find((row) => row.event === "onetap_login_failed");
  expect(failure?.properties).toMatchObject({
    stage: "exchange",
    http_status: 200,
    failure_reason: "browser_timeout",
    error_code: "NETWORK_TIMEOUT",
  });
  expect(onError).toHaveBeenCalledTimes(1);
  expect(tracked.filter((row) => row.event === "onetap_credential_received")).toHaveLength(1);
});

it("bounds renewal even when FedCM never reports a terminal prompt moment", async () => {
  const cancel = vi.fn();
  const configs: GoogleAccountsIdInitializeConfig[] = [];
  window.google = {
    accounts: { id: { initialize: (config) => configs.push(config), prompt: vi.fn(), cancel } },
  };
  const fetchSpy = vi.fn(async () =>
    Response.json({
      challengeId: "challenge",
      nonce: "nonce",
      clientId: "gid",
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    }),
  );
  vi.stubGlobal("fetch", fetchSpy);
  mountOneTap({ delayMs: 0 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60 * 60_000);
  });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  expect(configs).toHaveLength(2);
  expect(cancel).toHaveBeenCalledTimes(2);
  await act(async () => {
    configs[1].callback({ credential: "expired" });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

it("rejects a challenge without enough time left for exchange instead of renewing in a tight loop", async () => {
  const initialize = vi.fn();
  window.google = { accounts: { id: { initialize, prompt: vi.fn() } } };
  const fetchSpy = vi.fn(async () =>
    Response.json({
      challengeId: "challenge",
      nonce: "nonce",
      clientId: "gid",
      expiresAt: new Date(Date.now() + 1000).toISOString(),
    }),
  );
  vi.stubGlobal("fetch", fetchSpy);
  mountOneTap({ delayMs: 0 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60 * 60_000);
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(initialize).not.toHaveBeenCalled();
  expect(tracked[0].properties).toMatchObject({
    outcome: "failure",
    failure_reason: "challenge_expired",
  });
});

it("does not label an unavailable 404 challenge route AUTH_UNAVAILABLE", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("Not Found", { status: 404 })),
  );
  mountOneTap({ delayMs: 0 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(tracked[0].properties).toMatchObject({
    stage: "challenge",
    outcome: "failure",
    http_status: 404,
    error_code: "ONE_TAP_UNAVAILABLE",
  });
  expect(tracked[1].properties).toMatchObject({
    outcome: "challenge_failed",
    reason: "ONE_TAP_UNAVAILABLE",
  });
});

it("reports cancellation after credential without treating it as an exchange failure", async () => {
  let cfg: GoogleAccountsIdInitializeConfig | undefined;
  window.google = {
    accounts: {
      id: {
        initialize: (config) => {
          cfg = config;
        },
        prompt: vi.fn(),
      },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (url === "/auth/one-tap/challenge") {
        return Response.json({
          challengeId: "challenge",
          nonce: "nonce",
          clientId: "gid",
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        });
      }
      return new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
      });
    }),
  );
  const onError = vi.fn();
  mountOneTap({ delayMs: 0, onError });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    cfg!.callback({ credential: "test" });
  });
  await act(async () => {
    suppressOneTapAfterConfirmedLogout();
  });
  const cancellation = tracked.find(
    (row) => row.event === "onetap_request_result" && row.properties.stage === "exchange",
  );
  expect(cancellation?.properties).toMatchObject({
    outcome: "cancelled",
    failure_reason: "cancelled",
  });
  expect(cancellation?.properties).not.toHaveProperty("error_code");
  expect(tracked.some((row) => row.event === "onetap_login_failed")).toBe(false);
  expect(onError).not.toHaveBeenCalled();
});

it.each([
  { outcome: "success", legacyReason: false },
  { outcome: "timeout", legacyReason: false },
  { outcome: "cancel", legacyReason: false },
  { outcome: "timeout", legacyReason: true },
  { outcome: "cancel", legacyReason: true },
] as const)(
  "supports $outcome without newer AbortSignal static methods (legacy reason: $legacyReason)",
  async ({ outcome, legacyReason }) => {
    const any = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    const timeout = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
    const reason = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "reason");
    if (legacyReason) {
      const nativeAbort = AbortController.prototype.abort;
      vi.spyOn(AbortController.prototype, "abort").mockImplementation(function (
        this: AbortController,
      ) {
        nativeAbort.call(this);
      });
      Object.defineProperty(AbortSignal.prototype, "reason", {
        configurable: true,
        get: () => undefined,
      });
    }
    Object.defineProperty(AbortSignal, "any", { configurable: true, value: undefined });
    Object.defineProperty(AbortSignal, "timeout", { configurable: true, value: undefined });
    try {
      const initialize = vi.fn();
      window.google = { accounts: { id: { initialize, prompt: vi.fn(), cancel: vi.fn() } } };
      const fetchSpy = vi.fn((_url: string, init: RequestInit) => {
        if (outcome === "success")
          return Promise.resolve(
            Response.json({
              challengeId: "challenge",
              nonce: "nonce",
              clientId: "gid",
              expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
            }),
          );
        return new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        });
      });
      vi.stubGlobal("fetch", fetchSpy);
      mountOneTap({ delayMs: 0 });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      if (outcome === "timeout") {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(tracked[0].properties).toMatchObject({
          stage: "challenge",
          failure_reason: "browser_timeout",
          error_code: "NETWORK_TIMEOUT",
        });
      } else if (outcome === "cancel") {
        await act(async () => {
          suppressOneTapAfterConfirmedLogout();
        });
        expect(tracked[0].properties).toMatchObject({
          stage: "challenge",
          outcome: "cancelled",
          failure_reason: "cancelled",
        });
      } else {
        expect(initialize).toHaveBeenCalledTimes(1);
        const requestSignal = fetchSpy.mock.calls[0][1].signal!;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000);
        });
        // A completed request must no longer be aborted by its deadline.
        expect(requestSignal.aborted).toBe(false);
        expect(tracked[0].properties).toMatchObject({ stage: "challenge", outcome: "success" });
      }
    } finally {
      if (any) Object.defineProperty(AbortSignal, "any", any);
      else Reflect.deleteProperty(AbortSignal, "any");
      if (timeout) Object.defineProperty(AbortSignal, "timeout", timeout);
      else Reflect.deleteProperty(AbortSignal, "timeout");
      if (legacyReason) {
        if (reason) Object.defineProperty(AbortSignal.prototype, "reason", reason);
        else Reflect.deleteProperty(AbortSignal.prototype, "reason");
      }
    }
  },
);

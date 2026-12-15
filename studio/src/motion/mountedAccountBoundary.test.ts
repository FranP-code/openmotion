import { buildProjectApiPath } from "../utils/projectRouting";
// @vitest-environment happy-dom
import { hostOk } from "@opendesignai/contracts";
import { createFakeHost } from "@opendesignai/contracts/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectServiceBase } from "../../../shared/motion-service-url";
import { serviceFetch, serviceReadsPaused } from "./runtime/diagnosticRequests";
import { studioApiFetch } from "../utils/studioApiFetch";
import { gatewayRequest } from "./gatewayClient";
import { motionApi } from "./useWorkspace";
import { connectMotionSession } from "./sessionSdk";
import {
  connectSwrCache,
  getPrivateCacheEpoch,
  getPrivateCacheSignal,
  getPrivateSwrIdentity,
  readSwrCache,
  setPrivateSwrIdentity,
  setSwrCacheEnabledForTests,
  subscribePrivateCacheInvalidation,
  writeSwrCache,
} from "./swrCache";

beforeEach(() => setSwrCacheEnabledForTests(true));
afterEach(() => {
  setSwrCacheEnabledForTests(null);
  vi.restoreAllMocks();
});

it.each(["anonymous", "another account"] as const)(
  "retires private stores on unmount so a remount as %s starts clean",
  (next) => {
    const retired = vi.fn();
    const unsubscribe = subscribePrivateCacheInvalidation(retired);
    const disconnect = connectSwrCache(false);
    setPrivateSwrIdentity({ userId: "fixture-a", workspaceId: "workspace" });
    writeSwrCache("private", "catalog", { items: ["account a"] });
    const signal = getPrivateCacheSignal();
    const epoch = getPrivateCacheEpoch();
    retired.mockClear();

    disconnect();
    expect(retired).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(true);
    expect(getPrivateCacheEpoch()).toBe(epoch + 1);

    const disconnectNext = connectSwrCache(false);
    try {
      expect(getPrivateSwrIdentity()).toBeNull();
      if (next === "another account") {
        setPrivateSwrIdentity({ userId: "fixture-b", workspaceId: "workspace" });
      }
      expect(readSwrCache("private", "catalog")).toBeNull();
    } finally {
      disconnectNext();
      unsubscribe();
    }
  },
);

it("registers cross-tab account sync for standalone only", () => {
  const listen = vi.spyOn(window, "addEventListener");
  const disconnectMounted = connectSwrCache(false);
  expect(listen.mock.calls.filter(([type]) => type === "storage")).toHaveLength(0);
  disconnectMounted();
  const disconnectStandalone = connectSwrCache(true);
  expect(listen.mock.calls.filter(([type]) => type === "storage")).toHaveLength(1);
  disconnectStandalone();
});

it.each([
  [undefined, null],
  [{ id: "fixture-user" }, "fixture-user:default"],
] as const)("scopes private caches only by a unique account id (%j)", async (user, scope) => {
  const host = createFakeHost({
    product: "motion",
    state: { account: { state: "signed-in", user } },
  });
  const disconnectCache = connectSwrCache(false);
  const disconnectSession = connectMotionSession(host.bridge, false);
  try {
    expect(await disconnectSession.verifyAnonymous()).toBe(false);
    expect(getPrivateSwrIdentity()).toBe(scope);
  } finally {
    disconnectSession();
    disconnectCache();
  }
});

it("reports mounted business failures once through session@1, without probing auth or following external failures", async () => {
  const host = createFakeHost({ product: "motion" });
  const disconnectBase = connectServiceBase("/motion/_svc");
  const disconnect = connectMotionSession(host.bridge, false);
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ errorCode: "auth_required" }, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ code: "AUTH_UNAVAILABLE" }, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetcher);
  try {
    await Promise.all([disconnect.verifyAnonymous(), disconnect.verifyAnonymous()]);
    await expect(motionApi("/projects", { method: "POST" })).rejects.toMatchObject({ status: 401 });
    expect((await studioApiFetch(buildProjectApiPath("p"))).status).toBe(403);
    await expect(gatewayRequest("models")).rejects.toMatchObject({ status: 503 });
    await serviceFetch("https://store.example.test/api/signed");
    const calls = (method: string) =>
      host.calls.filter(
        (call) =>
          call.kind === "invoke" && call.capability === "session@1" && call.method === method,
      );
    await vi.waitFor(() => expect(calls("reportAuthFailure")).toHaveLength(3));
    expect(calls("reportAuthFailure")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          params: expect.objectContaining({ status: 401, code: "auth_required" }),
        }),
        expect.objectContaining({ params: expect.objectContaining({ status: 403 }) }),
        expect.objectContaining({
          params: expect.objectContaining({ status: 503, code: "AUTH_UNAVAILABLE" }),
        }),
      ]),
    );
    expect(calls("getAccount")).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(4);
  } finally {
    disconnect();
    disconnectBase();
    vi.unstubAllGlobals();
  }
});

it("does not add session reports to standalone or unconfigured clients", async () => {
  for (const standalone of [true, false]) {
    const host = createFakeHost({ product: "motion" });
    const disconnect = connectMotionSession(host.bridge, standalone);
    vi.stubGlobal("fetch", async () => new Response(null, { status: 403 }));
    try {
      expect((await studioApiFetch(buildProjectApiPath("p"))).status).toBe(403);
      expect(
        host.calls.some((call) => call.kind === "invoke" && call.method === "reportAuthFailure"),
      ).toBe(false);
    } finally {
      disconnect();
      vi.unstubAllGlobals();
    }
  }
});

it("reports new 401 and 403 responses during a pause and ignores unrelated successes", async ({
  onTestFinished,
}) => {
  const host = createFakeHost({ product: "motion" });
  onTestFinished(connectServiceBase("/motion/_svc"));
  onTestFinished(connectMotionSession(host.bridge, false));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ state: "unavailable" }, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ state: "expired" }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ code: "WORKSPACE_FORBIDDEN" }, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 })),
  );
  const path = buildProjectApiPath("p");
  await serviceFetch(path);
  await serviceFetch("https://store.example.test/api/signed");
  expect(serviceReadsPaused()).toBe(true);
  await serviceFetch(path);
  await serviceFetch(path);
  expect(
    host.calls.filter((call) => call.kind === "invoke" && call.method === "reportAuthFailure"),
  ).toMatchObject([
    { params: { status: 503, code: "unavailable" } },
    { params: { status: 401, code: "expired" } },
    { params: { status: 403, code: "WORKSPACE_FORBIDDEN" } },
  ]);
  expect(serviceReadsPaused()).toBe(true);
  await serviceFetch(path);
  expect(serviceReadsPaused()).toBe(false);
});

it("keeps a newer pause when an earlier response or account's report arrives late", async ({
  onTestFinished,
}) => {
  const report = Promise.withResolvers<ReturnType<typeof hostOk<{ handled: boolean }>>>();
  const host = createFakeHost({
    product: "motion",
    handlers: {
      "session@1": {
        reportAuthFailure: ({ status }) =>
          status === 503 ? report.promise : hostOk({ handled: true }),
      },
    },
  });
  onTestFinished(connectServiceBase("/motion/_svc"));
  onTestFinished(connectMotionSession(host.bridge, false));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const path = buildProjectApiPath("p");
  const previous = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce(Response.json({ state: "unavailable" }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ state: "workspace_mismatch" }, { status: 403 })),
  );
  const late = serviceFetch(path);
  await serviceFetch(path);
  expect(serviceReadsPaused()).toBe(true);
  host.emit("session@1", "accountChanged", { state: "signed-in", user: { id: "next" } });
  expect(serviceReadsPaused()).toBe(false);
  await serviceFetch(path);
  report.resolve(hostOk({ handled: false }));
  previous.resolve(new Response(null, { status: 204 }));
  await late;
  expect(serviceReadsPaused()).toBe(true);
});

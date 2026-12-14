// @vitest-environment happy-dom
import { createFakeHost } from "@opendesignai/contracts/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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

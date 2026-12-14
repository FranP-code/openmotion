// @vitest-environment happy-dom
import { safeLocalStorage } from "../utils/safeStorage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  connectSwrCache,
  clearAllSwrCache,
  clearPrivateSwrCache,
  getPrivateCacheEpoch,
  getPrivateCacheSignal,
  getPrivateSwrIdentity,
  subscribeAccountBoundaryChange,
  readSwrCache,
  setPrivateSwrIdentity,
  setSwrCacheEnabledForTests,
  writeSwrCache,
} from "./swrCache";

const dispatchWindow = window.dispatchEvent.bind(window);

describe("swrCache", () => {
  let disconnect = () => {};

  beforeEach(() => {
    disconnect = connectSwrCache(true);
    setSwrCacheEnabledForTests(true);
    clearPrivateSwrCache();
    clearAllSwrCache();
    localStorage.clear();
  });

  afterEach(() => {
    disconnect();
    clearPrivateSwrCache();
    clearAllSwrCache();
    localStorage.clear();
    setSwrCacheEnabledForTests(null);
    vi.useRealTimers();
  });

  it("persists public and private snapshots across reloads and isolates scopes by account/workspace", () => {
    // Private reads/writes require a verified identity.
    writeSwrCache("private", "workspace-catalog", { activeId: "anon", projects: [] });
    expect(readSwrCache("private", "workspace-catalog")).toBeNull();

    setPrivateSwrIdentity({ userId: "user-a", workspaceId: "ws-1" });
    writeSwrCache("public", "template-catalog:en:1", {
      items: [{ id: "t1" }],
      catalogVersion: "v1",
    });
    writeSwrCache("private", "workspace-catalog", {
      activeId: "p1",
      projects: [{ id: "p1", title: "Demo" }],
    });

    expect(readSwrCache("public", "template-catalog:en:1")).toEqual({
      items: [{ id: "t1" }],
      catalogVersion: "v1",
    });
    expect(readSwrCache("private", "workspace-catalog")).toEqual({
      activeId: "p1",
      projects: [{ id: "p1", title: "Demo" }],
    });

    // Switching workspace immediately clears the previous workspace's private snapshot while keeping public cache.
    expect(setPrivateSwrIdentity({ userId: "user-a", workspaceId: "ws-2" })).toBe(true);
    expect(readSwrCache("private", "workspace-catalog")).toBeNull();
    expect(readSwrCache("public", "template-catalog:en:1")).toEqual({
      items: [{ id: "t1" }],
      catalogVersion: "v1",
    });

    writeSwrCache("private", "workspace-catalog", {
      activeId: "p2",
      projects: [{ id: "p2", title: "WS2" }],
    });
    // Switching account also purges previous private snapshots.
    expect(setPrivateSwrIdentity({ userId: "user-b", workspaceId: "ws-2" })).toBe(true);
    expect(readSwrCache("private", "workspace-catalog")).toBeNull();

    // Clearing private cache (e.g. on sign-out / 401) preserves public catalog snapshots.
    writeSwrCache("private", "workspace-catalog", { activeId: "p3", projects: [] });
    clearPrivateSwrCache();
    expect(readSwrCache("private", "workspace-catalog")).toBeNull();
    expect(readSwrCache("public", "template-catalog:en:1")).toEqual({
      items: [{ id: "t1" }],
      catalogVersion: "v1",
    });
  });

  it("expires stale snapshots once TTL elapses and recovers from corrupt storage entries", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-24T00:00:00Z"));

    writeSwrCache("public", "short-lived", { ok: true }, 5_000);
    expect(readSwrCache("public", "short-lived")).toEqual({ ok: true });

    vi.advanceTimersByTime(6_000);
    expect(readSwrCache("public", "short-lived")).toBeNull();

    localStorage.setItem("om:swr:v1:public:corrupt", "{bad-json");
    expect(readSwrCache("public", "corrupt")).toBeNull();
    expect(localStorage.getItem("om:swr:v1:public:corrupt")).toBeNull();
  });

  it("reconciles a remote account boundary once and preserves the new account storage", () => {
    setPrivateSwrIdentity({ userId: "fixture-a", workspaceId: "workspace" });
    writeSwrCache("private", "catalog", { items: ["old"] });
    writeSwrCache("public", "catalog", { items: ["public"] });
    const epoch = getPrivateCacheEpoch();
    const signal = getPrivateCacheSignal();
    const remote = vi.fn();
    const unsubscribe = subscribeAccountBoundaryChange(remote);
    try {
      safeLocalStorage()?.removeItem("om:swr:v1:private:fixture-a:workspace:catalog");
      safeLocalStorage()?.setItem("om:swr:v1:private-scope", "fixture-b:workspace");
      const newKey = "om:swr:v1:private:fixture-b:workspace:catalog";
      safeLocalStorage()?.setItem(
        newKey,
        JSON.stringify({
          v: 1,
          savedAt: Date.now(),
          expiresAt: Date.now() + 5000,
          data: { items: ["new"] },
        }),
      );
      safeLocalStorage()?.setItem(
        "om:account-change",
        JSON.stringify({
          revision: "fixture-change",
          scope: "fixture-b:workspace",
          signedOut: false,
        }),
      );
      dispatchWindow(
        new StorageEvent("storage", {
          key: "om:swr:v1:private-scope",
          storageArea: safeLocalStorage(),
        }),
      );
      dispatchWindow(
        new StorageEvent("storage", { key: "om:account-change", storageArea: safeLocalStorage() }),
      );
      expect(getPrivateCacheEpoch()).toBe(epoch + 1);
      expect(signal.aborted).toBe(true);
      expect(remote).toHaveBeenCalledTimes(1);
      expect(getPrivateSwrIdentity()).toBe("fixture-b:workspace");
      expect(readSwrCache("private", "catalog")).toEqual({ items: ["new"] });
      expect(safeLocalStorage()?.getItem(newKey)).not.toBeNull();
      expect(readSwrCache("public", "catalog")).toEqual({ items: ["public"] });
    } finally {
      unsubscribe();
    }
  });

  it("clears resident private snapshots and signals confirmed remote sign-out", () => {
    setPrivateSwrIdentity({ userId: "fixture", workspaceId: "workspace" });
    writeSwrCache("private", "catalog", { items: ["fixture"] });
    const remote = vi.fn();
    const unsubscribe = subscribeAccountBoundaryChange(remote);
    try {
      safeLocalStorage()?.removeItem("om:swr:v1:private-scope");
      safeLocalStorage()?.setItem(
        "om:account-change",
        JSON.stringify({ revision: "fixture-logout", scope: null, signedOut: true }),
      );
      dispatchWindow(
        new StorageEvent("storage", { key: "om:account-change", storageArea: safeLocalStorage() }),
      );
      expect(remote).toHaveBeenCalledWith(true);
      expect(getPrivateSwrIdentity()).toBeNull();
      expect(readSwrCache("private", "catalog")).toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it("uses the complete remote logout marker before the compatibility scope mirror changes", () => {
    setPrivateSwrIdentity({ userId: "fixture-a", workspaceId: "workspace" });
    const onBoundary = vi.fn();
    const unsubscribe = subscribeAccountBoundaryChange(onBoundary);
    try {
      safeLocalStorage()?.setItem(
        "om:account-change",
        JSON.stringify({ revision: "fixture-logout-first", scope: null, signedOut: true }),
      );
      dispatchWindow(
        new StorageEvent("storage", { key: "om:account-change", storageArea: safeLocalStorage() }),
      );
      expect(getPrivateSwrIdentity()).toBeNull();
      expect(onBoundary).toHaveBeenCalledWith(true);
      safeLocalStorage()?.removeItem("om:swr:v1:private-scope");
      dispatchWindow(
        new StorageEvent("storage", {
          key: "om:swr:v1:private-scope",
          storageArea: safeLocalStorage(),
        }),
      );
      expect(onBoundary).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("adopts an already-published matching identity without purging shared snapshots or echoing the marker", () => {
    setPrivateSwrIdentity({ userId: "fixture-a", workspaceId: "workspace" });
    const marker = JSON.stringify({
      revision: "fixture-other-tab",
      scope: "fixture-b:workspace",
      signedOut: false,
    });
    safeLocalStorage()?.setItem("om:account-change", marker);
    safeLocalStorage()?.setItem("om:swr:v1:private-scope", "fixture-b:workspace");
    const key = "om:swr:v1:private:fixture-b:workspace:catalog";
    safeLocalStorage()?.setItem(
      key,
      JSON.stringify({ v: 1, savedAt: Date.now(), expiresAt: Date.now() + 5000, data: "new" }),
    );
    expect(setPrivateSwrIdentity({ userId: "fixture-b", workspaceId: "workspace" })).toBe(true);
    expect(safeLocalStorage()?.getItem("om:account-change")).toBe(marker);
    expect(readSwrCache("private", "catalog")).toBe("new");
  });

  it("reconciles local session loss without treating it as a confirmed logout", () => {
    setPrivateSwrIdentity({ userId: "fixture-a", workspaceId: "workspace" });
    const onBoundary = vi.fn();
    const unsubscribe = subscribeAccountBoundaryChange(onBoundary);
    try {
      clearPrivateSwrCache("unauthorized");
      expect(onBoundary).toHaveBeenCalledWith(false);
      expect(onBoundary).toHaveBeenCalledTimes(1);
      expect(getPrivateSwrIdentity()).toBeNull();
      clearPrivateSwrCache("unauthorized");
      expect(onBoundary).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });
});

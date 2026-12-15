// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, useEffect } from "react";
import type { MountHandle } from "@opendesignai/contracts";
import { hostOk, validateManifest } from "@opendesignai/contracts";
import { createFakeHost } from "@opendesignai/contracts/testing";
import { isBrowserObservabilityEnabled } from "@openmotion/observability/browser";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import manifest from "../../../packages/motion/open-design.json";
import { projectSourceReadUrl } from "../../../shared/project-source-url";
import { MOTION_RUNTIME_CONFIG_ROUTE } from "../../../shared/spa-routes";
import { mountLegacyStudio } from "../legacy-host/mountLegacyStudio";
import { isPreviewChanging, whileScriptWrites } from "../player/previewReloading";
import { preloadAllWorkspacePages } from "./router/lazyPages";
import { setCachedCloudDisklessMode } from "./runtime/cloudRuntime";
import { buildProjectApiPath } from "../utils/projectRouting";
import { safeLocalStorage } from "../utils/safeStorage";
import { useStudioPendingEdits as usePendingEdits } from "../utils/studioPendingEdits";
import {
  initializeWorkspaceHistory,
  useWorkspaceHistory as useHistory,
  moveWorkspaceHistory,
  navigateWorkspaceHistory,
  replaceWorkspaceLocationState,
  workspaceHref,
  writeWorkspaceHistory,
} from "./runtime/workspaceHistory";
import { serviceBase } from "../../../shared/motion-service-url";
import { mountedServiceSession } from "./runtime/diagnosticRequests";
import { mount } from "./App";
import { notifyAuthRecovery } from "./runtime/authRecoveryStore";
import { openEntitlementModal } from "./runtime/entitlementModalBus";
import { campaignsEnabled, setCampaignsEnabled } from "./campaign";
import { useMagi2ModalSignal as useModal } from "./campaign/magi2LaunchModalConfig";
import { motionLocalStorage, usesShellStorage } from "./storage";
import { readSwrCache, setSwrCacheEnabledForTests, writeSwrCache } from "./swrCache";
import { HOME_DRAFT_STORAGE_KEY } from "./storageKeys";
import { motionApi } from "./useWorkspace";
import { finishExplorePosterPaint, traverse } from "./workspacePageTestHelpers";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function mountAt(container: HTMLElement, basePath: string) {
  return basePath === "/"
    ? mountLegacyStudio(container)
    : mount(container, createFakeHost({ product: "motion", basePath }).context());
}

beforeAll(() => preloadAllWorkspacePages());
beforeEach(() => {
  setCachedCloudDisklessMode(false);
  setCampaignsEnabled(true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: "Sign in required" }, { status: 401 })),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setCampaignsEnabled(false);
  history.replaceState(null, "", "/");
});

it("declares a mountable Motion product and gateway-reserved names are unavailable", () => {
  expect(validateManifest(manifest)).toEqual([]);
  for (const name of ["auth", "mcp", "motion-api"]) {
    expect(validateManifest({ ...manifest, name })).not.toEqual([]);
  }
});

it.each([false, true])("waits for host storage before rendering (unmounted: %s)", async (stop) => {
  history.replaceState(null, "", "/motion");
  const container = document.body.appendChild(document.createElement("div"));
  const pending = Promise.withResolvers<ReturnType<typeof hostOk<{ value: null }>>>();
  const host = createFakeHost({
    product: "motion",
    handlers: { "storage@1": { get: () => pending.promise } },
  });
  const handle = mount(container, host.context());
  try {
    await act(async () => {});
    expect(container.childElementCount).toBe(0);
    if (stop) await handle.unmount();
    await act(async () => pending.resolve(hostOk({ value: null })));
    expect(container.childElementCount).toBe(stop ? 0 : 1);
  } finally {
    pending.resolve(hostOk({ value: null }));
    await act(async () => handle.unmount());
    container.remove();
  }
});

it("keeps only the latest overlapping mount and reuses its unmount promise", async () => {
  history.replaceState(null, "", "/motion");
  for (const sameBridge of [true, false]) {
    const firstContainer = document.body.appendChild(document.createElement("div"));
    const nextContainer = document.body.appendChild(document.createElement("div"));
    const pending = Promise.withResolvers<ReturnType<typeof hostOk<{ value: null }>>>();
    const firstHost = createFakeHost({
      product: "motion",
      handlers: { "storage@1": { get: () => pending.promise } },
    });
    const nextHost = sameBridge ? firstHost : createFakeHost({ product: "motion" });
    const first = mount(firstContainer, firstHost.context());
    await act(async () => {});
    const next = mount(nextContainer, nextHost.context());
    try {
      if (sameBridge) await act(async () => first.unmount());
      await act(async () => pending.resolve(hostOk({ value: null })));
      expect.soft(firstContainer.childElementCount).toBe(0);
      expect.soft(nextContainer.childElementCount).toBe(1);
      if (!sameBridge) await act(async () => first.unmount());
      expect.soft(usesShellStorage()).toBe(true);
      await motionLocalStorage.setItem(HOME_DRAFT_STORAGE_KEY, "host draft");
      expect.soft(safeLocalStorage()?.getItem(HOME_DRAFT_STORAGE_KEY)).toBeNull();
      await act(async () => {
        const unmounting = next.unmount();
        expect.soft(next.unmount()).toBe(unmounting);
        await unmounting;
      });
    } finally {
      pending.resolve(hostOk({ value: null }));
      await act(async () => {
        await first.unmount();
        await next.unmount();
      });
      firstContainer.remove();
      nextContainer.remove();
      safeLocalStorage()?.removeItem(HOME_DRAFT_STORAGE_KEY);
    }
  }
});

it("keeps hosted SWR snapshots in mount memory and preserves standalone persistence", async () => {
  const key = "mount-swr-test";
  const disk = safeLocalStorage()!;
  const storageKey = `om:swr:v1:public:${key}`;
  const diskKey = "om:swr:v1:public:standalone-swr-test";
  const container = document.body.appendChild(document.createElement("div"));
  setSwrCacheEnabledForTests(true);
  disk.setItem(
    diskKey,
    JSON.stringify({
      v: 1,
      expiresAt: Date.now() + 60_000,
      data: "standalone",
    }),
  );
  const host = createFakeHost({ product: "motion", basePath: "/motion" });
  let handle: MountHandle | undefined;
  try {
    history.replaceState(null, "", "/motion");
    await act(async () => {
      handle = mount(container, host.context());
    });
    expect.soft(readSwrCache("public", "standalone-swr-test")).toBeNull();
    writeSwrCache("public", key, "hosted");
    expect.soft(readSwrCache("public", key)).toBe("hosted");
    expect.soft(disk.getItem(storageKey)).toBeNull();
    await act(async () => handle?.unmount());

    await act(async () => {
      handle = mount(container, host.context());
    });
    expect.soft(readSwrCache("public", key)).toBeNull();
    await act(async () => handle?.unmount());

    history.replaceState(null, "", "/");
    await act(async () => {
      handle = mountLegacyStudio(container);
    });
    expect.soft(readSwrCache("public", "standalone-swr-test")).toBe("standalone");
    writeSwrCache("public", key, "standalone");
    expect.soft(JSON.parse(disk.getItem(storageKey) ?? "null")?.data).toBe("standalone");
  } finally {
    await act(async () => handle?.unmount());
    container.remove();
    disk.removeItem(diskKey);
    disk.removeItem(storageKey);
    setSwrCacheEnabledForTests(null);
  }
});

it.each([
  "return",
  "pinned",
  "pin-miss",
  "nonhome",
  "different-entry",
  "different-locale",
  "signed-in",
  "account-race",
  "expired",
  "overlap",
] as const)("restores only a recent anonymous Explore history entry (%s)", async (scenario) => {
  const path = "/motion/explore";
  history.replaceState({ key: "explore-entry-" + scenario, idx: 0 }, "", path);
  if (scenario === "nonhome")
    history.pushState({ key: "community-entry", idx: 1 }, "", path + "/3d-motion");
  let originalState = history.state;
  const container = document.body.appendChild(document.createElement("div"));
  const host = createFakeHost({ product: "motion", state: { account: { state: "signed-out" } } });
  const template = {
    id: "warm-template",
    title: "Warm template",
    posterUrl: "/assets/warm-template.webp",
  };
  let returning = false;
  const waiting = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/template-catalog")) {
        return returning ? waiting.promise : Response.json({ items: [template], next: null });
      }
      return Response.json({}, { status: 401 });
    }),
  );
  let handle: ReturnType<typeof mount> | undefined;
  let other: ReturnType<typeof mount> | undefined;
  try {
    await act(async () => {
      handle = mount(container, host.context());
    });
    expect(container.querySelector(".om-fable-explore")).toBeNull();
    if (scenario === "nonhome") {
      expect(location.pathname).toBe(path + "/3d-motion");
      await traverse(-1);
      expect(location.pathname).toBe(path);
      originalState = history.state;
    }
    await finishExplorePosterPaint();
    expect(container.querySelector(".om-fable-explore")).not.toBeNull();
    const poster = container.querySelector<HTMLImageElement>(`img[src="${template.posterUrl}"]`)!;
    expect(poster).not.toBeNull();
    expect(poster.hasAttribute("data-explore-poster")).toBe(true);
    if (scenario === "pinned" || scenario === "pin-miss") {
      vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
      vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(100);
      const decode = vi.spyOn(HTMLImageElement.prototype, "decode");
      if (scenario === "pin-miss") decode.mockRejectedValue(new Error("Evicted poster"));
      else decode.mockResolvedValue();
      vi.spyOn(poster, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
    }
    await act(async () => poster.dispatchEvent(new Event("load")));
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });
    expect(poster.style.opacity).toBe("1");
    await act(async () => {
      history.pushState({ key: "settings-entry", idx: 1 }, "", "/settings/general");
      await handle?.unmount();
    });
    expect(container.childElementCount).toBe(0);
    if (scenario === "pinned" || scenario === "pin-miss")
      expect(HTMLImageElement.prototype.decode).toHaveBeenCalled();
    if (scenario === "expired") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
    if (scenario === "signed-in")
      host.state.account = { state: "signed-in", user: { id: "other" } };
    history.replaceState(
      scenario === "different-entry" ? { key: "new-explore" } : originalState,
      "",
      path,
    );
    returning = true;
    if (scenario === "overlap") {
      const delayed = Promise.withResolvers<ReturnType<typeof hostOk<{ state: "signed-out" }>>>();
      const pendingHost = createFakeHost({
        product: "motion",
        handlers: {
          "session@1": { getAccount: () => delayed.promise },
        },
      });
      await act(async () => {
        handle = mount(container, pendingHost.context());
      });
      expect(container.childElementCount).toBe(0);
      history.replaceState({ key: "other-entry" }, "", "/motion/mcp-setup/claude");
      const next = document.body.appendChild(document.createElement("div"));
      try {
        await act(async () => {
          other = mount(next, host.context());
          await other.ready;
        });
        expect(next.querySelector(".om-mcp-entitlement-cta")).not.toBeNull();
        await act(async () => {
          delayed.resolve(hostOk({ state: "signed-out" }));
          await handle?.ready;
        });
        expect(next.querySelector(".om-mcp-entitlement-cta")).not.toBeNull();
        expect(container.childElementCount).toBe(0);
      } finally {
        delayed.resolve(hostOk({ state: "signed-out" }));
        await act(async () => other?.unmount());
        next.remove();
      }
      return;
    }
    await act(async () => {
      handle = mount(container, {
        ...host.context(),
        locale: scenario === "different-locale" ? "de" : "en",
      });
      await handle.ready;
      if (scenario === "account-race")
        host.emit("session@1", "accountChanged", { state: "signed-in", user: { id: "other" } });
    });
    const cached = ["return", "pinned", "pin-miss", "nonhome"].includes(scenario);
    expect(Boolean(container.querySelector(".om-fable-explore"))).toBe(cached);
    expect(Boolean(container.querySelector(`img[src="${template.posterUrl}"]`))).toBe(cached);
    if (cached) {
      const restored = container.querySelector<HTMLImageElement>(
        `img[src="${template.posterUrl}"]`,
      )!;
      expect(restored.loading).toBe("eager");
      expect(restored.style.opacity).toBe(scenario === "pinned" ? "1" : "0");
      expect(restored.style.transition).toBe(scenario === "pinned" ? "none" : "");
      if (scenario === "pinned") {
        container.style.visibility = "hidden";
        vi.spyOn(restored, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
      }
      await act(async () => restored.dispatchEvent(new Event("load")));
      expect(restored.style.opacity).toBe("1");
      if (scenario === "pinned") {
        await act(async () => {
          await new Promise(requestAnimationFrame);
        });
        container.style.visibility = "";
        await act(async () => {
          history.pushState({ key: "settings-again", idx: 1 }, "", "/settings/general");
          await handle?.unmount();
        });
        history.replaceState(originalState, "", path);
        await act(async () => {
          handle = mount(container, host.context());
          await handle.ready;
        });
        const again = container.querySelector<HTMLImageElement>(
          `img[src="${template.posterUrl}"]`,
        )!;
        expect(again.style.opacity).toBe("1");
        expect(again.style.transition).toBe("none");
      }
    }
  } finally {
    await act(async () => handle?.unmount());
    waiting.resolve(Response.json({ items: [], next: null }));
    container.remove();
  }
});

it("leaves standalone SWR data intact when a hosted request fails after unmount", async () => {
  history.replaceState(null, "", "/motion");
  const container = document.body.appendChild(document.createElement("div"));
  const disk = safeLocalStorage()!;
  const key = "om:swr:v1:private:standalone:untouched";
  const response = Promise.withResolvers<Response>();
  const latePath = "/late-response";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith(latePath)
        ? response.promise
        : Response.json({ error: "Sign in required" }, { status: 401 }),
    ),
  );
  disk.setItem(key, "standalone");
  const handle = mount(container, createFakeHost({ product: "motion" }).context());
  try {
    await act(async () => handle.ready);
    const request = motionApi(latePath).catch((error: Error) => error);
    await act(async () => handle.unmount());
    response.resolve(Response.json({ error: "Sign in required" }, { status: 401 }));
    expect(await request).toMatchObject({ status: 401 });
    expect(disk.getItem(key)).toBe("standalone");
  } finally {
    await act(async () => handle.unmount());
    disk.removeItem(key);
    container.remove();
  }
});

it("mirrors the shell theme on the mounted root and releases its observer", async () => {
  history.replaceState(null, "", "/motion");
  const html = document.documentElement;
  const originalAttributes = [...html.attributes].map(({ name, value }) => [name, value] as const);
  html.lang = "ja";
  html.dataset.odUi = "";
  html.dataset.theme = "light";
  const storageKey = "hf-studio-ui-preferences";
  const storage = safeLocalStorage()!;
  const preferences = JSON.stringify({ theme: "dark", embeddedTheme: "system" });
  storage.setItem(storageKey, preferences);
  const styles = document.createElement("style");
  styles.textContent = readFileSync(
    resolve(__dirname, "../../../packages/design-system/tokens.css"),
    "utf8",
  );
  const chrome = document.createElement("meta");
  chrome.name = "theme-color";
  chrome.content = "#ffffff";
  chrome.dataset.dark = "#000000";
  const scheme = document.createElement("meta");
  scheme.name = "color-scheme";
  scheme.content = "light";
  document.head.append(styles, chrome, scheme);
  const container = document.body.appendChild(document.createElement("div"));
  const mutations: MutationRecord[] = [];
  const htmlObserver = new MutationObserver((records) => mutations.push(...records));
  htmlObserver.observe(html, { attributes: true });
  const observe = vi.spyOn(MutationObserver.prototype, "observe");
  const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
  let handle: MountHandle | undefined;
  try {
    await act(async () => {
      handle = mount(container, createFakeHost({ product: "motion" }).context());
    });
    const root = container.querySelector<HTMLElement>(
      ".om-root[data-motion-ui][data-motion-studio]",
    )!;
    expect(root.dataset.theme).toBe("light");
    const probe = root.appendChild(document.createElement("div"));
    probe.style.backgroundColor = "var(--motion-bg)";
    const light = getComputedStyle(probe).backgroundColor;
    expect(light).toBe("#ffffff");

    html.dataset.theme = "dark";
    await vi.waitFor(() => expect(root.dataset.theme).toBe("dark"));
    expect(getComputedStyle(probe).backgroundColor).toBe("#191a1b");
    expect(chrome.content).toBe("#ffffff");
    expect(scheme.content).toBe("light");
    expect(storage.getItem(storageKey)).toBe(preferences);
    expect(root.hasAttribute("data-theme-preference")).toBe(false);

    const observesHostTheme = observe.mock.calls.findIndex(
      ([target, options]) => target === html && options?.attributeFilter?.join() === "data-theme",
    );
    expect(observesHostTheme).toBeGreaterThanOrEqual(0);
    await act(async () => handle?.unmount());
    handle = undefined;
    expect(container.childNodes).toHaveLength(0);
    expect(disconnect.mock.contexts).toContain(observe.mock.contexts[observesHostTheme]);
    expect(
      [...mutations, ...htmlObserver.takeRecords()].map((record) => record.attributeName),
    ).toEqual(["data-theme"]);
  } finally {
    await act(async () => handle?.unmount());
    htmlObserver.disconnect();
    for (const name of html.getAttributeNames()) html.removeAttribute(name);
    for (const [name, value] of originalAttributes) html.setAttribute(name, value);
    container.remove();
    styles.remove();
    chrome.remove();
    scheme.remove();
    storage.removeItem(storageKey);
  }
});

it("leaves host attributes alone when two pending writes finish after unmount", async () => {
  history.replaceState(null, "", "/motion");
  const html = document.documentElement;
  const container = document.body.appendChild(document.createElement("div"));
  const mutations: MutationRecord[] = [];
  const observer = new MutationObserver((records) => mutations.push(...records));
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let handle: MountHandle | undefined;
  try {
    await act(async () => {
      handle = mount(container, createFakeHost({ product: "motion" }).context());
    });
    const firstWrite = whileScriptWrites(() => first.promise);
    const secondWrite = whileScriptWrites(() => second.promise);
    expect(container.querySelector(".om-root")?.hasAttribute("data-preview-changing")).toBe(true);
    observer.observe(html, { attributes: true });
    await act(async () => handle?.unmount());
    handle = undefined;

    first.resolve();
    await firstWrite;
    mutations.push(...observer.takeRecords());
    expect.soft(mutations.map(({ attributeName }) => attributeName)).toEqual([]);

    second.resolve();
    await secondWrite;
    mutations.push(...observer.takeRecords());
    expect(mutations.map(({ attributeName }) => attributeName)).toEqual([]);
  } finally {
    first.resolve();
    second.resolve();
    await act(async () => handle?.unmount());
    observer.disconnect();
    container.remove();
  }
});

it("clears the new preview marker when a write from the previous mount finishes last", async () => {
  history.replaceState(null, "", "/motion");
  const container = document.body.appendChild(document.createElement("div"));
  const host = createFakeHost({ product: "motion" });
  const previous = Promise.withResolvers<void>();
  const current = Promise.withResolvers<void>();
  const marker = "data-preview-changing";
  let handle: MountHandle | undefined;
  try {
    await act(async () => {
      handle = mount(container, host.context());
    });
    const previousWrite = whileScriptWrites(() => previous.promise);
    await act(async () => {
      handle?.unmount();
      handle = mount(container, host.context());
    });
    const currentWrite = whileScriptWrites(() => current.promise);
    const root = container.querySelector(".om-root")!;
    expect(root.hasAttribute(marker)).toBe(true);
    current.resolve();
    await currentWrite;
    previous.resolve();
    await previousWrite;

    expect({
      changing: isPreviewChanging(),
      root: root.hasAttribute(marker),
      host: document.documentElement.hasAttribute(marker),
    }).toEqual({ changing: false, root: false, host: false });
  } finally {
    previous.resolve();
    current.resolve();
    await act(async () => handle?.unmount());
    container.remove();
  }
});

it("isolates private editor, workspace and modal signals across live mounts", async () => {
  history.replaceState(null, "", "/motion?embed=1");
  const calls = () => ({ flush: vi.fn(), location: vi.fn(), modal: vi.fn() });
  const first = calls();
  const second = calls();
  let trigger!: () => Promise<void>;
  function Probe({ listeners }: { listeners: ReturnType<typeof calls> }) {
    const edits = usePendingEdits();
    const workspace = useHistory();
    const modal = useModal();
    useEffect(() => {
      const offFlush = edits.addStudioPendingEditFlushListener(listeners.flush);
      const offLocation = workspace.subscribeWorkspaceLocation(listeners.location);
      const offModal = modal.subscribeMagi2ModalChange(listeners.modal);
      if (listeners === first) {
        trigger = async () => {
          await edits.flushStudioPendingEdits({ blur: false });
          await workspace.navigateWorkspaceHistory(location.href);
          modal.setMagi2ModalOpenSignal(true);
          modal.setMagi2ModalOpenSignal(false);
        };
      }
      return () => {
        offFlush();
        offLocation();
        offModal();
      };
    }, [edits, workspace, modal, listeners]);
    return null;
  }
  const handles: MountHandle[] = [];
  try {
    await act(async () => {
      for (const listeners of [first, second]) {
        const handle = mount(
          document.createElement("div"),
          createFakeHost({ product: "motion", basePath: "/motion" }).context(),
          {
            rootOptions: {},
            wrapRoot: (app) => app,
            overlay: <Probe listeners={listeners} />,
          },
        );
        handles.push(handle);
        await handle.ready;
      }
    });
    for (const callback of [...Object.values(first), ...Object.values(second)])
      callback.mockClear();
    await act(trigger);
    expect(first.flush).toHaveBeenCalledTimes(1);
    expect(first.location).toHaveBeenCalledTimes(1);
    expect(first.modal.mock.calls).toEqual([[true], [false]]);
    for (const callback of Object.values(second)) expect.soft(callback).not.toHaveBeenCalled();

    await act(async () => handles.pop()?.unmount());
    await act(trigger);
    expect(first.location).toHaveBeenCalledTimes(2);
    for (const callback of Object.values(second)) expect.soft(callback).not.toHaveBeenCalled();
  } finally {
    await act(async () => handles.forEach((handle) => handle.unmount()));
  }
});

describe.each(["/", "/motion"])("browser host at %s", (basePath) => {
  const path = (href: string) => (basePath === "/" ? href : basePath + href);

  it("opens a deep link, navigates in the workspace, and traverses Back and Forward", async () => {
    history.replaceState(null, "", path("/mcp-setup/claude?setup=manual"));
    const container = document.createElement("div");
    container.dataset.odProduct = "motion";
    document.body.append(container);
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const host = createFakeHost({ product: "motion", basePath });
    let handle: MountHandle | undefined;
    try {
      await act(async () => {
        handle = basePath === "/" ? mountAt(container, basePath) : mount(container, host.context());
      });
      expect(campaignsEnabled()).toBe(basePath === "/");
      expect(container.querySelector(".om-mcp-page")).not.toBeNull();
      expect(location.pathname + location.search).toBe(path("/mcp-setup/claude?setup=manual"));

      const codex = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (tab) => tab.textContent?.trim() === "Codex",
      );
      expect(codex).toBeDefined();
      await act(async () => codex?.click());
      expect(location.pathname + location.search).toBe(path("/mcp-setup?host=codex"));
      expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
        "Codex",
      );

      await act(async () => {
        history.back();
      });
      expect(location.pathname + location.search).toBe(path("/mcp-setup/claude?setup=manual"));
      expect(container.querySelector(".om-mcp-page")).not.toBeNull();
      await act(async () => {
        history.forward();
      });
      expect(location.pathname + location.search).toBe(path("/mcp-setup?host=codex"));
      expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
        "Codex",
      );

      if (basePath !== "/") {
        const fullPage = vi.spyOn(location, "assign").mockImplementation(() => {});
        for (const gatewayPath of ["/auth/upgrade-handoff", "/mcp/guide"]) {
          expect(workspaceHref(gatewayPath)).toBe(gatewayPath);
          await navigateWorkspaceHistory(gatewayPath);
          expect(host.state.chrome.at(-1)).toEqual({
            method: "navigate",
            params: { to: gatewayPath, replace: false },
          });
          expect(fullPage).not.toHaveBeenCalled();
          expect(location.pathname + location.search).toBe(path("/mcp-setup?host=codex"));
        }
      }
    } finally {
      await act(async () => handle?.unmount());
      container.remove();
    }
    expect(container.childNodes).toHaveLength(0);
    const listeners = added.mock.calls.filter(([type]) => type === "popstate");
    expect(listeners.length).toBeGreaterThan(0);
    for (const [type, listener] of listeners) {
      expect(
        removed.mock.calls.some(([event, callback]) => event === type && callback === listener),
      ).toBe(true);
    }
  });
});

it.each([
  ["/motion", "/motion", "Motion Studio"],
  ["/motion/?page=motion", "/motion", "Motion Studio"],
  ["/motion/?page=mcp&host=claude", "/motion/mcp-setup?host=claude", "Claude Code"],
])("opens %s at %s", async (initialPath, canonicalPath, heading) => {
  history.replaceState(null, "", initialPath);
  const container = document.createElement("div");
  document.body.append(container);
  let handle: MountHandle | undefined;
  try {
    await act(async () => {
      handle = mount(
        container,
        createFakeHost({ product: "motion", basePath: "/motion" }).context(),
      );
    });
    expect(location.pathname + location.search).toBe(canonicalPath);
    expect(container.querySelector("h1")?.textContent).toContain(heading);
  } finally {
    await act(async () => handle?.unmount());
    container.remove();
  }
});

it.each([
  ["/motion/?page=motion&template=demo", "/motion?template=demo"],
  ["/motion/?page=motion&embed=1", "/motion?embed=1"],
  ["/motion/?page=motion#project/p1", "/motion#project/p1"],
  ["/motion/#project/project?t=4", "/motion/editor/project#project/project?t=4"],
])("preserves the query or hash when redirecting %s to %s", async (initialPath, canonicalPath) => {
  history.replaceState(null, "", initialPath);
  const container = document.createElement("div");
  document.body.append(container);
  let handle: MountHandle | undefined;
  try {
    await act(async () => {
      handle = mount(
        container,
        createFakeHost({ product: "motion", basePath: "/motion" }).context(),
      );
    });
    expect(location.pathname + location.search + location.hash).toBe(canonicalPath);
  } finally {
    await act(async () => handle?.unmount());
    container.remove();
  }
});

it.each(["/", "/motion"])("leaves host history alone after unmount at %s", async (basePath) => {
  history.replaceState(null, "", basePath === "/" ? "/" : "/motion/explore");
  const container = document.createElement("div");
  document.body.append(container);
  let handle: MountHandle | undefined;
  try {
    await act(async () => {
      handle = mountAt(container, basePath);
    });
    expect(location.pathname).toBe(basePath === "/" ? "/explore" : "/motion/explore");
    expect(container.querySelector(".om-explore-host .om-explore")).not.toBeNull();
  } finally {
    await act(async () => handle?.unmount());
    container.remove();
  }

  history.replaceState({ idx: 3, usr: { host: true } }, "", "/host-page");
  const push = vi.spyOn(history, "pushState");
  const replace = vi.spyOn(history, "replaceState");
  const go = vi.spyOn(history, "go");
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  writeWorkspaceHistory("/skills");
  await replaceWorkspaceLocationState({ stale: true });
  moveWorkspaceHistory(-1);
  initializeWorkspaceHistory();
  await navigateWorkspaceHistory("/auth/login");

  expect.soft(push).not.toHaveBeenCalled();
  expect.soft(replace).not.toHaveBeenCalled();
  expect.soft(go).not.toHaveBeenCalled();
  expect.soft(assign).not.toHaveBeenCalled();
  expect(location.pathname).toBe("/host-page");
  expect(history.state).toEqual({ idx: 3, usr: { host: true } });
});

it.each(["/", "/motion"])(
  "opens the explicit project from an editor deep link at %s",
  async (basePath) => {
    const projectId = "11111111-1111-4111-8111-111111111111";
    const pathname = `${basePath === "/" ? "" : basePath}/editor/${projectId}`;
    history.replaceState(null, "", pathname);
    setCachedCloudDisklessMode(true);
    const fetcher = vi.fn(async (_url: string) =>
      Response.json({ error: "Sign in required", errorCode: "auth_required" }, { status: 401 }),
    );
    vi.stubGlobal("fetch", fetcher);
    const container = document.createElement("div");
    document.body.append(container);
    let handle: MountHandle | undefined;
    try {
      await act(async () => {
        handle = mountAt(container, basePath);
      });
      expect(container.querySelector('[data-testid="project-auth-required"]')).not.toBeNull();
      expect(
        fetcher.mock.calls.some(([url]) => url.endsWith(`/preview/open?projectId=${projectId}`)),
      ).toBe(true);
      expect(location.pathname).toBe(pathname);
    } finally {
      await act(async () => handle?.unmount());
      container.remove();
    }
  },
);

it.each([
  { time: "2026-12-11T23:59:00+08:00", visible: true },
  { time: "2026-12-12T00:00:00+08:00", visible: false },
])("uses the campaign cutoff in standalone Explore at $time", async ({ time, visible }) => {
  history.replaceState(null, "", "/explore");
  setCampaignsEnabled(false);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(time));
  const container = document.body.appendChild(document.createElement("div"));
  let handle: ReturnType<typeof mountLegacyStudio> | undefined;
  try {
    await act(async () => {
      handle = mountLegacyStudio(container);
      await handle.ready;
    });
    expect(container.querySelector("[data-bf-hero]") !== null).toBe(visible);
    expect(container.querySelector("h1.om-explore-title") !== null).toBe(!visible);
  } finally {
    await act(async () => handle?.unmount());
    container.remove();
    vi.useRealTimers();
  }
});

it("opens Settings from a standalone bookmark", async () => {
  history.replaceState(null, "", "/?page=settings&section=general");
  const container = document.createElement("div");
  document.body.append(container);
  let handle: MountHandle | undefined;
  try {
    await act(async () => {
      handle = mountLegacyStudio(container);
    });
    expect(location.pathname).toBe("/settings/general");
    expect(container.querySelector(".om-settings-main")).not.toBeNull();
  } finally {
    await act(async () => handle?.unmount());
    container.remove();
  }
});

it("keeps the standalone 404, pricing, auth recovery and entitlement actions available", async () => {
  history.replaceState(null, "", "/404");
  const container = document.body.appendChild(document.createElement("div"));
  let handle: MountHandle | undefined;
  try {
    await act(async () => {
      handle = mountLegacyStudio(container);
    });
    await vi.waitFor(() =>
      expect(container.querySelector(".om-not-found-code")?.textContent).toBe("404"),
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".om-not-found-action")?.click(),
    );
    expect(location.pathname).toBe("/explore");

    const pricing = container.querySelector<HTMLAnchorElement>('a[aria-label^="Pricing"]');
    expect(pricing?.pathname).toBe("/auth/upgrade-handoff");

    await act(async () =>
      notifyAuthRecovery({
        kind: "auth_unavailable",
        status: 503,
        message: "Try again",
      }),
    );
    const recovery = container.querySelector('[role="alert"][data-kind="auth_unavailable"]');
    expect(recovery?.textContent).toContain("Temporarily unable to verify your login status");
    const retry = [...(recovery?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "Retry",
    );
    expect(retry).toBeDefined();
    await act(async () => retry?.click());
    expect(container.querySelector('[data-kind="auth_unavailable"]')).toBeNull();

    await act(async () => openEntitlementModal({ mode: "guest", hookId: "header_signin" }));
    await vi.waitFor(() =>
      expect(document.querySelector("#om-epm-title")?.textContent).toContain("Sign in to continue"),
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          '[role="dialog"][aria-labelledby="om-epm-title"] button[aria-label="Close"]',
        )
        ?.click(),
    );
    expect(document.querySelector("#om-epm-title")).toBeNull();
  } finally {
    await act(async () => handle?.unmount());
    container.remove();
  }
});

it.each([
  "/MOTION/explore",
  "/motion/Mcp-setup",
  "/motion/design/Projects/demo",
  "/motion/models/Hub/demo",
  "/motion/models/Hub/demo/extra",
  "/motion/studios/Game",
  "/motion/studios/Game/text-to-video",
  "/motion/settings/general",
])("renders the Motion 404 at %s", async (pathname) => {
  history.replaceState(null, "", pathname);
  const container = document.createElement("div");
  document.body.append(container);
  let handle: MountHandle | undefined;
  try {
    await act(async () => {
      handle = mount(
        container,
        createFakeHost({ product: "motion", basePath: "/motion" }).context(),
      );
    });
    expect(container.querySelector("h1")?.textContent).toBe("Page not found");
  } finally {
    await act(async () => handle?.unmount());
    container.remove();
  }
});

it("requests the runtime descriptor and editor bootstrap at mount without reading runtime meta tags", async () => {
  const projectId = "11111111-1111-4111-8111-111111111111";
  history.replaceState(null, "", `/motion/editor/${projectId}`);
  for (const [name, content] of [
    ["openmotion-runtime", "cloud-diskless"],
    ["openmotion-preview-origin", "https://preview.example.test"],
    ["openmotion-console-url", "https://console.example.test/cloud"],
    ["openmotion-pricing-url", "https://console.example.test/pricing"],
  ]) {
    const meta = document.createElement("meta");
    meta.name = name;
    meta.content = content;
    document.head.append(meta);
  }
  const fetcher = vi.fn(async (_url: string) =>
    Response.json({ error: "Sign in required", errorCode: "auth_required" }, { status: 401 }),
  );
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("__OPENMOTION_OBSERVABILITY__", {
    dsn: "https://publickey@sentry.example.invalid/42",
    deploymentMode: "cloud-container",
  });
  const selectors: string[] = [];
  for (const target of [document, Element.prototype]) {
    for (const method of ["querySelector", "querySelectorAll"] as const) {
      const original = target[method] as (this: ParentNode, selector: string) => unknown;
      vi.spyOn(target, method).mockImplementation(function (this: ParentNode, selector: string) {
        selectors.push(selector);
        return original.call(this, selector);
      } as never);
    }
  }
  const container = document.createElement("div");
  document.body.append(container);
  let handle: MountHandle | undefined;
  let requestedAtMount: string[] = [];
  try {
    await act(async () => {
      handle = mount(
        container,
        createFakeHost({
          product: "motion",
          basePath: "/motion",
          env: { features: { diskless: true } },
        }).context(),
      );
      requestedAtMount = fetcher.mock.calls.map(([url]) => url.replace(/\?projectId=[^&]+$/, ""));
    });
    expect(requestedAtMount).toEqual([
      MOTION_RUNTIME_CONFIG_ROUTE,
      buildProjectApiPath(projectId) + "?view=editor",
      projectSourceReadUrl(projectId, "index.html"),
    ]);
    expect(container.querySelector('[data-testid="project-auth-required"]')).not.toBeNull();
    expect(isBrowserObservabilityEnabled()).toBe(false);
    expect(selectors.length).toBeGreaterThan(0);
    const metaReads = new Set(selectors.filter((selector) => selector.includes("openmotion-")));
    expect(
      [...metaReads].filter((selector) => !/openmotion-(console|pricing)-url/.test(selector)),
    ).toEqual([]);
  } finally {
    await act(async () => handle?.unmount());
    container.remove();
    document.head.replaceChildren();
  }
});

it.each([
  { state: "signed-out", guestMode: false },
  { state: "signed-out", guestMode: true },
  { state: "signed-in", user: { id: "initial-user" } },
] as const)(
  "refreshes the account UI when a host changes from $state ($guestMode)",
  async (account) => {
    history.replaceState(null, "", "/motion/mcp-setup/claude");
    const container = document.body.appendChild(document.createElement("div"));
    const host = createFakeHost({ product: "motion", state: { account } });
    let handle: MountHandle | undefined;
    try {
      await act(async () => {
        handle = mount(container, host.context());
      });
      const signIn = () => container.querySelector<HTMLButtonElement>(".om-mcp-entitlement-cta");
      expect(Boolean(signIn())).toBe(account.state === "signed-out");
      expect(host.calls).toContainEqual(
        expect.objectContaining({
          kind: "invoke",
          capability: "session@1",
          method: "getAccount",
        }),
      );

      const switched =
        account.state === "signed-in"
          ? ({ state: "signed-out", guestMode: true } as const)
          : ({ state: "signed-in", user: { id: "next-user" } } as const);
      await act(async () => {
        host.state.account = switched;
        host.emit("session@1", "accountChanged", switched);
      });
      expect(Boolean(signIn())).toBe(switched.state === "signed-out");
      if (switched.state === "signed-out") {
        await act(async () => signIn()!.click());
        expect(host.state.chrome).toContainEqual({
          method: "requestSignIn",
          params: { hookId: "mcp_oauth" },
        });
      }
    } finally {
      await act(async () => handle?.unmount());
      container.remove();
    }
    expect(host.activeSubscriptions()).toBe(0);
  },
);

it("rolls back synchronous initialization failures and accepts a trailing slash on remount", async () => {
  const host = createFakeHost({ product: "motion", basePath: "/motion/" });
  const ctx = host.context();
  const el = document.createElement("div");
  const env = { ...ctx.env, serviceBase: "/motion/_svc", shellAssetPrefix: "/bad//prefix" };
  expect(() => mount(el, { ...ctx, env })).toThrow(/serviceBase/);
  expect(usesShellStorage()).toBe(false);
  expect(serviceBase()).toBe("");
  expect(host.activeSubscriptions()).toBe(0);
  const valid = { ...ctx.env, serviceBase: env.serviceBase };
  const next = mount(el, { ...ctx, env: valid });
  try {
    expect(serviceBase()).toBe(env.serviceBase);
    expect(mountedServiceSession()).toBeDefined();
  } finally {
    await next.unmount();
    await next.ready;
  }
  expect(host.activeSubscriptions()).toBe(0);
  expect(serviceBase()).toBe("");
});

it("refreshes the same account before retrying the mounted editor after a gateway outage", async () => {
  const projectId = "11111111-1111-4111-8111-111111111111";
  history.replaceState(null, "", "/motion/editor/" + projectId);
  const host = createFakeHost({
    product: "motion",
    basePath: "/motion",
    state: { account: { state: "signed-in", user: { id: "same" } } },
  });
  const ctx = host.context();
  const env = { ...ctx.env, serviceBase: "/motion/_svc" };
  const fetcher = vi.fn(async (_url: string) =>
    Response.json({ state: "unavailable" }, { status: 503 }),
  );
  vi.stubGlobal("fetch", fetcher);
  const container = document.body.appendChild(document.createElement("div"));
  let handle: MountHandle | undefined;
  try {
    await act(async () => {
      const mounted = mount(container, { ...ctx, env });
      handle = mounted;
      await mounted.ready;
    });
    const retry = container.querySelector<HTMLButtonElement>(
      '[data-testid="project-auth-unavailable"] button',
    );
    expect(retry).toBeTruthy();
    fetcher.mockClear();
    host.calls.length = 0;
    await act(async () => retry!.click());
    expect(host.calls).toContainEqual(
      expect.objectContaining({ method: "getAccount", params: { refresh: true } }),
    );
    expect(
      fetcher.mock.calls.some(([url]) => url.endsWith("/preview/open?projectId=" + projectId)),
    ).toBe(true);
    expect(container.querySelector('[data-testid="project-auth-unavailable"]')).toBeTruthy();
  } finally {
    await act(async () => handle?.unmount());
    container.remove();
  }
});

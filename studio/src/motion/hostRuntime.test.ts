// @vitest-environment happy-dom
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import type { RuntimeEnv } from "@opendesignai/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { serviceUrl } from "../../../shared/motion-service-url";
import { MOTION_RUNTIME_CONFIG_ROUTE } from "../../../shared/spa-routes";
import { projectSourceReadUrl } from "../../../shared/project-source-url";
import { testPattern } from "../../../scripts/boundary/policy";
import { CLOUD_P1_FEATURES, isCloudFeatureEnabled } from "./runtime/cloudFeatures";
import {
  ensureCloudDisklessMode,
  getCachedCloudDisklessMode,
  hasCloudShellSignal,
  isolatedGamePlayOrigin,
  setCachedCloudDisklessMode,
  warmCloudDisklessMode,
} from "./runtime/cloudRuntime";
import { hasEditorOpeningPreload } from "../utils/editorOpeningValidation";
import { buildProjectApiPath } from "../utils/projectRouting";
import { studioApiFetch } from "../utils/studioApiFetch";
import {
  afterHostRuntime,
  connectHostRuntime,
  isolatedPreviewOrigin,
  pendingHostRuntime,
} from "./hostRuntime";
import { isDesktopApp } from "./shell/host";

const projectId = "11111111-1111-4111-8111-111111111111";
const treeUrl = buildProjectApiPath(projectId) + "?view=editor";
const entryUrl = buildProjectApiPath(projectId, "/files/index.html");
const legacyGlobal = window as { __OPENMOTION_OBSERVABILITY__?: { deploymentMode?: string } };
let fetcher: ReturnType<
  typeof vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>
>;
let descriptor: () => Response;
let disconnect: (() => void) | undefined;

function env(features: Record<string, boolean>, mode: RuntimeEnv["mode"] = "web"): RuntimeEnv {
  return { mode, features };
}

function legacyDocument(cloud: boolean) {
  if (!cloud) return;
  const runtime = document.createElement("meta");
  runtime.name = "openmotion-runtime";
  runtime.content = "cloud-diskless";
  runtime.dataset.editorOpen = "1";
  runtime.dataset.fileSource = "query";
  const preview = document.createElement("meta");
  preview.name = "openmotion-preview-origin";
  preview.content = "https://legacy-preview.example.test";
  document.head.append(runtime, preview);
  legacyGlobal.__OPENMOTION_OBSERVABILITY__ = { deploymentMode: "cloud-container" };
}

function requested() {
  return fetcher.mock.calls.map(([input]) => String(input).replace(/\?projectId=[^&]+$/, ""));
}

beforeEach(() => {
  setCachedCloudDisklessMode(null);
  descriptor = () =>
    Response.json({ diskless: true, previewOrigin: "https://preview.example.test/ignored" });
  fetcher = vi.fn(async (input: RequestInfo | URL) =>
    String(input).startsWith(MOTION_RUNTIME_CONFIG_ROUTE)
      ? descriptor()
      : Response.json({ revision: "r1" }),
  );
  vi.stubGlobal("fetch", fetcher);
});

afterEach(() => {
  disconnect?.();
  disconnect = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete legacyGlobal.__OPENMOTION_OBSERVABILITY__;
  document.head.replaceChildren();
  history.replaceState(null, "", "/");
  setCachedCloudDisklessMode(null);
});

it.each([
  ["https://app.example.test", "https://example.test", null],
  ["https://app.example.test", "https://play.app.example.test", null],
  ["https://app.example.test", "http://play.example.net", null],
  ["https://app.example.test", "http://localhost:4000", "http://localhost:4000"],
  ["https://app.example.test", "https://play.example.net", "https://play.example.net"],
  ["http://localhost:3000", "http://localhost:3001", "http://localhost:3001"],
  ["http://localhost:3000", "http://localhost:3000", null],
  ["http://localhost:3000", "http://play.example.net", null],
] as const)("validates the game play origin relative to %s (%s)", (app, play, expected) => {
  vi.stubGlobal("location", new URL(app));
  expect(isolatedGamePlayOrigin(play)).toBe(expected);
});

it.each([
  ["absent", {}, true],
  ["true", { diskless: true }, true],
  ["false", { diskless: false }, false],
])("applies features.diskless %s to every cloud switch", async (_, features, cloud) => {
  legacyDocument(!cloud);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  disconnect = connectHostRuntime(env(features), true);
  const switches = Object.fromEntries(
    Object.keys(CLOUD_P1_FEATURES).map((key) => [
      key,
      isCloudFeatureEnabled(key as keyof typeof CLOUD_P1_FEATURES),
    ]),
  );
  const expected = Object.fromEntries(
    Object.entries(CLOUD_P1_FEATURES).map(([key, enabled]) => [key, cloud ? enabled : true]),
  );

  expect(switches).toEqual(expected);
  expect(getCachedCloudDisklessMode()).toBe(cloud);
  warmCloudDisklessMode();
  await expect(ensureCloudDisklessMode()).resolves.toBe(cloud);
  expect(requested()).toEqual(cloud ? [MOTION_RUNTIME_CONFIG_ROUTE] : []);
  expect(warn).toHaveBeenCalledTimes("diskless" in features ? 0 : 1);

  disconnect();
  disconnect = undefined;
  expect(getCachedCloudDisklessMode()).toBe(!cloud);
});

it("reads the preview origin from the Motion runtime descriptor instead of the document", async () => {
  legacyDocument(true);
  expect(isolatedPreviewOrigin()).toBe("https://legacy-preview.example.test");
  disconnect = connectHostRuntime(env({ diskless: true }), true);
  const preload = vi.fn();
  afterHostRuntime(preload);

  expect(isolatedPreviewOrigin()).toBeUndefined();
  expect(preload).not.toHaveBeenCalled();
  await pendingHostRuntime();
  expect(isolatedPreviewOrigin()).toBe("https://preview.example.test");
  expect(preload).toHaveBeenCalledOnce();
  expect(pendingHostRuntime()).toBeUndefined();
  expect(requested()).toEqual([MOTION_RUNTIME_CONFIG_ROUTE]);

  disconnect();
  disconnect = undefined;
  expect(isolatedPreviewOrigin()).toBe("https://legacy-preview.example.test");
});

it("reports a failed descriptor to the editor route and requests it again", async () => {
  descriptor = () => Response.json({ error: "unavailable" }, { status: 503 });
  disconnect = connectHostRuntime(env({ diskless: true }), true);
  const preload = vi.fn();
  afterHostRuntime(preload);

  await expect(pendingHostRuntime()).rejects.toThrow("503");
  expect(preload).not.toHaveBeenCalled();
  descriptor = () => Response.json({ previewOrigin: null });
  await expect(pendingHostRuntime()).resolves.toBeUndefined();
  expect(isolatedPreviewOrigin()).toBeUndefined();
  expect(requested()).toEqual([MOTION_RUNTIME_CONFIG_ROUTE, MOTION_RUNTIME_CONFIG_ROUTE]);
});

it("times out a stalled cloud descriptor, retries, and skips it for a local backend", async () => {
  vi.useFakeTimers();
  try {
    fetcher.mockImplementationOnce(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );
    disconnect = connectHostRuntime(env({ diskless: true }), true);
    const outcome = vi.fn();
    void pendingHostRuntime()?.then(outcome, outcome);
    await vi.advanceTimersByTimeAsync(8000);
    expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ name: "TimeoutError" }));
    await expect(pendingHostRuntime()).resolves.toBeUndefined();
    expect(isolatedPreviewOrigin()).toBe("https://preview.example.test");
    expect(requested()).toEqual([MOTION_RUNTIME_CONFIG_ROUTE, MOTION_RUNTIME_CONFIG_ROUTE]);

    disconnect();
    fetcher.mockClear();
    descriptor = () => new Response(null, { status: 404 });
    disconnect = connectHostRuntime(env({ diskless: false }), true);
    expect(pendingHostRuntime()).toBeUndefined();
    expect(requested()).toEqual([]);
    expect(isolatedPreviewOrigin()).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("aborts the descriptor and suppresses callbacks from a disconnected mount", async () => {
  legacyDocument(true);
  const descriptorPending = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(descriptorPending.promise);
  disconnect = connectHostRuntime(env({ diskless: true }), true);
  const callback = vi.fn(isolatedPreviewOrigin);
  afterHostRuntime(callback);
  const settled = pendingHostRuntime();

  disconnect();
  disconnect = undefined;
  descriptorPending.resolve(descriptor());
  await settled;
  expect(callback).not.toHaveBeenCalled();
  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
});

it("starts the descriptor and the editor bootstrap together and hands them to the first reads", async () => {
  history.replaceState(null, "", `/editor/${projectId}?session=${projectId}`);
  disconnect = connectHostRuntime(env({ diskless: true }), true);

  expect(requested()).toEqual([
    MOTION_RUNTIME_CONFIG_ROUTE,
    treeUrl,
    projectSourceReadUrl(projectId, "index.html"),
  ]);
  for (const [, init] of fetcher.mock.calls) expect(init?.credentials).toBe("same-origin");
  expect(hasEditorOpeningPreload(projectId)).toBe(true);

  await studioApiFetch(treeUrl, { signal: new AbortController().signal });
  await studioApiFetch(entryUrl);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await studioApiFetch(treeUrl);
  expect(fetcher).toHaveBeenCalledTimes(4);

  disconnect();
  disconnect = undefined;
  expect(hasEditorOpeningPreload(projectId)).toBe(false);
});

it("does not prefetch an editor bootstrap outside a direct editor link", () => {
  history.replaceState(null, "", `/editor/${projectId}?templates=1`);
  disconnect = connectHostRuntime(env({ diskless: true }), true);
  expect(requested()).toEqual([MOTION_RUNTIME_CONFIG_ROUTE]);
  expect(hasEditorOpeningPreload(projectId)).toBe(false);
});

it.each([true, false])(
  "derives credentials, file reads and editor activation from diskless %s",
  async (diskless) => {
    legacyDocument(!diskless);
    disconnect = connectHostRuntime(env({ diskless }), true);
    await studioApiFetch(entryUrl);

    expect(fetcher).toHaveBeenLastCalledWith(
      diskless ? projectSourceReadUrl(projectId, "index.html") : entryUrl,
      expect.objectContaining({ credentials: diskless ? "same-origin" : "omit" }),
    );
    for (const signal of ["session", "fileSource", "editorOpen"] as const) {
      expect(hasCloudShellSignal(signal)).toBe(diskless);
    }
  },
);

it("reads desktop mode from the mount environment in both hosts", () => {
  for (const product of [true, false]) {
    disconnect = connectHostRuntime(env({ diskless: true }, "desktop"), product);
    expect(isDesktopApp()).toBe(true);
    disconnect();
    disconnect = connectHostRuntime(env({ diskless: true }, "web"), product);
    expect(isDesktopApp()).toBe(false);
    disconnect();
    disconnect = undefined;
  }
});

it("keeps the standalone host on the document's runtime tags", async () => {
  legacyDocument(true);
  disconnect = connectHostRuntime(env({ diskless: false }), false);
  expect(getCachedCloudDisklessMode()).toBe(true);
  expect(isolatedPreviewOrigin()).toBe("https://legacy-preview.example.test");
  expect(pendingHostRuntime()).toBeUndefined();
  expect(requested()).toEqual([]);
});

it("reads no openmotion meta tag while mounted in a product host", async () => {
  history.replaceState(null, "", `/editor/${projectId}`);
  legacyDocument(true);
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
  disconnect = connectHostRuntime(env({ diskless: true }), true);
  await pendingHostRuntime();
  getCachedCloudDisklessMode();
  await ensureCloudDisklessMode();
  isolatedPreviewOrigin();
  isDesktopApp();
  for (const signal of ["session", "fileSource", "editorOpen"] as const)
    hasCloudShellSignal(signal);
  await studioApiFetch(entryUrl);
  hasEditorOpeningPreload(projectId);

  expect(selectors.filter((selector) => selector.includes("openmotion-"))).toEqual([]);

  disconnect();
  disconnect = undefined;
  getCachedCloudDisklessMode();
  expect(selectors.some((selector) => selector.includes("openmotion-"))).toBe(true);
});

it("limits openmotion meta reads to the standalone shell and its runtime entry points", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const shell = new Set(
    ["scripts/boundary/shell-files.txt", "scripts/boundary/non-product-sources.txt"].flatMap(
      (list) => readFileSync(path.join(root, list), "utf8").split(/\r?\n/).filter(Boolean),
    ),
  );
  const sources = globSync("studio/src/**/*.{ts,tsx}", { cwd: root })
    .filter((file) => !testPattern.test(file))
    .map((file) => ({ file, text: readFileSync(path.join(root, file), "utf8") }));
  const readers = (names: string) =>
    sources
      .filter(({ text }) => new RegExp(`["'\\[=]openmotion-(?:${names})\\b`).test(text))
      .map(({ file }) => file)
      .sort();

  const allMeta = readers("runtime|preview-origin|console-url|pricing-url|game-play-origin");
  expect(allMeta.length).toBeGreaterThan(0);
  expect(allMeta.filter((file) => !shell.has(file))).toEqual([
    "studio/src/motion/runtime/accountOffer.ts",
    "studio/src/motion/runtime/cloudRuntime.ts",
  ]);
  expect(readers("runtime|preview-origin")).toEqual(["studio/src/motion/runtime/cloudRuntime.ts"]);
  expect(
    sources
      .filter(({ text }) => /initBrowserObservability|__OPENMOTION_OBSERVABILITY__/.test(text))
      .map(({ file }) => file)
      .filter((file) => !shell.has(file)),
  ).toEqual(["studio/src/motion/runtime/cloudRuntime.ts"]);
});

it("keeps the later mount's environment when an earlier mount with the same env disconnects", () => {
  const shared = env({ diskless: true }, "desktop");
  const first = connectHostRuntime(shared, true);
  disconnect = connectHostRuntime(shared, true);
  first();
  expect(isDesktopApp()).toBe(true);
});

it("releases a superseded mount's runtime as soon as the next mount connects", () => {
  history.replaceState(null, "", `/editor/${projectId}`);
  const first = connectHostRuntime(env({ diskless: true }), true);
  expect(hasEditorOpeningPreload(projectId)).toBe(true);

  disconnect = connectHostRuntime(env({ diskless: false }), false);
  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(hasEditorOpeningPreload(projectId)).toBe(false);
  expect(getCachedCloudDisklessMode()).toBe(false);
  expect(pendingHostRuntime()).toBeUndefined();
  first();
});

it("routes the descriptor and direct editor preloads before the first render and restores root URLs", async () => {
  const serviceBase = "/motion/_svc";
  history.replaceState(null, "", `/motion/editor/${projectId}`);
  disconnect = connectHostRuntime({ ...env({ diskless: true }), serviceBase }, true, "/motion/");
  expect(serviceUrl("/__od/features")).toBe("/motion/_shell/__od/features");
  expect(requested()).toEqual([
    serviceBase + MOTION_RUNTIME_CONFIG_ROUTE,
    serviceBase + treeUrl,
    serviceBase + projectSourceReadUrl(projectId, "index.html"),
  ]);
  await studioApiFetch(treeUrl);
  await studioApiFetch(entryUrl);
  expect(fetcher).toHaveBeenCalledTimes(3);
  disconnect();
  expect(buildProjectApiPath(projectId) + "?view=editor").toBe(treeUrl);
});

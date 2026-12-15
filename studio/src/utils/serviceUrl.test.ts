// @vitest-environment happy-dom
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { MOTION_RUNTIME_CONFIG_ROUTE } from "../../../shared/spa-routes";
import { testPattern } from "../../../scripts/boundary/policy";
import { connectServiceBase, isMountedServicePath, serviceUrl } from "../../../shared/motion-service-url";
import { assetDownloadUrl } from "../../../shared/asset-library";
import { brandCatalogFile } from "../../../shared/brand-catalog";
import { canonicalProjectPreviewUrl } from "../player/lib/previewMediaUrl";
import { createWorkspaceHistory } from "../motion/runtime/workspaceHistory";
import { buildProjectApiPath } from "./projectRouting";
import { serviceFetch } from "../motion/runtime/diagnosticRequests";
import { studioProjectUrl } from "./studioApiFetch";

const base = "/motion/_svc";
const project = buildProjectApiPath("p");
const download = assetDownloadUrl("a", "v", "Movie");
const paths = [
  project + "/preview-token", download, "/design-api/sessions/s",
  "/auth/login?returnTo=%2Fmotion#part", "/mcp", "/oauth/authorize", "/connect/config?host=mcp",
  "/mcp-ui/app", "/install.md", "/design-system/icons.svg#icon-play", "/web/connect.js",
  "/editor-assets/app.js", "/guide-assets/viewer.css", "/icons/timeline/a.svg",
  "/__hyperframes_config", "/preview-browser-export.js", "/favicon.ico",
];
let disconnect: (() => void) | undefined;
afterEach(() => {
  disconnect?.();
  vi.unstubAllGlobals();
});

it("rejects parent segments within mounted paths while preserving query strings", () => {
  const path = base + project;
  expect(isMountedServicePath(path)).toBe(false);
  disconnect = connectServiceBase(base);
  expect(isMountedServicePath(path + "?returnTo=/../")).toBe(true);
  for (const suffix of ["/../other", "/%2e./other", "/..", "/%2E%2e?x"]) {
    expect(isMountedServicePath(path + suffix)).toBe(false);
  }
});

it("matches service segments once, leaves signed objects and shell navigation alone", () => {
  for (const path of paths) expect(serviceUrl(path)).toBe(path);
  disconnect = connectServiceBase(base + "/", "/motion/_shell");
  expect(serviceUrl("/__od/features/v1/probe")).toBe("/motion/_shell/__od/features/v1/probe");
  for (const path of paths) {
    expect(serviceUrl(path)).toBe(base + path);
    expect(serviceUrl(base + path)).toBe(base + path);
    expect(serviceUrl(location.origin + path)).toBe(location.origin + base + path);
  }
  for (const path of [
    "/motion", "/motion/_shell/assets/app.js", "/mcp-setup", "/authors", "/apiary", "/webinar",
    "data:image/png,a", "blob:https://example.test/x", "//cdn.example.test/api/a",
    "https://store.example.test/api/signed?key=x%2Fy&signature=9+4",
  ]) expect(serviceUrl(path)).toBe(path);
  expect(() => connectServiceBase("//other.test")).toThrow();
  expect(() => connectServiceBase("/motion/../other")).toThrow();
  const previous = disconnect;
  disconnect = connectServiceBase(undefined);
  previous();
  for (const path of paths) expect(serviceUrl(path)).toBe(path);
});

it("keeps project identity, downloads, router basenames and preview origins distinct", async () => {
  disconnect = connectServiceBase(base);
  const route = MOTION_RUNTIME_CONFIG_ROUTE + "?view=probe";
  expect(studioProjectUrl(route, "p")).toBe(base + route + "&projectId=p");
  expect(buildProjectApiPath("p", "/preview")).toBe(base + project + "/preview");
  expect(assetDownloadUrl("a", "v", "Movie")).toBe(base + download);
  expect(brandCatalogFile("clean", "favicon")).toMatch(/^\/motion\/_svc\/motion-api\/brand-kits\/catalog\/clean\/favicon\?/);
  const isolated = new URL("https://preview.test/api/projects/p/preview/~assets/lease/a.jpg?pt=x&v=2");
  expect(canonicalProjectPreviewUrl(isolated, buildProjectApiPath("p", "/preview/"), location.origin, true))
    .toBe(location.origin + base + project + "/preview/a.jpg?v=2");
  const history = createWorkspaceHistory();
  const navigate = vi.fn();
  history.registerWorkspaceHistoryBridge({
    product: true, basename: "/motion", navigate: vi.fn(), getIndex: () => 0,
    getLocationState: () => null, chrome: { navigate } as never,
  });
  expect(history.workspaceHref("/mcp-setup")).toBe("/motion/mcp-setup");
  expect(history.workspaceHref("/mcp")).toBe(base + "/mcp");
  await history.navigateWorkspaceHistory("/auth/login?prompt=none");
  expect(navigate).toHaveBeenCalledWith({ to: base + "/auth/login?prompt=none", replace: false });
});

it("preserves original request objects by default and keeps methods, headers and bodies when mounted", async () => {
  const fetcher = vi.fn(async (_input: RequestInfo | URL) => Response.json({}));
  vi.stubGlobal("fetch", fetcher);
  const request = new Request(location.origin + project, {
    method: "POST", headers: { "X-Request-ID": "r1" }, body: "body",
  });
  await serviceFetch(request);
  expect(fetcher.mock.calls[0][0]).toBe(request);
  disconnect = connectServiceBase(base);
  await serviceFetch(request);
  const sent = fetcher.mock.calls[1][0] as Request;
  expect(sent.url).toBe(location.origin + base + project);
  expect(sent.method).toBe("POST");
  expect(sent.headers.get("X-Request-ID")).toBe("r1");
  expect(await sent.text()).toBe("body");
  const signed = new URL("https://store.example.test/api/file?key=a%2Fb");
  await serviceFetch(signed);
  expect(fetcher.mock.calls[2][0]).toBe(signed);
});

it("keeps Studio transport and root service literals behind the resolver", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const violations: string[] = [];
  for (const file of globSync("**/*.{ts,tsx,js,jsx}", { cwd: root })) {
    // Only the native transport adapter can call fetch and EventSource directly.
    if (testPattern.test("/" + file) || file === "motion/runtime/diagnosticRequests.ts") continue;
    const text = readFileSync(path.join(root, file), "utf8").replace(/^\s*\/\/.*$/gm, "");
    if (/\bfetch\s*\(|\bnew\s+EventSource\s*\(/.test(text) ||
        /\b(?:src|poster|href)\s*=\s*\{?\s*["'`]\/(?:api|motion-api|design-api|auth|mcp|connect|design-system|editor-assets|guide-assets|web|icons\/timeline)(?:\/|["'`?#])/.test(text)) {
      violations.push(file);
    }
  }
  expect(violations).toEqual([]);
});

it.for(["", "/motion/_svc"])("hands only complete shell alias segments and history sources to the mounted host (%s)", async (serviceBase) => {
  disconnect = connectServiceBase(serviceBase);
  const nav = createWorkspaceHistory();
  const navigate = vi.fn();
  const internal = vi.fn();
  nav.registerWorkspaceHistoryBridge({
    product: true, basename: "/motion", navigate: internal, getIndex: () => 2,
    getLocationState: () => null, chrome: { navigate } as never,
  });
  const aliases = ["explore", "community", "settings", "studios/game", "game", "design", "agent", "super-agent", "pricing", "billing"];
  for (const alias of aliases) {
    const path = "/" + alias + "/detail?tab=latest#top";
    await nav.navigateWorkspaceHistory(path, true);
    if (serviceBase) expect(navigate).toHaveBeenLastCalledWith({ to: "/motion" + path, replace: true });
    else expect(internal).toHaveBeenLastCalledWith(path, expect.objectContaining({ replace: true }));
  }
  expect(nav.restoreWorkspaceSource({ href: location.origin + "/motion/explore?medium=video", index: 1 })).toBe(true);
  if (serviceBase) expect(navigate).toHaveBeenLastCalledWith({ to: "/motion/explore?medium=video", replace: false });
  else expect(internal).toHaveBeenLastCalledWith(-1);
  const local = ["/explorer", "/studios/gameplay", "/assets", "/editor/p", "/brand-kit", "/mcp-setup"];
  for (const path of local) await nav.navigateWorkspaceHistory(path);
  expect(navigate).toHaveBeenCalledTimes(serviceBase ? aliases.length + 1 : 0);
  expect(internal).toHaveBeenCalledTimes(local.length + (serviceBase ? 0 : aliases.length + 1));
});

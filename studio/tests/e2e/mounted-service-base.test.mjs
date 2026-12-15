// Run with node studio/tests/e2e/mounted-service-base.test.mjs. No API, account or network required.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { launchStudioChrome } from "./chrome-executable.mjs";

const shell = "/motion/_shell/";
const server = await createServer({
  configFile: fileURLToPath(new URL("../../vite.config.ts", import.meta.url)),
  base: shell,
  server: { host: "127.0.0.1", port: 0, hmr: false },
});
// Root URLs recorded from the unconfigured pilot host. Startup requests can overlap.
const startup = [
  "GET /api/motion/runtime-config",
  "GET /motion-api/projects",
  "GET /motion-api/project/status?view=summary",
  "GET /__od/features/v1/motion.platform.flag-probe",
  "GET /design-system/providers/claudecode-color.svg",
  "GET /motion-api/template-catalog?category=all&locale=en&limit=10&offset=0&covered=true",
];
const paths = [
  "GET /motion-api/project/status?view=probe",
  "POST /motion-api/assets/uploads/tickets",
  "POST /motion-api/assets/uploads/a/parts",
  "PUT /motion-api/assets/uploads/a/part/1?sig=a%2Fb",
  "POST /motion-api/assets/uploads/a/complete-multipart",
  "POST /motion-api/assets/uploads/a/confirm",
  "POST /api/projects/p/preview-token",
  "GET /api/events?orderedEdits=1&projectId=p&openingHead=1",
  "GET /motion-api/assets/a/versions/v/file?download=&title=My+file",
  "GET /api/render/job/download?projectId=p",
  "GET /auth/login?returnTo=%2Fmotion",
  "GET /design-system/brand/favicon.svg",
];
let browser;
try {
  await server.listen();
  ({ browser } = await launchStudioChrome());
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  for (const serviceBase of [undefined, "/motion/_svc"]) {
    const page = await browser.newPage();
    await page.setCacheEnabled(false);
    const fixture = `<!doctype html>
      <html lang="en"><head><link rel="icon" href="data:,"></head>
      <body><div id="slot"></div><script type="module">
        import { mount } from "${shell}src/motion/App.tsx";
        import { motionApi } from "${shell}src/motion/useWorkspace.ts";
        import { workspaceHref } from "${shell}src/motion/runtime/workspaceHistory.ts";
        import { studioApiFetch, studioProjectUrl } from "${shell}src/utils/studioApiFetch.ts";
        import { uploadCloudProjectFile } from "${shell}src/hooks/cloudProjectUpload.ts";
        import { serviceEvents, serviceFetch } from "${shell}src/motion/runtime/diagnosticRequests.ts";
        import { assetDownloadUrl } from "${shell}@fs/${fileURLToPath(new URL("../../../shared/asset-library.ts", import.meta.url))}";
        import { designSystemAsset } from "${shell}src/utils/serviceAssets.ts";
        const bridge = {};
        if (location.pathname !== "/motion/explore") {
          window.exits = [];
          bridge.invoke = async (capability, method, params) => {
            if (capability === "chrome@1" && method === "navigate") {
              window.exits.push(params.to);
              return { ok: true, data: null };
            }
            return { ok: false, error: { code: "UNSUPPORTED", message: "Test host" } };
          };
        }
        window.motion = mount(document.querySelector("#slot"), {
          basePath: "/motion", locale: "en", bridge,
          env: ${JSON.stringify({ mode: "web", features: { diskless: true }, serviceBase })},
        });
        window.probe = async () => {
          await motionApi("/project/status?view=probe");
          const result = await uploadCloudProjectFile({
            projectId: "p", file: new File(["abc"], "clip.mp4", { type: "video/mp4" }),
            targetPath: "assets/clip.mp4", multipartThresholdBytes: 1,
          });
          if (result.status !== "imported") throw new Error(result.diagnostic || result.reason);
          await studioApiFetch("/api/projects/p/preview-token", {method: "POST"});
          await new Promise((resolve, reject) => {
            const stream = serviceEvents(studioProjectUrl("/api/events?orderedEdits=1", "p") + "&openingHead=1");
            stream.onmessage = () => { stream.close(); resolve(); };
            stream.onerror = () => { stream.close(); reject(new Error("SSE failed")); };
          });
          for (const src of [
            assetDownloadUrl("a", "v", "My file"),
            studioProjectUrl("/api/render/job/download", "p"),
            workspaceHref("/auth/login?returnTo=%2Fmotion"),
            designSystemAsset("brand/favicon.svg"),
          ]) {
            const image = new Image();
            image.src = src;
            await image.decode().catch(() => {});
          }
          await serviceFetch("https://storage.example.test/api/signed?key=a%2Fb");
        };
      </script></body></html>`;
    const entries = ["/motion/", "/motion/editor/11111111-1111-4111-8111-111111111111"];
    const requests = [],
      leaks = [],
      external = [];
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.protocol === "data:" || url.protocol === "blob:") return request.continue();
      if (url.origin !== origin) {
        external.push(url.href);
        return request.respond({ headers: { "access-control-allow-origin": "*" }, body: "" });
      }
      if (serviceBase && !url.pathname.startsWith("/motion/")) leaks.push(url.href);
      if (
        request.isNavigationRequest() &&
        (url.pathname === "/motion/explore" || entries.includes(url.pathname))
      )
        return request.respond({ contentType: "text/html", body: fixture });
      if (url.pathname.startsWith(shell) && !url.pathname.startsWith(shell + "__od/"))
        return request.continue();
      requests.push(request.method() + " " + url.pathname + url.search);
      if (url.pathname.includes("/__od/")) return request.respond({ status: 404, body: "{}" });
      if (request.resourceType() === "eventsource")
        return request.respond({ contentType: "text/event-stream", body: "data: ok\n\n" });
      if (url.pathname.endsWith("/uploads/tickets"))
        return request.respond({
          body: JSON.stringify({ mode: "multipart", uploadId: "a", totalParts: 1, partSize: 3 }),
        });
      if (url.pathname.endsWith("/a/parts"))
        return request.respond({
          body: JSON.stringify({
            urls: [
              {
                partNumber: 1,
                uploadUrl: paths.find((entry) => entry.startsWith("PUT ")).slice(4),
                sizeBytes: 3,
              },
            ],
          }),
        });
      if (request.method() === "PUT")
        return request.respond({ headers: { ETag: '"part-1"' }, body: "" });
      if (url.pathname.endsWith("/a/confirm"))
        return request.respond({ body: JSON.stringify({ state: "committed" }) });
      // Guest startup reads have no session. Avoid inventing a partial project catalogue.
      const status =
        url.pathname.endsWith("/projects") || url.search === "?view=summary" ? 401 : 200;
      return request.respond({ status, contentType: "application/json", body: "{}" });
    });
    page.on("pageerror", (error) => console.error(error.message));
    await page.goto(origin + "/motion/explore");
    await page.waitForSelector("#slot .motion-workspace", { timeout: 12000 }).catch((error) => {
      console.error(requests, leaks);
      throw error;
    });
    // The shell frame can be visible while the lazy Explore module is still loading.
    const deadline = Date.now() + 12000;
    while (requests.length < startup.length && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await page.waitForNetworkIdle({ idleTime: 150 });
    const start = requests.length;
    await page.evaluate(() => window.probe());
    assert.deepEqual(leaks, []);
    const scoped = (path) => {
      if (!serviceBase) return path;
      return path.replace(" /", " " + (path.startsWith("GET /__od/") ? shell : serviceBase + "/"));
    };
    assert.deepEqual(requests.slice(0, start).sort(), startup.map(scoped).sort());
    assert.ok(external.includes("https://storage.example.test/api/signed?key=a%2Fb"));
    assert.deepEqual(requests.slice(start), paths.map(scoped));
    console.log(serviceBase ?? "default", requests.length, "requests, all probes passed");
    if (serviceBase) {
      await page.setViewport({ width: 1600, height: 980 });
      for (const entry of entries) {
        await page.goto(origin + entry);
        await page.waitForSelector('#slot button[aria-label="Game Studio"]', { timeout: 12000 });
        const before = page.url();
        for (const label of ["Explore", "OpenDesign · Back to Explore", "Game Studio"]) {
          await page.click('#slot button[aria-label="' + label + '"]');
        }
        assert.deepEqual(
          await page.evaluate(() => window.exits.map((to) => new URL(to, location.href).pathname)),
          ["/motion/explore", "/motion/explore", "/motion/studios/game"],
        );
        assert.equal(page.url(), before);
        assert.deepEqual(leaks, []);
      }
      console.log("Shell navigation passed from home and editor");
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}

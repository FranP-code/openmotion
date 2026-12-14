import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { launchStudioChrome } from "./chrome-executable.mjs";

const NOTICE = "The service is temporarily unavailable. We will keep trying to reconnect.";
const server = await createServer({
  configFile: fileURLToPath(new URL("../../vite.config.ts", import.meta.url)),
  server: { host: "127.0.0.1", port: 0 },
});
let browser;
try {
  await server.listen();
  ({ browser } = await launchStudioChrome());
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const fixture = await server.transformIndexHtml(
    "/motion/explore",
    `<!doctype html><html lang="en" data-theme="dark"><body style="margin:0">
    <div id="slot" style="height:100dvh;width:100%"></div>
    <script type="module">
      import "/design-system/tokens.css";
      import "/src/styles/standalone.css";
      import { mount } from "/src/motion/App.tsx";
      window.motion = mount(document.querySelector("#slot"), {
        basePath: "/motion", locale: "en", bridge: {}, env: { mode: "web", features: {} },
      });
    </script></body></html>`,
  );
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 800 });
  await page.setRequestInterception(true);
  let outage = "network";
  let apiRequests = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== origin) return request.abort();
    if (request.isNavigationRequest() && url.pathname === "/motion/explore") {
      return request.respond({ contentType: "text/html", body: fixture });
    }
    if (/^\/(?:api|auth|motion-api)(?:\/|$)/.test(url.pathname)) {
      apiRequests++;
      if (outage === "network") return request.abort("connectionrefused");
      return outage === "none"
        ? request.respond({ contentType: "application/json", status: 401, body: "{}" })
        : request.respond({
            contentType: "text/html",
            status: 503,
            body: "<html><body>503 Service Temporarily Unavailable</body></html>",
          });
    }
    return request.continue();
  });
  const noticeVisible = (text) =>
    [...document.querySelectorAll('[role="alert"]')].some((node) =>
      node.textContent.includes(text),
    );

  await page.goto(`${origin}/motion/explore`);
  await page.waitForSelector("#slot .om-application .motion-workspace");
  await page.waitForFunction(noticeVisible, {}, NOTICE);
  const blocked = await page.evaluate(() => {
    const alert = document.querySelector('[role="alert"]').getBoundingClientRect();
    const workspace = document.querySelector("#slot .motion-workspace").getBoundingClientRect();
    return {
      alertArea: alert.width * alert.height,
      workspaceArea: workspace.width * workspace.height,
      dialogs: document.querySelectorAll('[role="dialog"], [aria-modal="true"]').length,
    };
  });
  console.log("Outage notice and workspace:", blocked);
  assert.ok(blocked.workspaceArea > 0, "the workspace still renders during the outage");
  assert.ok(blocked.alertArea < blocked.workspaceArea / 4, "the notice does not cover the page");
  assert.equal(blocked.dialogs, 0, "the notice is not modal");

  outage = "gateway";
  const failedReads = apiRequests;
  await page.evaluate((text) => {
    const alert = [...document.querySelectorAll('[role="alert"]')].find((node) =>
      node.textContent.includes(text),
    );
    [...alert.querySelectorAll("button")].find((button) => button.textContent === "Retry").click();
  }, NOTICE);
  for (let waited = 0; apiRequests === failedReads && waited < 5000; waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(apiRequests > failedReads, "Retry reads the workspace again");
  await page.waitForFunction(noticeVisible, {}, NOTICE);

  outage = "none";
  await page.waitForFunction(
    (text) => {
      return ![...document.querySelectorAll('[role="alert"]')].some((node) =>
        node.textContent.includes(text),
      );
    },
    {},
    NOTICE,
  );
  assert.ok(await page.$("#slot .om-application .motion-workspace"));
  console.log("Outage notice cleared after the API recovered.");

  await page.evaluate(() => window.motion.unmount());
} finally {
  await browser?.close();
  await server.close();
}

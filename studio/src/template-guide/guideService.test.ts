// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { serviceUrl } from "../../../shared/motion-service-url";
import { declareCloudDisklessMode } from "../motion/runtime/cloudRuntime";
import { connectGuideService } from "./guideService";
import { handleGuideAction } from "./actions";

it.each(["", "/motion/_svc"])(
  "boots a full-page guide from its own viewer URL (%s)",
  async (base) => {
    const viewer = document.createElement("script");
    viewer.src = base + "/guide-assets/viewer.js";
    history.replaceState(null, "", `${base}/api/template-source/demo/preview.html`);
    const disconnect = connectGuideService(document, viewer);
    const clearCloud = declareCloudDisklessMode(!base);
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const send = vi.fn(async (_url: string) => Response.json({ title: "Demo" }));
    vi.stubGlobal("fetch", send);
    try {
      expect(document.documentElement.dataset.motionServiceBase ?? "").toBe(base);
      expect(document.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe(
        base ? base + "/favicon.svg" : undefined,
      );
      expect(serviceUrl("/design-system/ui.css")).toBe(base + "/design-system/ui.css");
      expect(serviceUrl("/guide-assets/viewer.css")).toBe(base + "/guide-assets/viewer.css");
      expect(await handleGuideAction("demo", "library", undefined, "en")).toEqual({
        url: location.origin + (base ? "/motion" : "") + "/?templates=1&template=demo",
      });
      await handleGuideAction("demo", "copy", undefined, "en");
      expect(send.mock.calls[0][0]).toBe(`${base}/motion-api/phase1/call`);
      expect(write.mock.calls[0][0]).toContain(location.origin + base + "/install.md");
    } finally {
      disconnect();
      clearCloud();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      document.querySelector('link[rel="icon"]')?.remove();
      delete document.documentElement.dataset.motionServiceBase;
      history.replaceState(null, "", "/");
    }
  },
);

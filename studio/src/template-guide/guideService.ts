import { connectServiceBase, serviceBase, serviceUrl } from "../../../shared/motion-service-url";

export function connectGuideService(doc: Document, viewer: Element | null) {
  const root = doc.documentElement;
  // Full pages get the gateway prefix from the server's viewer script, embedded guides from Studio.
  if (!root.dataset.motionServiceBase) {
    const script = viewer instanceof HTMLScriptElement ? viewer : null;
    const src = script && new URL(script.src, doc.baseURI);
    const base = src?.pathname.match(/^(.+)\/guide-assets\/viewer\.js$/)?.[1];
    if (src && base && src.origin === location.origin && location.pathname.startsWith(base + "/")) {
      root.dataset.motionServiceBase = base;
    }
  }
  const disconnect = connectServiceBase(root.dataset.motionServiceBase);
  if (
    root.dataset.motionServiceBase &&
    window === window.parent &&
    !doc.querySelector('link[rel~="icon"]')
  ) {
    const icon = doc.createElement("link");
    icon.rel = "icon";
    icon.href = serviceUrl("/favicon.svg");
    doc.head.append(icon);
  }
  return disconnect;
}

export function guideLibraryPath(id: string) {
  const mount = serviceBase().replace(/\/_svc$/, "");
  return `${mount}/?templates=1&template=${encodeURIComponent(id)}`;
}

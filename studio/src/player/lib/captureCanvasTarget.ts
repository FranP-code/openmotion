function hasVisibleText(node: Node): boolean {
  if (node.nodeType === 3) return Boolean((node.nodeValue ?? "").replace(/\s+/g, "").trim());
  if (node.nodeType !== 1) return false;
  const tag = (node as Element).tagName.toUpperCase();
  if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE" || tag === "CANVAS") {
    return false;
  }
  if (!node.childNodes || node.childNodes.length === 0) {
    return Boolean((node.textContent ?? "").replace(/\s+/g, "").trim());
  }
  for (const child of Array.from(node.childNodes)) {
    if (hasVisibleText(child)) return true;
  }
  return false;
}

export function findPureCanvasTarget(root: Element, stageW: number, stageH: number): HTMLCanvasElement | null {
  if (root instanceof HTMLCanvasElement) return root;
  const canvases = root.querySelectorAll("canvas");
  if (canvases.length !== 1) return null;
  if (hasVisibleText(root)) return null;
  if (root.querySelector("img,svg,video")) return null;
  const canvas = canvases[0]!;
  const rect = canvas.getBoundingClientRect();
  return rect.width >= stageW * 0.9 && rect.height >= stageH * 0.9 ? canvas : null;
}

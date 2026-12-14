import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDesignSystemFile } from "../../packages/design-system/index.js";

export const DEFAULT_RUNTIME_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const STATIC_MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "application/octet-stream",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".m4a": "audio/mp4",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

// ---------------------------------------------------------------------------
// Read-Only Static Asset Helpers (Design System, Studio SPA, MCP UI, GSAP)
// ---------------------------------------------------------------------------

export function resolveSafeSubpath(rootDir: string, relativePath: string): string | null {
  const cleaned = relativePath.replace(/^\/+/, "");
  if (!cleaned || cleaned.includes("\\") || /[\x00-\x1f]/.test(cleaned)) {
    return null;
  }
  const parts = cleaned.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    return null;
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, cleaned);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

function matchesIfNoneMatch(headerValue: string | null | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === "*") return true;
  const normalizedTarget = etag.replace(/^W\//i, "");
  return trimmed.split(",").some((candidate) => {
    const token = candidate.trim();
    return token === etag || token.replace(/^W\//i, "") === normalizedTarget;
  });
}

export async function readStaticResponse(
  filePath: string,
  options: {
    cacheControl?: string;
    corsAll?: boolean;
    headOnly?: boolean;
    etag?: boolean;
    ifNoneMatch?: string | null;
  } = {},
): Promise<Response | null> {
  const mimeType = STATIC_MIME_TYPES[path.extname(filePath).toLowerCase()];
  if (!mimeType) return null;
  try {
    const bytes = await readFile(filePath);
    const headers = new Headers({
      "Content-Type": mimeType,
      "Content-Length": String(bytes.byteLength),
      "X-Content-Type-Options": "nosniff",
    });
    if (options.cacheControl) headers.set("Cache-Control", options.cacheControl);
    if (options.corsAll) headers.set("Access-Control-Allow-Origin", "*");
    if (options.etag) {
      const etag = `"sha256:${createHash("sha256").update(bytes).digest("hex")}"`;
      headers.set("ETag", etag);
      if (matchesIfNoneMatch(options.ifNoneMatch, etag)) {
        headers.delete("Content-Type");
        headers.delete("Content-Length");
        return new Response(null, { status: 304, headers });
      }
    }
    return new Response(options.headOnly ? null : new Uint8Array(bytes), {
      status: 200,
      headers,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Pure read-only static handler for `/design-system/*`, `/web/design-system/*`,
 * `/favicon.svg`, `/editor-assets/*`, `/guide-assets/*`, `/web/catalog/*`,
 * `/web/inline-video.html`, `/mcp-ui/template-recommendations/*`, and `/api/vendor/gsap/*`.
 */
export async function serveStaticAsset(
  pathname: string,
  runtimeRoot = DEFAULT_RUNTIME_ROOT,
  headOnly = false,
  options: { allowSourcemaps?: boolean; ifNoneMatch?: string | null } = {},
): Promise<Response | null> {
  if (options.allowSourcemaps === false && pathname.toLowerCase().endsWith(".map")) {
    return null;
  }

  // 1. Design system package assets (supports both `/design-system/*` and `/web/design-system/*`).
  const designFile = resolveDesignSystemFile(pathname);
  if (designFile) {
    const target = resolveSafeSubpath(path.join(runtimeRoot, "packages/design-system"), designFile);
    if (!target) return null;
    const isFont = /\.(?:ttf|woff2?)$/i.test(designFile);
    return readStaticResponse(target, {
      corsAll: isFont,
      cacheControl: isFont
        ? "public, max-age=86400, stale-while-revalidate=604800"
        : "public, max-age=3600, stale-while-revalidate=86400",
      etag: true,
      ifNoneMatch: options.ifNoneMatch,
      headOnly,
    });
  }

  // 2. Favicon
  if (pathname === "/favicon.svg") {
    return readStaticResponse(path.join(runtimeRoot, "packages/design-system/brand/favicon.svg"), {
      cacheControl: "public, max-age=3600, stale-while-revalidate=86400",
      etag: true,
      ifNoneMatch: options.ifNoneMatch,
      headOnly,
    });
  }

  // 3. Built Studio assets
  if (
    /^\/editor-assets\/[a-zA-Z0-9_.-]+$/.test(pathname) ||
    /^\/guide-assets\/viewer\.(js|css)$/.test(pathname)
  ) {
    const target = resolveSafeSubpath(path.join(runtimeRoot, "studio/build"), pathname);
    if (!target) return null;
    const response = await readStaticResponse(target, {
      cacheControl: "public, max-age=31536000, immutable",
      headOnly,
    });
    if (response) return response;
    return new Response("Studio bundle asset not found. Run npm run build:studio.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  // 4. Web catalog static metadata & covers + inline-video player assets
  if (
    /^\/web\/catalog\/(?:hyperframes|template-frames|provenance|covers)\.json$/.test(pathname) ||
    /^\/web\/catalog\/(?:template-frames|covers)\/[a-f0-9]{24}\.(?:jpg|webp)$/.test(pathname) ||
    pathname === "/web/inline-video.html" ||
    pathname === "/web/inline-video.css" ||
    pathname === "/web/inline-video.js" ||
    pathname === "/web/inline-video-notices.txt" ||
    pathname === "/web/final-video-component.js"
  ) {
    const target = resolveSafeSubpath(runtimeRoot, pathname);
    if (!target) return null;
    return readStaticResponse(target, { cacheControl: "public, max-age=300", headOnly });
  }

  // 5. MCP Apps template-recommendations bundle
  if (pathname.startsWith("/mcp-ui/template-recommendations/")) {
    const sub = pathname.slice("/mcp-ui/template-recommendations/".length);
    if (/^(?:build|assets|project-previews)\//.test(sub) || sub === "inline.fragment.html") {
      const target = resolveSafeSubpath(
        path.join(runtimeRoot, "mcp-ui/template-recommendations"),
        sub,
      );
      if (!target) return null;
      return readStaticResponse(target, { cacheControl: "public, max-age=3600", headOnly });
    }
  }

  return null;
}

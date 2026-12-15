import { serviceRoutePath, serviceUrl } from "../../../../shared/motion-service-url";
/**
 * Normalize a project preview URL after the caller has checked its source
 * origin. The accepted manifest can reference paths without a lease; direct
 * media reads may only rewrite an actual isolated asset lease.
 */
export function canonicalProjectPreviewUrl(
  url: URL,
  previewPath: string,
  studioOrigin: string,
  requireLease: boolean,
): string | undefined {
  const pathName = serviceRoutePath(url.pathname);
  const prefix = serviceRoutePath(previewPath);
  if (!pathName.startsWith(prefix)) return undefined;
  const tail = pathName.slice(prefix.length);
  const lease = /^~assets\/[^/]+\//.exec(tail);
  const path = lease ? tail.slice(lease[0].length) : tail;
  if (requireLease && (!lease || !path)) return undefined;
  const local = new URL(serviceUrl(prefix + path), studioOrigin);
  local.search = url.search;
  local.searchParams.delete("pt");
  local.hash = url.hash;
  return local.href;
}

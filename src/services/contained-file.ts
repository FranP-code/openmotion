import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

export function isSafeRelativePath(relative: string, maxLength: number): boolean {
  if (!relative || relative.length > maxLength || /[\\\x00-\x1f]/.test(relative)) return false;
  const parts = relative.split("/");
  return parts.every(
    (part) =>
      part.length > 0 &&
      part !== "." &&
      part !== ".." &&
      !part.startsWith(".") &&
      !part.includes(":"),
  );
}

/** Resolves a regular file below `rootDir`, refusing symbolic links at every segment. */
export async function resolveContainedFile(
  rootDir: string,
  relativePath: string,
  maxLength: number,
): Promise<string | null> {
  if (!isSafeRelativePath(relativePath, maxLength)) return null;
  // fail-open: a path that cannot be resolved is treated as absent.
  const resolvedRoot = await realpath(rootDir).catch(() => null);
  if (!resolvedRoot) return null;
  let current = resolvedRoot;
  for (const segment of relativePath.split("/")) {
    current = path.join(current, segment);
    // fail-open: a path that cannot be resolved is treated as absent.
    const info = await lstat(current).catch(() => null);
    if (!info || info.isSymbolicLink()) return null;
  }
  // fail-open: a path that cannot be resolved is treated as absent.
  const resolvedTarget = await realpath(current).catch(() => null);
  if (!resolvedTarget || !resolvedTarget.startsWith(resolvedRoot + path.sep)) return null;
  // fail-open: a path that cannot be resolved is treated as absent.
  const info = await lstat(resolvedTarget).catch(() => null);
  if (!info || !info.isFile()) return null;
  return resolvedTarget;
}

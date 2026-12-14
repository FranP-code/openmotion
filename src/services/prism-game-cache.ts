import {
  type PrismGameEntry,
  type PrismGamePublicationSnapshot,
} from "./prism-game-publication.ts";
import { access, lstat, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { isSha256Hex } from "../../shared/project-validation.ts";

export interface PrismPlayFileResult {
  readonly bytes: Buffer;
  readonly mimeType: string;
  readonly etag: string;
  readonly sizeBytes: number;
  readonly cacheControl: string;
}

export interface PrismBundleZipResult {
  readonly bytes: Buffer;
  readonly mimeType: string;
  readonly etag: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly cacheControl: string;
}

export interface PrismBundleMeta {
  readonly bundleSha256: string;
  readonly bundleBytes: number;
}

export interface MaterializedGame {
  readonly id: string;
  readonly sha256: string;
  readonly bundleSha256: string;
  readonly bundleBytes: number;
  readonly unpackedDir: string;
  readonly unpackedDirName: string;
  readonly bundleZipPath: string;
  readonly bundleZipName: string;
}

export interface ReadyMarker {
  artifactSha256: string;
  bundleSha256: string;
  bundleBytes: number;
}

export function parseReadyMarker(raw: string): ReadyMarker | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<ReadyMarker>;
      if (
        typeof parsed.artifactSha256 === "string" &&
        isSha256Hex(parsed.artifactSha256) &&
        typeof parsed.bundleSha256 === "string" &&
        isSha256Hex(parsed.bundleSha256) &&
        typeof parsed.bundleBytes === "number" &&
        Number.isSafeInteger(parsed.bundleBytes) &&
        parsed.bundleBytes > 0
      ) {
        return {
          artifactSha256: parsed.artifactSha256,
          bundleSha256: parsed.bundleSha256,
          bundleBytes: parsed.bundleBytes,
        };
      }
    } catch {
      // fail-open: a malformed ready marker means the entry is not materialized.
      return null;
    }
  }
  return null;
}

export async function computeDirectoryBytes(dir: string): Promise<number> {
  let total = 0;
  // fail-open: a missing cache directory has no entries.
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await computeDirectoryBytes(full);
    } else if (entry.isFile()) {
      // fail-open: a path that cannot be resolved is treated as absent.
      const info = await lstat(full).catch(() => null);
      if (info) total += info.size;
    }
  }
  return total;
}

export function isZipBuffer(bytes: Buffer): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

export async function pathExists(target: string): Promise<boolean> {
  return access(target).then(
    () => true,
    (error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    },
  );
}

export const PRISM_PLAY_PATH_MAX_LENGTH = 320;

export function synthesizeGameJson(entry: PrismGameEntry): Buffer {
  const payload = {
    id: entry.id,
    title: entry.title,
    description: entry.description,
    genre: entry.genre,
    ...(entry.genreId ? { genreId: entry.genreId } : {}),
    style: entry.style,
    setting: null,
    multiplayer: entry.multiplayer,
    maxPlayers: entry.maxPlayers,
    ...(entry.orientation ? { orientation: entry.orientation } : {}),
    status: "published",
    cover: entry.cover,
    entry: "index.html",
    controls: entry.controls,
    ...(entry.tags ? { tags: entry.tags } : {}),
    ...(entry.tagIds ? { tagIds: entry.tagIds } : {}),
    ...(entry.i18n ? { i18n: entry.i18n } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  return Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

/**
 * Removes superseded entries older than the cutoff, then evicts least recently used entries
 * until the cache fits its byte budget. `tryEvict` owns the pin and eviction bookkeeping.
 */
export async function sweepPrismGameCache(options: {
  cacheDir: string;
  cutoff: number;
  maxCacheBytes: number;
  current?: PrismGamePublicationSnapshot;
  tryEvict: (key: string, targetPath: string, kind: "dir" | "file") => Promise<boolean>;
}): Promise<void> {
  const { current, cutoff } = options;
  const retainedHashes = new Set<string>();
  const retainedDirs = new Set<string>();
  if (current) {
    for (const entry of current.entries) {
      if (!entry.artifact) continue;
      retainedHashes.add(entry.artifact.sha256);
      retainedDirs.add(`${entry.id}-${entry.artifact.sha256.slice(0, 16)}`);
    }
  }

  const unpackedRoot = path.join(options.cacheDir, "unpacked");
  const objectsDir = path.join(options.cacheDir, "objects");

  type CacheUnit = {
    key: string;
    kind: "dir" | "file";
    targetPath: string;
    bytes: number;
    mtimeMs: number;
    superseded: boolean;
  };

  const units: CacheUnit[] = [];
  // fail-open: a missing cache directory has no entries.
  const unpackedEntries = await readdir(unpackedRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of unpackedEntries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const targetPath = path.join(unpackedRoot, entry.name);
    // fail-open: a path that cannot be resolved is treated as absent.
    const info = await stat(targetPath).catch(() => null);
    if (!info) continue;
    const superseded = Boolean(current) && !retainedDirs.has(entry.name);
    if (superseded && info.mtimeMs < cutoff) {
      if (await options.tryEvict(entry.name, targetPath, "dir")) continue;
    }
    const bytes = await computeDirectoryBytes(targetPath);
    units.push({
      key: entry.name,
      kind: "dir",
      targetPath,
      bytes,
      mtimeMs: info.mtimeMs,
      superseded,
    });
  }

  // fail-open: a missing cache directory has no entries.
  const objectEntries = await readdir(objectsDir, { withFileTypes: true }).catch(() => []);
  for (const entry of objectEntries) {
    if (!entry.isFile()) continue;
    const digest = /^([a-f0-9]{64})\.zip$/.exec(entry.name)?.[1];
    if (!digest) continue;
    const targetPath = path.join(objectsDir, entry.name);
    // fail-open: a path that cannot be resolved is treated as absent.
    const info = await stat(targetPath).catch(() => null);
    if (!info) continue;
    const superseded = Boolean(current) && !retainedHashes.has(digest);
    if (superseded && info.mtimeMs < cutoff) {
      if (await options.tryEvict(entry.name, targetPath, "file")) continue;
    }
    units.push({
      key: entry.name,
      kind: "file",
      targetPath,
      bytes: info.size,
      mtimeMs: info.mtimeMs,
      superseded,
    });
  }

  let totalBytes = units.reduce((sum, unit) => sum + unit.bytes, 0);
  if (totalBytes <= options.maxCacheBytes) return;

  // Evict superseded inactive units first, then oldest-accessed (LRU) inactive units until within budget.
  const evictable = [...units].sort(
    (a, b) => Number(b.superseded) - Number(a.superseded) || a.mtimeMs - b.mtimeMs,
  );

  for (const unit of evictable) {
    if (totalBytes <= options.maxCacheBytes) break;
    if (await options.tryEvict(unit.key, unit.targetPath, unit.kind)) {
      totalBytes -= unit.bytes;
    }
  }
}

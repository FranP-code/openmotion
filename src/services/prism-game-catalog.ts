import { isSafeRelativePath, resolveContainedFile } from "./contained-file.ts";
import {
  type MaterializedGame,
  type PrismBundleMeta,
  type PrismBundleZipResult,
  type PrismPlayFileResult,
  type ReadyMarker,
  parseReadyMarker,
  isZipBuffer,
  pathExists,
  PRISM_PLAY_PATH_MAX_LENGTH,
  synthesizeGameJson,
  sweepPrismGameCache,
} from "./prism-game-cache.ts";
import {
  type PrismGameArtifact,
  type PrismGameEntry,
  type PrismGamePublicationSnapshot,
  readGamePublication,
  DEFAULT_PRISM_PROD_PUBLIC_ORIGIN,
  normalizeOriginUrl,
} from "./prism-game-publication.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GAME_TEMPLATE_ID_PATTERN, isListedGameTemplate } from "../../shared/game-contract.ts";
import {
  contentTypeForStaticGamePath,
  deflateZip,
  includedGameBundlePath,
  MAX_GAME_BUNDLE_BYTES,
  prepareStaticPlayHtml,
} from "../../shared/game-static-play.ts";
import { isSha256Hex } from "../../shared/project-validation.ts";
import { readProjectZip } from "../../shared/project-zip.ts";
import { boundedMediaBody, mediaDigest } from "../../shared/repository-media.ts";
import { CloudError } from "../contracts/errors.ts";
import type { PrismEnvironment } from "./prism-motion-catalog.ts";
const DEFAULT_PRISM_GAME_CACHE_DIR = path.join(tmpdir(), "openmotion-prism-games");
const ARCHIVE_TIMEOUT_MS = 60_000;
const RETIREMENT_GRACE_MS = 60 * 60 * 1000;
const DEFAULT_MAX_CACHE_BYTES = Math.floor(2.5 * 1024 * 1024 * 1024);
const MAX_CONCURRENT_MATERIALIZATIONS = 4;
const IMMUTABLE_PLAY_CACHE_CONTROL = "public, max-age=86400, immutable";
const REVALIDATE_PLAY_CACHE_CONTROL = "public, max-age=0, must-revalidate";
const IMMUTABLE_BUNDLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const REVALIDATE_BUNDLE_CACHE_CONTROL = "public, max-age=0, must-revalidate";
const PINNED_PLAY_PATH_RE = /^v\/([a-f0-9]{64})(?:\/(.*))?$/;

export interface PrismGameCatalogOptions {
  publicOrigin?: string;
  internalOrigin?: string;
  cacheDir?: string;
  maxCacheBytes?: number;
  retirementGraceMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  ttlMs?: number;
  retryMs?: number;
  firstLoadWaitMs?: number;
  onRefreshError?: (error: unknown) => void;
  onPublicationChanged?: (snapshot: PrismGamePublicationSnapshot) => unknown;
}

/**
 * Dynamic Prism-backed game template catalog with on-demand archive materialization
 * into a pod-local cache directory. Follows the same non-blocking refresh contract
 * as `PrismMotionCatalog`.
 */
export class PrismGameCatalog {
  private readonly environment: PrismEnvironment;
  private readonly publicOrigin: string;
  private readonly internalOrigin?: string;
  private readonly cacheDir: string;
  private readonly maxCacheBytes: number;
  private readonly retirementGraceMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly retryMs: number;
  private readonly firstLoadWaitMs: number;
  private readonly onRefreshError?: (error: unknown) => void;
  private readonly onPublicationChanged?: (snapshot: PrismGamePublicationSnapshot) => unknown;

  private cached?: PrismGamePublicationSnapshot;
  private pending?: Promise<void>;
  private checkAfter = 0;
  private readonly inflightMaterializations = new Map<string, Promise<MaterializedGame>>();
  private readonly bundleMetaCache = new Map<string, PrismBundleMeta>();
  private readonly activeCacheKeys = new Map<string, number>();
  private readonly evictingCacheKeys = new Set<string>();
  private activeMaterializations = 0;
  private readonly materializationWaiters: Array<() => void> = [];
  private cleanupPromise: Promise<void> | null = null;

  constructor(environment: PrismEnvironment, options: PrismGameCatalogOptions = {}) {
    assert(environment === "dev" || environment === "prod", "Unknown Prism environment");
    const configuredPublic =
      options.publicOrigin ??
      (environment === "prod" ? DEFAULT_PRISM_PROD_PUBLIC_ORIGIN : undefined);
    assert(configuredPublic, "Set PRISM_PUBLIC_ORIGIN for the dev catalog");
    this.environment = environment;
    this.publicOrigin = normalizeOriginUrl(configuredPublic, "PRISM_PUBLIC_ORIGIN");
    this.internalOrigin = options.internalOrigin
      ? normalizeOriginUrl(options.internalOrigin, "PRISM_INTERNAL_ORIGIN")
      : undefined;
    this.cacheDir = path.resolve(options.cacheDir?.trim() || DEFAULT_PRISM_GAME_CACHE_DIR);
    this.maxCacheBytes = options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES;
    this.retirementGraceMs = options.retirementGraceMs ?? RETIREMENT_GRACE_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? 5 * 60_000;
    this.retryMs = options.retryMs ?? 30_000;
    this.firstLoadWaitMs = options.firstLoadWaitMs ?? 15_000;
    this.onRefreshError = options.onRefreshError;
    this.onPublicationChanged = options.onPublicationChanged;
  }

  getPublication(): PrismGamePublicationSnapshot | undefined {
    if (!this.pending && this.now() >= this.checkAfter) {
      this.pending = this.refresh();
    }
    return this.cached;
  }

  async getSnapshot({ requirePublication = true } = {}): Promise<PrismGamePublicationSnapshot> {
    const existing = this.getPublication();
    if (existing) return existing;

    if (this.pending) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.pending,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.firstLoadWaitMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
    }

    if (this.cached) return this.cached;
    if (requirePublication) {
      throw new CloudError(
        "SERVICE_UNAVAILABLE",
        "Game template catalog is not ready yet. Retry shortly.",
        {
          status: 503,
          applied: false,
        },
      );
    }
    return {
      environment: this.environment,
      publicationId: "00000000-0000-0000-0000-000000000000",
      version: "0.0.0",
      generation: 0,
      catalogVersion: `prism-game:${this.environment}:pending`,
      entries: [],
      byId: new Map(),
      topEarningCount: 0,
    };
  }

  private async refresh(): Promise<void> {
    try {
      const prev = this.cached;
      const next = await readGamePublication(
        this.environment,
        this.publicOrigin,
        this.internalOrigin,
        this.fetchImpl,
        prev,
      );
      this.cached = next;
      this.checkAfter = this.now() + this.ttlMs;
      if (next !== prev && next.entries.length > 0 && this.onPublicationChanged) {
        void Promise.resolve(this.onPublicationChanged(next)).catch((error) => {
          this.onRefreshError?.(error);
        });
      }
      void this.enforceCacheBudget(next).catch((error) => {
        this.onRefreshError?.(error);
      });
    } catch (error) {
      this.checkAfter = this.now() + this.retryMs;
      this.onRefreshError?.(error);
    } finally {
      this.pending = undefined;
    }
  }

  getCachedBundleMeta(id: string, artifactSha256: string): PrismBundleMeta | undefined {
    return this.bundleMetaCache.get(`${id}:${artifactSha256}`);
  }

  async resolveBundleMeta(id: string): Promise<PrismBundleMeta | null> {
    if (typeof id !== "string" || !GAME_TEMPLATE_ID_PATTERN.test(id) || !isListedGameTemplate(id)) {
      return null;
    }
    const snapshot = await this.getSnapshot({ requirePublication: true });
    const entry = snapshot.byId.get(id);
    if (!entry?.artifact) return null;
    const cacheKey = `${entry.id}:${entry.artifact.sha256}`;
    const cached = this.bundleMetaCache.get(cacheKey);
    if (cached) return cached;
    const materialized = await this.materializeGame(entry.id);
    return {
      bundleSha256: materialized.bundleSha256,
      bundleBytes: materialized.bundleBytes,
    };
  }

  private async withMaterializationSlot<T>(fn: () => Promise<T>): Promise<T> {
    while (this.activeMaterializations >= MAX_CONCURRENT_MATERIALIZATIONS) {
      await new Promise<void>((resolve) => {
        this.materializationWaiters.push(resolve);
      });
    }
    this.activeMaterializations += 1;
    try {
      return await fn();
    } finally {
      this.activeMaterializations -= 1;
      const next = this.materializationWaiters.shift();
      next?.();
    }
  }

  /**
   * Synchronously acquires active read pins for `keys` iff none of them are currently
   * selected for eviction. Because JS executes the check + increment without awaiting,
   * an entry can never both be evicted and acquired by a concurrent reader.
   */
  private tryAcquireCachePin(keys: readonly string[]): (() => void) | null {
    for (const key of keys) {
      if (this.evictingCacheKeys.has(key)) return null;
    }
    for (const key of keys) {
      this.activeCacheKeys.set(key, (this.activeCacheKeys.get(key) ?? 0) + 1);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const key of keys) {
        const next = (this.activeCacheKeys.get(key) ?? 1) - 1;
        if (next <= 0) this.activeCacheKeys.delete(key);
        else this.activeCacheKeys.set(key, next);
      }
    };
  }

  private async acquireCachePinAfterEviction(keys: readonly string[]): Promise<() => void> {
    while (true) {
      const release = this.tryAcquireCachePin(keys);
      if (release) return release;
      if (this.cleanupPromise) {
        await this.cleanupPromise;
      } else {
        await Promise.resolve();
      }
    }
  }

  private async findCachedMaterialization(
    id: string,
    pinnedArtifactSha: string,
  ): Promise<MaterializedGame | null> {
    const objectsDir = path.join(this.cacheDir, "objects");
    const unpackedRoot = path.join(this.cacheDir, "unpacked");
    const unpackedDirName = `${id}-${pinnedArtifactSha.slice(0, 16)}`;
    const unpackedDir = path.join(unpackedRoot, unpackedDirName);
    const readyPath = path.join(unpackedDir, ".ready");
    const bundleZipName = `${pinnedArtifactSha}.zip`;
    const bundleZipPath = path.join(objectsDir, bundleZipName);

    const release = this.tryAcquireCachePin([unpackedDirName, bundleZipName]);
    if (!release) return null;
    try {
      if (!(await pathExists(readyPath)) || !(await pathExists(bundleZipPath))) return null;
      // fail-open: a missing ready marker means the entry is not materialized.
      const marker = parseReadyMarker(await readFile(readyPath, "utf8").catch(() => ""));
      if (!marker || marker.artifactSha256 !== pinnedArtifactSha) return null;
      if (!(await pathExists(path.join(unpackedDir, "index.html")))) return null;

      const nowDate = new Date(this.now());
      // fail-open: the access-time touch only orders cache eviction.
      void utimes(unpackedDir, nowDate, nowDate).catch(() => undefined);
      // fail-open: the access-time touch only orders cache eviction.
      void utimes(bundleZipPath, nowDate, nowDate).catch(() => undefined);
      this.bundleMetaCache.set(`${id}:${pinnedArtifactSha}`, {
        bundleSha256: marker.bundleSha256,
        bundleBytes: marker.bundleBytes,
      });
      return {
        id,
        sha256: pinnedArtifactSha,
        bundleSha256: marker.bundleSha256,
        bundleBytes: marker.bundleBytes,
        unpackedDir,
        unpackedDirName,
        bundleZipPath,
        bundleZipName,
      };
    } finally {
      release();
    }
  }

  private async materializeEntry(
    entry: PrismGameEntry,
    artifact: PrismGameArtifact,
  ): Promise<MaterializedGame> {
    // Fast-path warm disk cache hit BEFORE acquiring a cold-download slot so 4 slow cold fetches
    // can never stall reads for already-cached games.
    const cached = await this.findCachedMaterialization(entry.id, artifact.sha256);
    if (cached) return cached;

    const key = `${entry.id}:${artifact.sha256}`;
    const existing = this.inflightMaterializations.get(key);
    if (existing) return existing;

    const promise = this.withMaterializationSlot(() =>
      this.ensureMaterialized(entry, artifact),
    ).finally(() => {
      this.inflightMaterializations.delete(key);
    });
    this.inflightMaterializations.set(key, promise);
    return promise;
  }

  async materializeGame(id: string): Promise<MaterializedGame> {
    if (typeof id !== "string" || !GAME_TEMPLATE_ID_PATTERN.test(id) || !isListedGameTemplate(id)) {
      throw new CloudError("NOT_FOUND", `Game template '${id}' not found`, {
        status: 404,
        applied: false,
      });
    }
    const snapshot = await this.getSnapshot({ requirePublication: true });
    const entry = snapshot.byId.get(id);
    if (!entry || !entry.artifact) {
      throw new CloudError(
        "NOT_FOUND",
        `Playable source for game template '${id}' is unavailable`,
        {
          status: 404,
          applied: false,
        },
      );
    }
    return this.materializeEntry(entry, entry.artifact);
  }

  private async ensureMaterialized(
    entry: PrismGameEntry,
    artifact: PrismGameArtifact,
  ): Promise<MaterializedGame> {
    const existing = await this.findCachedMaterialization(entry.id, artifact.sha256);
    if (existing) return existing;

    const objectsDir = path.join(this.cacheDir, "objects");
    const unpackedRoot = path.join(this.cacheDir, "unpacked");
    const bundleZipName = `${artifact.sha256}.zip`;
    const bundleZipPath = path.join(objectsDir, bundleZipName);
    const unpackedDirName = `${entry.id}-${artifact.sha256.slice(0, 16)}`;
    const unpackedDir = path.join(unpackedRoot, unpackedDirName);

    const releaseWritePin = await this.acquireCachePinAfterEviction([
      unpackedDirName,
      bundleZipName,
    ]);
    let materialized: MaterializedGame;
    try {
      const rechecked = await this.findCachedMaterialization(entry.id, artifact.sha256);
      if (rechecked) return rechecked;

      await mkdir(objectsDir, { recursive: true });
      await mkdir(unpackedRoot, { recursive: true });

      let rawBytes: Buffer;
      try {
        const response = await this.fetchImpl(artifact.url, {
          redirect: "error",
          signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS),
        });
        rawBytes = await boundedMediaBody(response, MAX_GAME_BUNDLE_BYTES);
      } catch (error) {
        throw new CloudError(
          "TEMPLATE_MEDIA_UNAVAILABLE",
          `Failed to fetch game template '${entry.id}' from Prism storage`,
          {
            status: 502,
            applied: false,
            details: { reason: error instanceof Error ? error.message : String(error) },
          },
        );
      }

      const actualDigest = mediaDigest(rawBytes);
      if (actualDigest !== artifact.sha256) {
        throw new CloudError(
          "TEMPLATE_MEDIA_UNAVAILABLE",
          `Integrity check failed for game template '${entry.id}'`,
          {
            status: 502,
            applied: false,
          },
        );
      }

      let fileMap: Map<string, Buffer>;
      let zipBytes: Buffer;

      if (isZipBuffer(rawBytes)) {
        const unzipped = readProjectZip(rawBytes);
        fileMap = new Map();
        for (const [relative, data] of unzipped) {
          if (!includedGameBundlePath(relative)) continue;
          fileMap.set(relative, data);
        }
        const rawIndex = fileMap.get("index.html");
        if (!rawIndex) {
          throw new CloudError(
            "TEMPLATE_MEDIA_UNAVAILABLE",
            `Game template archive '${entry.id}' is missing index.html`,
            {
              status: 502,
              applied: false,
            },
          );
        }
        const prepared = prepareStaticPlayHtml(rawIndex, entry.id);
        fileMap.set("index.html", prepared.html);
        if (!fileMap.has("game.json")) {
          fileMap.set("game.json", synthesizeGameJson(entry));
        }
        zipBytes = rawBytes;
      } else {
        const prepared = prepareStaticPlayHtml(rawBytes, entry.id);
        const gameJson = synthesizeGameJson(entry);
        fileMap = new Map<string, Buffer>([
          ["index.html", prepared.html],
          ["game.json", gameJson],
        ]);
        zipBytes = deflateZip([
          { name: "index.html", data: rawBytes },
          { name: "game.json", data: gameJson },
        ]);
      }

      const bundleSha256 = isZipBuffer(rawBytes) ? artifact.sha256 : mediaDigest(zipBytes);
      const bundleBytes = zipBytes.byteLength;

      const tmpZip = `${bundleZipPath}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
      try {
        await writeFile(tmpZip, zipBytes);
        await rename(tmpZip, bundleZipPath);
      } finally {
        await rm(tmpZip, { force: true }).catch(() => undefined);
      }

      const tmpDir = path.join(
        unpackedRoot,
        `.stage-${entry.id}-${process.pid}-${Math.random().toString(16).slice(2)}`,
      );
      try {
        await mkdir(tmpDir, { recursive: true });
        for (const [relative, data] of fileMap) {
          if (!isSafeRelativePath(relative, PRISM_PLAY_PATH_MAX_LENGTH)) continue;
          const dest = path.join(tmpDir, relative);
          await mkdir(path.dirname(dest), { recursive: true });
          await writeFile(dest, data);
        }
        const readyPayload: ReadyMarker = {
          artifactSha256: artifact.sha256,
          bundleSha256,
          bundleBytes,
        };
        await writeFile(path.join(tmpDir, ".ready"), `${JSON.stringify(readyPayload)}\n`, "utf8");
        await rm(unpackedDir, { recursive: true, force: true });
        await rename(tmpDir, unpackedDir);
        const nowDate = new Date(this.now());
        // fail-open: the access-time touch only orders cache eviction.
        await utimes(unpackedDir, nowDate, nowDate).catch(() => undefined);
        // fail-open: the access-time touch only orders cache eviction.
        await utimes(bundleZipPath, nowDate, nowDate).catch(() => undefined);
      } finally {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
      }

      this.bundleMetaCache.set(`${entry.id}:${artifact.sha256}`, { bundleSha256, bundleBytes });

      materialized = {
        id: entry.id,
        sha256: artifact.sha256,
        bundleSha256,
        bundleBytes,
        unpackedDir,
        unpackedDirName,
        bundleZipPath,
        bundleZipName,
      };
    } finally {
      releaseWritePin();
    }

    await this.enforceCacheBudget(this.cached, new Set([unpackedDirName, bundleZipName])).catch(
      (error) => {
        this.onRefreshError?.(error);
      },
    );

    return materialized;
  }

  async readPlayFile(id: string, rawRelativePath: string): Promise<PrismPlayFileResult> {
    const trimmed = rawRelativePath.replace(/^\/+/, "").replace(/\/+$/, "");
    const pinnedMatch = PINNED_PLAY_PATH_RE.exec(trimmed);
    const pinnedSha = pinnedMatch?.[1];
    const cleanPath =
      (pinnedMatch ? (pinnedMatch[2] ?? "") : trimmed).replace(/^\/+/, "") || "index.html";

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let materialized: MaterializedGame;
      if (pinnedSha) {
        if (
          typeof id !== "string" ||
          !GAME_TEMPLATE_ID_PATTERN.test(id) ||
          !isListedGameTemplate(id)
        ) {
          throw new CloudError("NOT_FOUND", `Game template '${id}' not found`, {
            status: 404,
            applied: false,
          });
        }
        const snapshot = await this.getSnapshot({ requirePublication: true });
        const entry = snapshot.byId.get(id);
        if (entry?.artifact?.sha256 === pinnedSha) {
          // Materialize the exact checked entry/artifact directly so an interleaved publication
          // refresh can never serve a new artifact under an older immutable pinned URL.
          materialized = await this.materializeEntry(entry, entry.artifact);
        } else {
          const cached = await this.findCachedMaterialization(id, pinnedSha);
          if (!cached) {
            throw new CloudError(
              "NOT_FOUND",
              `Pinned game asset '${id}@${pinnedSha.slice(0, 12)}' not found`,
              {
                status: 404,
                applied: false,
              },
            );
          }
          materialized = cached;
        }
        if (materialized.sha256 !== pinnedSha) {
          throw new CloudError(
            "NOT_FOUND",
            `Pinned game asset '${id}@${pinnedSha.slice(0, 12)}' not found`,
            {
              status: 404,
              applied: false,
            },
          );
        }
      } else {
        materialized = await this.materializeGame(id);
      }

      const releasePin = this.tryAcquireCachePin([
        materialized.unpackedDirName,
        materialized.bundleZipName,
      ]);
      if (!releasePin) {
        if (this.cleanupPromise) await this.cleanupPromise;
        continue;
      }
      try {
        if (!(await pathExists(path.join(materialized.unpackedDir, ".ready")))) {
          if (attempt === 0) continue;
          throw new CloudError("NOT_FOUND", `Game play asset '${id}/${cleanPath}' not found`, {
            status: 404,
            applied: false,
          });
        }
        const resolved = await resolveContainedFile(
          materialized.unpackedDir,
          cleanPath,
          PRISM_PLAY_PATH_MAX_LENGTH,
        );
        if (!resolved) {
          throw new CloudError("NOT_FOUND", `Game play asset '${id}/${cleanPath}' not found`, {
            status: 404,
            applied: false,
          });
        }
        const bytes = await readFile(resolved);
        const nowDate = new Date(this.now());
        // fail-open: the access-time touch only orders cache eviction.
        void utimes(materialized.unpackedDir, nowDate, nowDate).catch(() => undefined);
        const etag = `"sha256:${createHash("sha256").update(bytes).digest("hex")}"`;
        return {
          bytes,
          mimeType: contentTypeForStaticGamePath(cleanPath),
          etag,
          sizeBytes: bytes.byteLength,
          cacheControl: pinnedSha ? IMMUTABLE_PLAY_CACHE_CONTROL : REVALIDATE_PLAY_CACHE_CONTROL,
        };
      } finally {
        releasePin();
      }
    }

    throw new CloudError("NOT_FOUND", `Game play asset '${id}/${cleanPath}' not found`, {
      status: 404,
      applied: false,
    });
  }

  async readBundleZip(id: string, expectedBundleSha?: string): Promise<PrismBundleZipResult> {
    if (expectedBundleSha !== undefined && !isSha256Hex(expectedBundleSha)) {
      throw new CloudError("NOT_FOUND", `Invalid game bundle version for '${id}'`, {
        status: 404,
        applied: false,
      });
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const materialized = await this.materializeGame(id);
      const releasePin = this.tryAcquireCachePin([
        materialized.unpackedDirName,
        materialized.bundleZipName,
      ]);
      if (!releasePin) {
        if (this.cleanupPromise) await this.cleanupPromise;
        continue;
      }
      try {
        if (expectedBundleSha && materialized.bundleSha256 !== expectedBundleSha) {
          const unpackedRoot = path.join(this.cacheDir, "unpacked");
          // fail-open: a missing cache directory has no entries.
          const entries = await readdir(unpackedRoot, { withFileTypes: true }).catch(() => []);
          const prefix = `${id}-`;
          for (const item of entries) {
            if (!item.isDirectory() || !item.name.startsWith(prefix)) continue;
            const releaseFallbackDir = this.tryAcquireCachePin([item.name]);
            if (!releaseFallbackDir) continue;
            try {
              const marker = parseReadyMarker(
                // fail-open: a missing ready marker means the entry is not materialized.
                await readFile(path.join(unpackedRoot, item.name, ".ready"), "utf8").catch(
                  () => "",
                ),
              );
              if (marker?.bundleSha256 !== expectedBundleSha) continue;
              const zipName = `${marker.artifactSha256}.zip`;
              const releaseFallbackZip = this.tryAcquireCachePin([zipName]);
              if (!releaseFallbackZip) continue;
              try {
                const candidateZip = path.join(this.cacheDir, "objects", zipName);
                if (!(await pathExists(candidateZip))) continue;
                const bytes = await readFile(candidateZip);
                const actualSha = mediaDigest(bytes);
                if (actualSha !== expectedBundleSha) continue;
                return {
                  bytes,
                  mimeType: "application/zip",
                  etag: `"sha256:${actualSha}"`,
                  sizeBytes: bytes.byteLength,
                  sha256: actualSha,
                  cacheControl: IMMUTABLE_BUNDLE_CACHE_CONTROL,
                };
              } finally {
                releaseFallbackZip();
              }
            } finally {
              releaseFallbackDir();
            }
          }
          throw new CloudError(
            "NOT_FOUND",
            `Pinned game bundle '${id}@${expectedBundleSha.slice(0, 12)}' not found`,
            {
              status: 404,
              applied: false,
            },
          );
        }
        if (!(await pathExists(materialized.bundleZipPath))) {
          if (attempt === 0) continue;
          throw new CloudError("NOT_FOUND", `Game bundle for '${id}' not found`, {
            status: 404,
            applied: false,
          });
        }
        const bytes = await readFile(materialized.bundleZipPath);
        const nowDate = new Date(this.now());
        // fail-open: the access-time touch only orders cache eviction.
        void utimes(materialized.bundleZipPath, nowDate, nowDate).catch(() => undefined);
        const sha256 = mediaDigest(bytes);
        if (expectedBundleSha && sha256 !== expectedBundleSha) {
          throw new CloudError(
            "NOT_FOUND",
            `Pinned game bundle '${id}@${expectedBundleSha.slice(0, 12)}' not found`,
            {
              status: 404,
              applied: false,
            },
          );
        }
        return {
          bytes,
          mimeType: "application/zip",
          etag: `"sha256:${sha256}"`,
          sizeBytes: bytes.byteLength,
          sha256,
          cacheControl: expectedBundleSha
            ? IMMUTABLE_BUNDLE_CACHE_CONTROL
            : REVALIDATE_BUNDLE_CACHE_CONTROL,
        };
      } finally {
        releasePin();
      }
    }

    throw new CloudError("NOT_FOUND", `Game bundle for '${id}' not found`, {
      status: 404,
      applied: false,
    });
  }

  /**
   * Bounds pod-local disk usage independently of Prism publication changes:
   * 1. Sweeps superseded entries older than `retirementGraceMs` whenever inactive.
   * 2. Enforces `maxCacheBytes` across ALL cached games (including current publication) via LRU eviction,
   *    re-checking live read pins synchronously before marking any entry as evicting.
   */
  async enforceCacheBudget(
    current?: PrismGamePublicationSnapshot,
    protectedKeys: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    if (this.cleanupPromise) {
      await this.cleanupPromise;
    }
    const run = this.runCacheCleanup(current, protectedKeys).finally(() => {
      if (this.cleanupPromise === run) this.cleanupPromise = null;
    });
    this.cleanupPromise = run;
    await run;
  }

  private async tryEvictCacheEntry(
    key: string,
    targetPath: string,
    kind: "dir" | "file",
    protectedKeys: ReadonlySet<string>,
  ): Promise<boolean> {
    if (
      protectedKeys.has(key) ||
      (this.activeCacheKeys.get(key) ?? 0) > 0 ||
      this.evictingCacheKeys.has(key)
    ) {
      return false;
    }
    this.evictingCacheKeys.add(key);
    try {
      await rm(targetPath, { recursive: kind === "dir", force: true }).catch(() => undefined);
      return true;
    } finally {
      this.evictingCacheKeys.delete(key);
    }
  }

  private async runCacheCleanup(
    current?: PrismGamePublicationSnapshot,
    protectedKeys: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    await sweepPrismGameCache({
      cacheDir: this.cacheDir,
      cutoff: this.now() - this.retirementGraceMs,
      maxCacheBytes: this.maxCacheBytes,
      current,
      tryEvict: (key, targetPath, kind) =>
        this.tryEvictCacheEntry(key, targetPath, kind, protectedKeys),
    });
  }
}

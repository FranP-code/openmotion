import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import {
  gameGenres,
  gameSettings,
  gameStyles,
  type GameCard,
  type GameCatalog,
  type GameGenre,
  type GameKitSummary,
  type GameSetting,
  type GameStatus,
  type GameStyle,
} from "../../shared/game-contract.ts";
import type { PrismGameCatalog } from "./prism-game-catalog.ts";
import type { PrismGameEntry } from "./prism-game-publication.ts";
import { type GameKitId } from "./game-catalog-service.ts";

export const KIT_METADATA: Readonly<
  Record<GameKitId, { title: string; description: string; license: string }>
> = {
  "arcade-2d": {
    title: "Arcade 2D Starter Kit",
    description:
      "Lightweight single-player 2D HTML5 Canvas starter with deterministic logic.js, responsive HUD, and touch/keyboard input.",
    license: "Apache-2.0",
  },
  "coop-3d": {
    title: "3D Starter Kit",
    description:
      "Three.js 3D starter scaffold with deterministic logic.js layout, design blueprint files, and responsive mobile/desktop controls.",
    license: "Apache-2.0",
  },
  characters: {
    title: "Free 3D Characters Kit (KayKit)",
    description:
      "Ready-to-use rigged low-poly 3D GLB character models (Knight.glb, Mage.glb) with CC0 license.",
    license: "CC0-1.0 (KayKit)",
  },
  vendor: {
    title: "Offline 3D Vendor & GameFeel Kit",
    description:
      "Offline Three.js ESM runtime plus GLTFLoader, SkeletonUtils, BufferGeometryUtils, HumanoidRigController, VisualKit, VfxKit, CollisionProbe, and GameFeel.",
    license: "MIT (Three.js) / Apache-2.0 (GameFactory-3A)",
  },
};

export const ASSET_MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".wasm": "application/wasm",
};

export const TEXT_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".json",
  ".md",
  ".txt",
  ".csv",
  ".svg",
]);

export interface GameDownloadBundle {
  sha256: string;
  bytes: number;
}

export interface RawGameJson {
  id?: string;
  title?: string;
  description?: string;
  genre?: string;
  style?: string | null;
  setting?: string | null;
  multiplayer?: boolean;
  maxPlayers?: number;
  orientation?: "portrait" | "landscape";
  playableAd?: boolean;
  status?: GameStatus;
  cover?: string | null;
  plays?: number;
  likes?: number;
  dislikes?: number;
  controls?: string;
  tags?: string[];
  genreId?: string;
  tagIds?: string[];
  i18n?: Record<string, { title?: string; description?: string; controls?: string }>;
  createdAt?: string;
  updatedAt?: string;
}

export interface GameTemplateRecord {
  card: GameCard;
  coverFile: string | null;
  hasInRepoIndex: boolean;
  /** The publication entry the card was built from, so later enrichment stays on its artifact. */
  prismEntry?: PrismGameEntry;
}

export interface GameCatalogFilterOptions {
  q?: string;
  query?: string;
  genre?: string;
  style?: string;
  setting?: string;
  orientation?: string;
  tag?: string;
  topEarning?: boolean;
  offset?: number;
  limit?: number;
}

export interface GameCatalogListResponse extends GameCatalog {
  schemaVersion: 1;
  playOrigin: string | null;
  bundleBaseUrl: string;
  total: number;
  topEarningCount: number;
  excludedCount: number;
  offset: number;
  limit: number;
  games: GameCard[];
  kits: GameKitSummary[];
}

export interface GameKitDetail extends GameKitSummary {
  fileEntries: Array<{
    path: string;
    bytes: number;
    mimeType: string;
    url: string;
  }>;
}

export interface ReadGameAssetResult {
  bytes: Buffer;
  mimeType: string;
  etag: string;
  sizeBytes: number;
}

export interface GameCatalogServiceOptions {
  serviceBase?: string;
  runtimeRoot: string;
  publicOrigin?: string;
  gamePlayPublicOrigin?: string | null;
  previewPublicOrigin?: string | null;
  prismCatalog?: PrismGameCatalog;
}

export function normalizeOrigin(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    // fail-open: an unparsable origin is treated as not configured.
    return null;
  }
}

export const GAME_ASSET_PATH_MAX_LENGTH = 240;

export async function listDirectoryFiles(
  rootDir: string,
  prefix = "",
): Promise<Array<{ path: string; bytes: number }>> {
  const dir = prefix ? path.join(rootDir, prefix) : rootDir;
  // fail-open: a missing directory has no files.
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: Array<{ path: string; bytes: number }> = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(rootDir, rel);
    // fail-open: a path that cannot be resolved is treated as absent.
    const stat = await lstat(full).catch(() => null);
    if (!stat || stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      files.push(...(await listDirectoryFiles(rootDir, rel)));
    } else if (stat.isFile()) {
      files.push({ path: rel, bytes: stat.size });
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export function normalizeGenre(raw: unknown): GameGenre {
  return typeof raw === "string" && (gameGenres as readonly string[]).includes(raw)
    ? (raw as GameGenre)
    : "casual";
}

export function normalizeStyle(raw: unknown): GameStyle | null {
  return typeof raw === "string" && (gameStyles as readonly string[]).includes(raw)
    ? (raw as GameStyle)
    : null;
}

export function normalizeSetting(raw: unknown): GameSetting | null {
  return typeof raw === "string" && (gameSettings as readonly string[]).includes(raw)
    ? (raw as GameSetting)
    : null;
}

export interface BundleEnrichLimits {
  maxItems: number;
  concurrency: number;
  timeoutMs: number;
}
export interface LoadedCatalogSnapshot {
  records: GameTemplateRecord[];
  byId: Map<string, GameTemplateRecord>;
  topEarningCount: number;
  publicationId: string;
  kits: GameKitDetail[];
  kitsById: Map<GameKitId, GameKitDetail>;
}

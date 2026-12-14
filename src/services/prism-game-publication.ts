import assert from "node:assert/strict";
import { z } from "zod";
import {
  compareGameCatalogOrder,
  GAME_TEMPLATE_ID_PATTERN,
  gameCatalogGenres,
  gameGenres,
  gameStyles,
  isListedGameTemplate,
  isTopEarningGameTags,
  TOP_EARNING_GAME_TAG,
  type GameCatalogGenre,
  type GameGenre,
  type GameStyle,
} from "../../shared/game-contract.ts";
import { isSha256Hex, isUuid } from "../../shared/project-validation.ts";
import { boundedMediaBody, publicCmsOrigin } from "../../shared/repository-media.ts";
import type { PrismEnvironment } from "./prism-motion-catalog.ts";

export const PRISM_GAME_RESOURCE_ID = "b298833a-6acd-4353-8244-1b9353648f67";
export const DEFAULT_PRISM_PROD_PUBLIC_ORIGIN = publicCmsOrigin;

const MAX_PUBLICATION_BYTES = 64 * 1024 * 1024;
const GAME_TAG_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const localeName = z
  .string()
  .max(63)
  .regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/);
const catalogGenreSet = new Set<string>(gameCatalogGenres);
const legacyGenreSet = new Set<string>(gameGenres);
const styleSet = new Set<string>(gameStyles);

const manifestIdentitySchema = z.object({
  resourceId: z.literal(PRISM_GAME_RESOURCE_ID),
  channel: z.literal("default"),
  environment: z.enum(["dev", "prod"]),
  publicationId: z.string().refine(isUuid),
  versionId: z.string().regex(/^ver_[0-9a-f]{32}$/),
  version: z.string().min(1),
  generation: z.number().int().positive(),
  defaultLocale: localeName,
});

const manifestSchema = manifestIdentitySchema.extend({
  manifestVersion: z.literal("v4"),
  mainUrl: z.string(),
  contentPublicationId: z.string().refine(isUuid),
  contents: z
    .array(
      z.object({
        locale: localeName,
        contentUrl: z.string(),
        byteLength: z.number().int().positive().max(MAX_PUBLICATION_BYTES),
        sha256: z.string().refine(isSha256Hex),
      }),
    )
    .min(1)
    .max(64),
});

interface RawPrismGameRow {
  id?: unknown;
  name?: unknown;
  summary?: unknown;
  controls?: unknown;
  isVisible?: unknown;
  source?: unknown;
  url?: unknown;
  coverImageUrl?: unknown;
  creationPrompt?: unknown;
  genre?: unknown;
  genreId?: unknown;
  style?: unknown;
  orientation?: unknown;
  playerCount?: unknown;
  tagIds?: unknown;
  tags?: unknown;
  badges?: unknown;
  plays?: unknown;
  likes?: unknown;
  dislikes?: unknown;
  playableAd?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PrismGameArtifact {
  readonly url: string;
  readonly sha256: string;
  readonly sourceKind: "internal" | "public";
}

export interface PrismGameEntry {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly controls: string;
  readonly genre: GameGenre;
  readonly genreId?: GameCatalogGenre;
  readonly style: GameStyle | null;
  readonly orientation?: "portrait" | "landscape";
  readonly multiplayer: boolean;
  readonly maxPlayers: number;
  readonly playableAd?: boolean;
  readonly cover: string | null;
  readonly tags?: string[];
  readonly tagIds?: string[];
  readonly topEarning: boolean;
  readonly plays: number;
  readonly likes: number;
  readonly dislikes: number;
  readonly i18n?: Record<string, { title?: string; description?: string; controls?: string }>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly artifact: PrismGameArtifact | null;
}

export interface PrismGamePublicationSnapshot {
  readonly environment: PrismEnvironment;
  readonly publicationId: string;
  readonly version: string;
  readonly generation: number;
  readonly catalogVersion: string;
  readonly entries: readonly PrismGameEntry[];
  readonly byId: ReadonlyMap<string, PrismGameEntry>;
  readonly topEarningCount: number;
}

export function normalizeOriginUrl(raw: string, label: string): string {
  const url = new URL(raw.trim());
  assert(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash,
    `${label} must be an HTTPS origin without path, credentials, query, or hash`,
  );
  return url.origin;
}

export function normalizePrismLocaleKey(locale: string): string {
  const trimmed = locale.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "pt-br") return "pt-BR";
  if (lower === "zh-cn") return "zh-CN";
  if (lower === "zh-tw") return "zh-TW";
  if (lower === "zh-hk") return "zh-HK";
  return trimmed;
}

function parseContentAddressedFileUrl(
  raw: unknown,
  allowedOrigins: ReadonlySet<string>,
): { url: string; sha256: string } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // fail-open: an unparsable URL is rejected as not allowed.
    return null;
  }
  if (
    !allowedOrigins.has(parsed.origin) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    return null;
  }
  const match = /^\/files\/([a-f0-9]{64})$/.exec(parsed.pathname);
  if (!match) return null;
  const canonical = `${parsed.origin}/files/${match[1]}`;
  return trimmed === canonical ? { url: canonical, sha256: match[1] } : null;
}

function extractPublicPromptFilePins(
  text: unknown,
  allowedOrigins: ReadonlySet<string>,
): Array<{ url: string; sha256: string }> {
  if (typeof text !== "string" || !text) return [];
  const pins: Array<{ url: string; sha256: string }> = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(/https:\/\/[^\s"'<>)]+\/files\/([a-f0-9]{64})\b/g)) {
    const parsed = parseContentAddressedFileUrl(match[0], allowedOrigins);
    if (parsed && !seen.has(parsed.sha256)) {
      seen.add(parsed.sha256);
      pins.push(parsed);
    }
  }
  return pins;
}

const GENRE_MAP: Readonly<Record<string, { genre: GameGenre; genreId?: GameCatalogGenre }>> = {
  shooter: { genre: "shooter", genreId: "shooter" },
  射击: { genre: "shooter", genreId: "shooter" },
  platformer: { genre: "platformer", genreId: "platformer" },
  平台跳跃: { genre: "platformer", genreId: "platformer" },
  story: { genre: "story", genreId: "story" },
  "visual novel": { genre: "story", genreId: "story" },
  "interactive story": { genre: "story", genreId: "story" },
  互动故事: { genre: "story", genreId: "story" },
  casual: { genre: "casual", genreId: "casual" },
  "casual & puzzle": { genre: "casual", genreId: "casual" },
  休闲与益智: { genre: "casual", genreId: "casual" },
  puzzle: { genre: "casual", genreId: "puzzle" },
  racing: { genre: "racing", genreId: "racing" },
  竞速: { genre: "racing", genreId: "racing" },
  horror: { genre: "horror", genreId: "horror" },
  恐怖: { genre: "horror", genreId: "horror" },
  strategy: { genre: "strategy", genreId: "strategy" },
  策略: { genre: "strategy", genreId: "strategy" },
  simulation: { genre: "casual", genreId: "simulation" },
  模拟经营: { genre: "casual", genreId: "simulation" },
  arcade: { genre: "casual", genreId: "arcade" },
  街机: { genre: "casual", genreId: "arcade" },
  rpg: { genre: "strategy", genreId: "rpg" },
  roguelike: { genre: "strategy", genreId: "roguelike" },
  "roguelike games": { genre: "strategy", genreId: "roguelike" },
};

const STYLE_MAP: Readonly<Record<string, GameStyle>> = {
  pixel: "pixel",
  "pixel art": "pixel",
  像素: "pixel",
  minimal: "minimal",
  minimalist: "minimal",
  极简: "minimal",
  ascii: "ascii",
  "ascii art": "ascii",
  字符画: "ascii",
  voxel: "voxel",
  体素: "voxel",
  anime: "anime",
  动漫: "anime",
  "3d": "3d",
};

function resolveGenre(
  rawGenreId: unknown,
  rawGenre: unknown,
): { genre: GameGenre; genreId?: GameCatalogGenre } {
  const normalizedGenreId = typeof rawGenreId === "string" ? rawGenreId.trim().toLowerCase() : "";
  if (normalizedGenreId && catalogGenreSet.has(normalizedGenreId)) {
    const mapped = GENRE_MAP[normalizedGenreId];
    return {
      genre:
        mapped?.genre ??
        (legacyGenreSet.has(normalizedGenreId) ? (normalizedGenreId as GameGenre) : "casual"),
      genreId: normalizedGenreId as GameCatalogGenre,
    };
  }
  const normalizedLabel = typeof rawGenre === "string" ? rawGenre.trim().toLowerCase() : "";
  if (normalizedLabel && Object.hasOwn(GENRE_MAP, normalizedLabel)) {
    return GENRE_MAP[normalizedLabel];
  }
  return { genre: "casual" };
}

function resolveStyle(rawStyle: unknown): GameStyle | null {
  if (typeof rawStyle !== "string") return null;
  const normalized = rawStyle.trim().toLowerCase();
  if (!normalized) return null;
  if (styleSet.has(normalized)) return normalized as GameStyle;
  return Object.hasOwn(STYLE_MAP, normalized) ? STYLE_MAP[normalized] : null;
}

export function parsePrismGamePublication(
  value: unknown,
  environment: PrismEnvironment,
  options: { publicOrigin?: string; internalOrigin?: string } = {},
): PrismGamePublicationSnapshot {
  const pubSchema = manifestIdentitySchema.extend({
    mainVersion: z.literal("v2").optional(),
    content: z.record(
      localeName,
      z.object({
        pageId: z.literal("templates.game").optional(),
        games: z.array(z.record(z.string(), z.unknown())),
      }),
    ),
  });

  const data = pubSchema.parse(value);
  assert.equal(data.environment, environment, "Unexpected Prism game publication environment");

  const allowedPublicOrigins = new Set<string>([DEFAULT_PRISM_PROD_PUBLIC_ORIGIN]);
  if (options.publicOrigin)
    allowedPublicOrigins.add(normalizeOriginUrl(options.publicOrigin, "PRISM_PUBLIC_ORIGIN"));

  const allowedInternalOrigins = new Set<string>();
  if (options.internalOrigin)
    allowedInternalOrigins.add(normalizeOriginUrl(options.internalOrigin, "PRISM_INTERNAL_ORIGIN"));

  const localeKeys = Object.keys(data.content);
  assert(localeKeys.length > 0, "Prism game publication contains no locales");
  const primaryLocale = localeKeys.includes("en")
    ? "en"
    : localeKeys.includes(data.defaultLocale)
      ? data.defaultLocale
      : localeKeys[0];

  const translationsById = new Map<string, Map<string, RawPrismGameRow>>();
  const orderedIds: string[] = [];
  const seenOrdered = new Set<string>();

  for (const rawLocale of [primaryLocale, ...localeKeys.filter((loc) => loc !== primaryLocale)]) {
    const page = data.content[rawLocale];
    const normalizedLocale = normalizePrismLocaleKey(rawLocale);
    for (const rawItem of page.games) {
      const row = rawItem as RawPrismGameRow;
      if (typeof row.id !== "string" || !GAME_TEMPLATE_ID_PATTERN.test(row.id)) continue;
      if (!isListedGameTemplate(row.id)) continue;
      let perLocale = translationsById.get(row.id);
      if (!perLocale) {
        perLocale = new Map();
        translationsById.set(row.id, perLocale);
      }
      if (!perLocale.has(normalizedLocale)) {
        perLocale.set(normalizedLocale, row);
      }
      if (!seenOrdered.has(row.id)) {
        seenOrdered.add(row.id);
        orderedIds.push(row.id);
      }
    }
  }

  const entries: PrismGameEntry[] = [];
  const byId = new Map<string, PrismGameEntry>();
  let topEarningCount = 0;
  const normalizedPrimaryLocale = normalizePrismLocaleKey(primaryLocale);

  for (const id of orderedIds) {
    const perLocale = translationsById.get(id);
    if (!perLocale) continue;
    const primary = perLocale.get(normalizedPrimaryLocale) ?? perLocale.values().next().value;
    if (!primary) continue;

    // Respect visibility from primary locale (or hide if every locale marks it hidden).
    if (primary.isVisible === false) continue;

    const i18n: Record<string, { title?: string; description?: string; controls?: string }> = {};
    let internalArtifact: PrismGameArtifact | null = null;
    let promptPublicArtifact: PrismGameArtifact | null = null;
    let directPublicArtifact: PrismGameArtifact | null = null;
    let cover: string | null = null;
    let genreCandidate: { genreId?: unknown; genre?: unknown } = {
      genreId: primary.genreId,
      genre: primary.genre,
    };
    let styleCandidate: unknown = primary.style;
    let orientationCandidate: "portrait" | "landscape" | undefined =
      primary.orientation === "portrait" || primary.orientation === "landscape"
        ? primary.orientation
        : undefined;
    const tagIdSet = new Set<string>();
    const tagSet = new Set<string>();
    let topEarning = false;

    for (const [locale, row] of perLocale) {
      if (row.isVisible !== false) {
        const title = typeof row.name === "string" && row.name.trim() ? row.name.trim() : undefined;
        const description =
          typeof row.summary === "string" && row.summary.trim() ? row.summary.trim() : undefined;
        const controls =
          typeof row.controls === "string" && row.controls.trim() ? row.controls.trim() : undefined;
        if (title || description || controls) {
          i18n[locale] = {
            ...(title ? { title } : {}),
            ...(description ? { description } : {}),
            ...(controls ? { controls } : {}),
          };
        }
      }

      if (!cover) {
        const coverPin = parseContentAddressedFileUrl(row.coverImageUrl, allowedPublicOrigins);
        if (coverPin) cover = coverPin.url;
      }

      if (!genreCandidate.genreId && row.genreId)
        genreCandidate = { ...genreCandidate, genreId: row.genreId };
      if (!genreCandidate.genre && row.genre)
        genreCandidate = { ...genreCandidate, genre: row.genre };
      if (!styleCandidate && row.style) styleCandidate = row.style;
      if (
        !orientationCandidate &&
        (row.orientation === "portrait" || row.orientation === "landscape")
      ) {
        orientationCandidate = row.orientation;
      }

      if (Array.isArray(row.tagIds)) {
        for (const tagId of row.tagIds) {
          if (typeof tagId === "string" && tagId.length <= 64 && GAME_TAG_ID_RE.test(tagId)) {
            tagIdSet.add(tagId);
          }
        }
      }

      if (Array.isArray(row.tags)) {
        for (const tag of row.tags) {
          if (typeof tag === "string" && tag.trim()) {
            tagSet.add(tag.trim());
          }
        }
      }

      if (Array.isArray(row.badges)) {
        for (const badge of row.badges) {
          if (typeof badge === "string" && badge.trim().toLowerCase() === "top-earning") {
            topEarning = true;
          }
        }
      }

      if (!internalArtifact && allowedInternalOrigins.size > 0) {
        const pin = parseContentAddressedFileUrl(row.source, allowedInternalOrigins);
        if (pin) internalArtifact = { url: pin.url, sha256: pin.sha256, sourceKind: "internal" };
      }

      if (!promptPublicArtifact) {
        const promptPins = extractPublicPromptFilePins(row.creationPrompt, allowedPublicOrigins);
        if (promptPins.length > 0) {
          promptPublicArtifact = {
            url: promptPins[0].url,
            sha256: promptPins[0].sha256,
            sourceKind: "public",
          };
        }
      }

      if (!directPublicArtifact) {
        const urlPin = parseContentAddressedFileUrl(row.url, allowedPublicOrigins);
        if (urlPin)
          directPublicArtifact = { url: urlPin.url, sha256: urlPin.sha256, sourceKind: "public" };
      }
    }

    const tags = [...tagSet];
    if (topEarning || isTopEarningGameTags(tags)) {
      topEarning = true;
      if (!isTopEarningGameTags(tags)) tags.push(TOP_EARNING_GAME_TAG);
    }
    if (topEarning) topEarningCount += 1;

    const { genre, genreId } = resolveGenre(genreCandidate.genreId, genreCandidate.genre);
    const style = resolveStyle(styleCandidate);
    const maxPlayers =
      typeof primary.playerCount === "number" &&
      Number.isSafeInteger(primary.playerCount) &&
      primary.playerCount >= 1
        ? primary.playerCount
        : 1;

    const title =
      typeof primary.name === "string" && primary.name.trim() ? primary.name.trim() : id;
    const description = typeof primary.summary === "string" ? primary.summary : "";
    const controls = typeof primary.controls === "string" ? primary.controls : "";
    const artifact = internalArtifact ?? promptPublicArtifact ?? directPublicArtifact;

    const entry: PrismGameEntry = {
      id,
      title,
      description,
      controls,
      genre,
      ...(genreId ? { genreId } : {}),
      style,
      ...(orientationCandidate ? { orientation: orientationCandidate } : {}),
      multiplayer: maxPlayers > 1,
      maxPlayers,
      ...(primary.playableAd === true ? { playableAd: true } : {}),
      cover,
      ...(tags.length > 0 ? { tags } : {}),
      ...(tagIdSet.size > 0 ? { tagIds: [...tagIdSet] } : {}),
      topEarning,
      plays:
        typeof primary.plays === "number" && Number.isFinite(primary.plays) ? primary.plays : 0,
      likes:
        typeof primary.likes === "number" && Number.isFinite(primary.likes) ? primary.likes : 0,
      dislikes:
        typeof primary.dislikes === "number" && Number.isFinite(primary.dislikes)
          ? primary.dislikes
          : 0,
      ...(Object.keys(i18n).length > 0 ? { i18n } : {}),
      createdAt:
        typeof primary.createdAt === "string" ? primary.createdAt : "2026-11-25T00:00:00.000Z",
      updatedAt:
        typeof primary.updatedAt === "string" ? primary.updatedAt : "2026-11-25T00:00:00.000Z",
      artifact,
    };

    entries.push(entry);
    byId.set(id, entry);
  }

  entries.sort((a, b) =>
    compareGameCatalogOrder({ id: a.id, plays: a.plays }, { id: b.id, plays: b.plays }),
  );

  return {
    environment,
    publicationId: data.publicationId,
    version: data.version,
    generation: data.generation,
    catalogVersion: `prism-game:${environment}:${data.publicationId}`,
    entries,
    byId,
    topEarningCount,
  };
}

export async function readGamePublication(
  environment: PrismEnvironment,
  publicOrigin: string,
  internalOrigin: string | undefined,
  fetchImpl: typeof fetch,
  cached?: PrismGamePublicationSnapshot,
): Promise<PrismGamePublicationSnapshot> {
  const channelPath = `/resources/${PRISM_GAME_RESOURCE_ID}/channels/default`;
  const controller = new AbortController();
  const requestOptions = {
    redirect: "error",
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]),
  } as const;

  try {
    const manifestResponse = await fetchImpl(
      publicOrigin + channelPath + "/manifest.json",
      requestOptions,
    );
    const manifestBytes = await boundedMediaBody(manifestResponse, 128 * 1024);
    const manifest = manifestSchema.parse(JSON.parse(manifestBytes.toString("utf8")));
    assert.equal(manifest.environment, environment, "Unexpected Prism game manifest environment");

    const versionPrefix = channelPath + "/versions/";
    const address = decodeURIComponent(manifest.mainUrl.split("/")[6] ?? "");
    assert(
      /^[A-Za-z0-9][A-Za-z0-9._+-]{0,511}$/.test(address),
      "Invalid Prism game version address",
    );
    const versionPath = versionPrefix + encodeURIComponent(address);
    assert.equal(manifest.mainUrl, versionPath + "/main.json", "Invalid Prism game version path");

    const seenLocales = new Set<string>();
    let totalBytes = 0;
    for (const entry of manifest.contents) {
      const lower = entry.locale.toLowerCase();
      assert(!seenLocales.has(lower), "Duplicate Prism game manifest locale");
      seenLocales.add(lower);
      assert.equal(
        entry.contentUrl,
        `${versionPath}/${entry.locale}.json`,
        "Invalid Prism game locale path",
      );
      totalBytes += entry.byteLength;
    }
    assert(
      manifest.contents.some((entry) => entry.locale === manifest.defaultLocale),
      "Default locale missing from Prism game manifest",
    );
    assert(totalBytes <= MAX_PUBLICATION_BYTES, "Prism game publication exceeds maximum bytes");

    if (
      cached &&
      cached.publicationId === manifest.publicationId &&
      cached.generation === manifest.generation
    ) {
      return cached;
    }

    // Fetch the canonical atomic publication JSON (`channels/default/main.json`), matching
    // `opengame/shared/prism-game-templates.ts`, while pinning identity against `manifest.json`.
    const mainResponse = await fetchImpl(publicOrigin + channelPath + "/main.json", requestOptions);
    const mainBytes = await boundedMediaBody(mainResponse, MAX_PUBLICATION_BYTES);
    const mainPayload = JSON.parse(mainBytes.toString("utf8")) as Record<string, unknown>;
    assert.equal(
      mainPayload.publicationId,
      manifest.publicationId,
      "Prism game main.json publicationId mismatch",
    );
    return parsePrismGamePublication(mainPayload, environment, { publicOrigin, internalOrigin });
  } finally {
    controller.abort();
  }
}

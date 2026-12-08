import {
  compareGameCatalogOrder,
  gameGenres,
  gameMediaPath,
  gameTemplatePath,
  isListedGameTemplate,
  type GameBrief,
  type GameCard,
  type GameCatalog,
  type GameCreated,
  type GameGenre,
  type GameHandoff,
  type GameSetting,
  type GameStyle,
} from "../../../shared/game-contract";
import { motionApi } from "../motion/useWorkspace";

export type GameCardWithMeta = GameCard & {
  tags?: string[];
  topEarning?: boolean;
  bundleUrl?: string | null;
  bundleSha256?: string | null;
  bundleBytes?: number | null;
};

export type GameCatalogResponse = Omit<GameCatalog, "games"> & {
  games: GameCardWithMeta[];
  playOrigin?: string | null;
  total?: number;
  topEarningCount?: number;
};

export const genreLabels: Record<GameGenre, string> = {
  shooter: "Shooter",
  platformer: "Platformer",
  story: "Visual novel",
  casual: "Casual",
  racing: "Racing",
  horror: "Horror",
  strategy: "Strategy",
};
export const styleLabels: Record<GameStyle, string> = {
  pixel: "Pixel art",
  minimal: "Minimalist",
  ascii: "ASCII art",
  voxel: "Voxel",
  anime: "Anime",
  "3d": "3D",
};
export const settingLabels: Record<GameSetting, string> = {
  medieval: "Medieval",
  cyberpunk: "Cyberpunk",
  retro: "Retro",
  modern: "Modern",
  space: "Outer space",
  fantasy: "Fantasy",
};
// Option artwork generated for OpenMotion (one consistent set for genres, styles and settings).
const optionArt = import.meta.glob(["./art/genre-*.webp", "!./art/genre-figure-*.webp"], {
  eager: true,
  query: "?url&no-inline",
  import: "default",
}) as Record<string, string>;
const art = (name: string) => optionArt[`./art/${name}.webp`] ?? null;
export const genreCovers = Object.fromEntries(
  gameGenres.map((genre) => [genre, art("genre-" + genre)]),
) as Record<GameGenre, string | null>;

// A relative cover is a file inside the game folder, served next to the game.
export const coverUrl = (game: GameCardWithMeta) =>
  game.cover && !game.cover.startsWith("/") && !/^(blob|data|https?):/.test(game.cover)
    ? `${gameTemplatePath(game.id)}/play/${game.cover}`
    : game.cover
      ? gameMediaPath(game.cover)
      : null;

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const gameApi = {
  catalog: async (): Promise<GameCatalogResponse> => {
    const catalog = await motionApi<GameCatalogResponse>("/games", { suppressAuthRecovery: true });
    return {
      ...catalog,
      games: (catalog.games ?? [])
        .filter((game) => game.source !== "template" || isListedGameTemplate(game.id))
        .sort(compareGameCatalogOrder),
    };
  },
  gallery: <T>(query: string, signal: AbortSignal) =>
    motionApi<T>(`/games?${query}`, { signal, suppressAuthRecovery: true }),
  lookup: async (id: string, signal?: AbortSignal): Promise<GameCardWithMeta | null> => {
    const detail = await motionApi<{ game?: GameCardWithMeta } & Partial<GameCardWithMeta>>(
      `/games/${encodeURIComponent(id)}`,
      { signal, suppressAuthRecovery: true },
    );
    const card = detail.game ?? (detail.id ? (detail as GameCardWithMeta) : null);
    return card && (card.source !== "template" || isListedGameTemplate(card.id)) ? card : null;
  },
  create: (brief: GameBrief) => motionApi<GameCreated>("/games", json(brief)),
  remix: (id: string) => motionApi<GameCreated>(`/games/${encodeURIComponent(id)}/remix`, json({})),
  play: (id: string) => motionApi<GameCard>(`/games/${encodeURIComponent(id)}/play`, json({})),
  react: (id: string, value: -1 | 0 | 1) =>
    motionApi<GameCard>(`/games/${encodeURIComponent(id)}/reaction`, json({ value })),
  favorite: (id: string, favorite: boolean) =>
    motionApi<GameCard>(`/games/${encodeURIComponent(id)}/favorite`, json({ favorite })),
  handoff: (id: string) => motionApi<GameHandoff>(`/games/${encodeURIComponent(id)}/handoff`),
};

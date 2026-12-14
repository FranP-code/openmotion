import { useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from "react";
import { gameCatalogGenre, gameCatalogGenres } from "../../../shared/game-contract";
import type { GameGalleryPage } from "../../../shared/game-gallery";
import type { MarketCategory, MarketSort } from "./GameMarketBar";
import { searchGamesWithFallback } from "./gameSearch";
import {
  bundledGames,
  communityGames,
  gameApi,
  isTopEarningGame,
  type GameCardWithMeta,
} from "./gameCatalog";
import { useGameGallery } from "./useGameGallery";

const communityPublished = communityGames.filter((game) => game.status === "published");

export function usePagedGameMarket({
  enabled,
  category,
  tag,
  query,
  sort,
  locale,
  t,
  games,
  openId,
  scrollRoot,
  onPlayOrigin,
  reloadAttempt,
}: {
  enabled: boolean;
  category: MarketCategory;
  tag: string;
  query: string;
  sort: MarketSort;
  locale: string;
  t: Parameters<typeof searchGamesWithFallback>[3]["t"];
  games: GameCardWithMeta[];
  openId: string | null;
  scrollRoot: RefObject<HTMLDivElement | null>;
  onPlayOrigin: (origin: string | null | undefined) => void;
  reloadAttempt: number;
}) {
  const [lookedUpGame, setLookedUpGame] = useState<GameCardWithMeta | null>(null);
  const [leaderboardGames, setLeaderboardGames] = useState<{
    locale: string;
    attempt: number;
    games: GameCardWithMeta[];
  } | null>(null);
  const loadMoreSentinel = useRef<HTMLDivElement>(null);
  const reportPlayOrigin = useEffectEvent(onPlayOrigin);
  const gallery = useGameGallery(enabled && category !== "leaderboard", {
    category,
    tag,
    query,
    sort,
    locale,
    reloadAttempt,
  });
  const backendActive = enabled && gallery.supportsPaging;
  const pagedMode = enabled && gallery.paged;
  const liveDetails = enabled && !gallery.isLegacyCatalog && !gallery.initialFailed;

  // Leaderboards rank the most played templates, which a single gallery page does not contain.
  useEffect(() => {
    if (!enabled || gallery.isLegacyCatalog || category !== "leaderboard") return;
    if (leaderboardGames?.locale === locale && leaderboardGames.attempt === reloadAttempt) return;
    const controller = new AbortController();
    const qs = new URLSearchParams({
      category: "all",
      sort: "plays",
      locale,
      limit: "100",
      offset: "0",
    }).toString();
    void gameApi
      .gallery<Partial<GameGalleryPage> & { items?: GameCardWithMeta[] }>(qs, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        if (page.playOrigin) reportPlayOrigin(page.playOrigin);
        const list = Array.isArray(page.games)
          ? page.games
          : Array.isArray(page.items)
            ? page.items
            : null;
        if (list) setLeaderboardGames({ locale, attempt: reloadAttempt, games: list });
      })
      // fail-open: a failed or aborted leaderboard request keeps the current list.
      .catch(() => {});
    return () => controller.abort();
  }, [
    enabled,
    gallery.isLegacyCatalog,
    category,
    locale,
    reloadAttempt,
    leaderboardGames?.locale,
    leaderboardGames?.attempt,
  ]);

  const sourceGames = useMemo(() => {
    if (!enabled) return games;
    if (gallery.initialFailed) return bundledGames;
    if (gallery.settled) return gallery.page.games;
    return bundledGames;
  }, [enabled, games, gallery.initialFailed, gallery.settled, gallery.page.games]);

  const needsEnrichment = (game: GameCardWithMeta) =>
    liveDetails && game.source === "template" && game.bundleUrl === undefined;

  const listOpened = (all: readonly GameCardWithMeta[]) =>
    openId ? (all.find((game) => game.id === openId) ?? null) : null;
  const openedFrom = (all: readonly GameCardWithMeta[]) =>
    openId && lookedUpGame?.id === openId ? lookedUpGame : listOpened(all);

  const listed = listOpened([...sourceGames, ...communityGames]);
  // A paged or deep-linked card carries no bundle digest until its detail is fetched.
  const needsDetailLookup = Boolean(
    openId && lookedUpGame?.id !== openId && (!listed || needsEnrichment(listed)),
  );
  useEffect(() => {
    if (!openId) {
      setLookedUpGame(null);
      return;
    }
    if (!needsDetailLookup) return;
    const controller = new AbortController();
    void gameApi
      .lookup(openId, controller.signal)
      .then((card) => {
        if (!controller.signal.aborted && card) setLookedUpGame(card);
      })
      // fail-open: a failed or aborted lookup leaves the card to the paged gallery.
      .catch(() => {});
    return () => controller.abort();
  }, [openId, needsDetailLookup]);

  const resolveForRemix = async (game: GameCardWithMeta, isOpen: (id: string) => boolean) => {
    if (!needsEnrichment(game)) return game;
    try {
      const detail = await gameApi.lookup(game.id);
      if (!detail) return game;
      if (isOpen(detail.id)) setLookedUpGame(detail);
      return detail;
    } catch {
      return game;
    }
  };

  const communityTagged = useMemo(
    () =>
      tag ? communityPublished.filter((game) => game.tagIds?.includes(tag)) : communityPublished,
    [tag],
  );
  const categoryCounts = useMemo<Record<string, number> | undefined>(() => {
    if (!backendActive) return undefined;
    const counts: Record<string, number> = {
      all: (gallery.counts.all ?? 0) + communityTagged.length,
      "top-earning":
        (gallery.counts["top-earning"] ?? 0) + communityTagged.filter(isTopEarningGame).length,
      portrait:
        (gallery.counts.portrait ?? 0) +
        communityTagged.filter((game) => game.orientation === "portrait").length,
    };
    for (const genreId of gameCatalogGenres) {
      counts[genreId] =
        (gallery.counts[genreId] ?? 0) +
        communityTagged.filter((game) => gameCatalogGenre(game) === genreId).length;
    }
    return counts;
  }, [backendActive, gallery.counts, communityTagged]);

  const availableTags = useMemo<readonly string[] | undefined>(() => {
    if (!backendActive) return undefined;
    return [
      ...new Set([
        ...gallery.availableTags,
        ...communityPublished.flatMap((game) => game.tagIds ?? []),
      ]),
    ]
      .filter((id) => !id.startsWith("genre-"))
      .sort();
  }, [backendActive, gallery.availableTags]);

  const searchOutcome = useMemo(() => {
    if (!pagedMode) return null;
    const communityScoped =
      category === "all"
        ? communityTagged
        : communityTagged.filter((game) =>
            category === "top-earning"
              ? isTopEarningGame(game)
              : category === "portrait"
                ? game.orientation === "portrait"
                : gameCatalogGenre(game) === category,
          );
    const communitySearch = searchGamesWithFallback(communityScoped, communityTagged, query, {
      locale,
      t,
      isFilteredCategory: category !== "all",
    });
    const communityMatches =
      sort === "plays"
        ? [...communitySearch.matches].sort((a, b) => b.plays - a.plays)
        : sort === "newest"
          ? [...communitySearch.matches].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          : communitySearch.matches;
    const officialGames = gallery.page.games;
    const seenIds = new Set(officialGames.map((game) => game.id));
    const appendCommunity = gallery.page.nextOffset === null || officialGames.length === 0;
    const matches = appendCommunity
      ? [...officialGames, ...communityMatches.filter((game) => !seenIds.has(game.id))]
      : officialGames;

    if (matches.length > 0 || !query.trim()) {
      return { matches, fallbackKind: "none" as const, fallbackGames: [] as GameCardWithMeta[] };
    }
    const fallback = gallery.page.fallbackGames.length > 0 ? gallery.page : communitySearch;
    return {
      matches: [] as GameCardWithMeta[],
      fallbackKind: fallback.fallbackKind,
      fallbackGames: fallback.fallbackGames,
    };
  }, [pagedMode, gallery.page, communityTagged, category, query, sort, t, locale]);

  const hasMorePages =
    pagedMode && category !== "leaderboard" && (gallery.page.nextOffset !== null || gallery.error);

  const { fetchPage } = gallery;
  useEffect(() => {
    const node = loadMoreSentinel.current;
    if (
      !node ||
      !hasMorePages ||
      gallery.error ||
      gallery.pending ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const scroller = scrollRoot.current;
    const ahead = scroller?.clientHeight || window.innerHeight;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void fetchPage();
      },
      { root: scroller, rootMargin: `0px 0px ${Math.max(280, ahead)}px 0px` },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [
    hasMorePages,
    gallery.error,
    gallery.pending,
    gallery.page.nextOffset,
    fetchPage,
    scrollRoot,
  ]);

  return {
    gallery,
    pagedMode,
    sourceGames,
    openedFrom,
    resolveForRemix,
    communityTagged,
    categoryCounts,
    availableTags,
    searchOutcome,
    hasMorePages,
    loadMoreSentinel,
    leaderboardGames:
      enabled && !gallery.isLegacyCatalog && leaderboardGames?.locale === locale
        ? [...leaderboardGames.games, ...communityPublished]
        : null,
  };
}

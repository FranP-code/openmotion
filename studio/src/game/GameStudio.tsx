import { GameComposer } from "./GameComposer";
import { Button } from "open-design-ui/button";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { createMotionPortal } from "../utils/motionDom";
import { writeWorkspaceHistory } from "../motion/runtime/workspaceHistory";
import {
  gameCatalogGenre,
  type GameCard,
  type GameCreated,
  type GameGenre,
  type GameSetting,
  type GameStyle,
} from "../../../shared/game-contract";
import { interleavePortrait } from "../../../shared/game-gallery";
import { StudioToastViewport } from "../components/StudioToastViewport";
import { useToast } from "../hooks/useToast";
import { useI18n, useRouteDocumentTitle } from "@/shell/i18n";
import { RemixIcon } from "../icons/RemixIcons";
import {
  isolatedGamePlayOrigin,
  legacyGamePlayOrigin,
  mountedGamePlayOriginReader,
} from "../motion/runtime/cloudRuntime";
import { useCloudFeatureEnabled } from "../motion/runtime/cloudFeatures";
import { isDeferredP2Error } from "../motion/p2Deferred";
import { GameAgentLaunchModal, type GameAgentLaunchTarget } from "./GameAgentLaunchModal";
import { GameLandingHero, type GameHeroTheme } from "./GameLandingHero";
import { GameLeaderboards, type OpportunitySelection } from "./GameLeaderboards";
import { GameMarketBar, type MarketCategory, type MarketSort } from "./GameMarketBar";
import { GameSearchRecovery } from "./GameSearchRecovery";
import {
  buildGameSearchCreatePrompt,
  popularGameSearchTopics,
  searchGamesWithFallback,
} from "./gameSearch";
import { GameLoadMore, GameMasonry, GameSidebar, GameTile } from "./GameMarketCards";
import { GameProject } from "./GameProject";
import { pending, useGameTitle } from "./gameDisplay";
import {
  bundledGames,
  canRemixGame,
  communityBriefFor,
  communityGames,
  communityRemixPrompt,
  composeBrief,
  gameApi,
  isTopEarningGame,
  rememberInstruction,
  type GameCardWithMeta,
} from "./gameCatalog";
import {
  reportGameCollectionBannerClick,
  reportGameCollectionBannerView,
  reportGameMarketCardClick,
  reportGameSearchResult,
  reportOpenGameMcpGuideClick,
} from "./gameTracking";
import { useGameDockScroll } from "./useGameDockScroll";
import { usePagedGameMarket } from "./usePagedGameMarket";
import { FableCollectionSpotlight } from "./FableShowcasePrimitives";
import { FABLE_5_2_HUB_ID } from "../motion/modelHubMeta";
import "./gameStudio.css";
import "./gameComposer.css";

const reportGameFableBannerView = () => reportGameCollectionBannerView(FABLE_5_2_HUB_ID);

export function GameStudio({
  requestedGameId,
  onConsumeRequestedGame,
  onOpenAccountTokens,
  onOpenSuperAgent,
  onOpenModelHub,
}: {
  requestedGameId?: string | null;
  onConsumeRequestedGame?: () => void;
  onExplore?: () => void;
  onOpenAccountTokens?: () => void;
  onOpenSuperAgent?: () => void;
  onOpenModelHub?: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const cloudHostedGames = useCloudFeatureEnabled("cloudHostedGames");
  // New briefs start without a genre, as in OpenGame; the landing figures or the Genre picker set one.
  const [genre, setGenre] = useState<GameGenre | null>(null);
  const [style, setStyle] = useState<GameStyle | null>(null);
  const [setting, setSetting] = useState<GameSetting | null>(null);
  const [multiplayer, setMultiplayer] = useState(false);
  // New briefs start on the landing's money-making mode: a portrait playable ad, as in OpenGame.
  const [orientation, setOrientation] = useState<"landscape" | "portrait">("portrait");
  // Portrait games default to a playable ad; it is single-player, so it and Multiplayer switch each other off.
  const [playableAd, setPlayableAd] = useState(true);
  const adBuild = orientation === "portrait" && playableAd;
  // The landing's "Money games | Viral game" switch follows (and sets) the playable-ad build.
  const heroTheme: GameHeroTheme = adBuild ? "money" : "epic";
  const switchHeroTheme = (next: GameHeroTheme) => {
    if (next === heroTheme) return;
    if (next === "money") {
      setOrientation("portrait");
      setPlayableAd(true);
      setMultiplayer(false);
    } else setPlayableAd(false);
  };
  const [prompt, setPrompt] = useState("");
  // Keyed by composer (`hero` / `dock`) so only the picker that was clicked opens.
  const [submitting, setSubmitting] = useState(false);
  const [games, setGames] = useState<GameCardWithMeta[]>(bundledGames);
  const readGamePlayOrigin = mountedGamePlayOriginReader();
  const requireIsolatedPlay = Boolean(readGamePlayOrigin);
  const [legacyPlayOrigin] = useState(legacyGamePlayOrigin);
  const [catalogPlayOrigin, setCatalogPlayOrigin] = useState<string | null>();
  const [runtimePlayOrigin, setRuntimePlayOrigin] = useState<string | null>();
  const [playOriginAttempt, setPlayOriginAttempt] = useState(0);
  const playOriginPending = runtimePlayOrigin === undefined || catalogPlayOrigin === undefined;
  // Wait for the catalog before resolving bundled cards: the runtime origin may serve
  // versioned catalog URLs rather than the legacy static /games path.
  const mountedPlayOrigin =
    catalogPlayOrigin === undefined
      ? undefined
      : (runtimePlayOrigin ?? catalogPlayOrigin ?? (playOriginPending ? undefined : null));
  const standalonePlayOrigin =
    catalogPlayOrigin === undefined ? legacyPlayOrigin : catalogPlayOrigin;
  const playOrigin = requireIsolatedPlay ? mountedPlayOrigin : standalonePlayOrigin;
  const [offline, setOffline] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const deferredRef = useRef(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<MarketCategory>("all");
  const [tag, setTag] = useState("");
  const [sort, setSort] = useState<MarketSort>("relevance");
  const [launchModal, setLaunchModal] = useState<GameAgentLaunchTarget | null>(null);

  // ?game=<id> or a requested game from Fable Hub opens that game's detail page directly.
  const [openId, setOpenIdState] = useState<string | null>(
    () => requestedGameId ?? new URLSearchParams(location.search).get("game"),
  );
  const consumeRequestedGameRef = useRef(onConsumeRequestedGame);
  consumeRequestedGameRef.current = onConsumeRequestedGame;
  const setOpenId = (id: string | null) => {
    setOpenIdState(id);
    const url = new URL(location.href);
    if (id) url.searchParams.set("game", id);
    else url.searchParams.delete("game");
    writeWorkspaceHistory(url, true);
  };
  useEffect(() => {
    if (!requestedGameId) return;
    setOpenId(requestedGameId);
    consumeRequestedGameRef.current?.();
  }, [requestedGameId]);

  const hero = useRef<HTMLElement>(null);
  const [focused, setFocused] = useState(false);
  const root = useRef<HTMLDivElement>(null),
    input = useRef<HTMLTextAreaElement>(null);
  const dockInput = useRef<HTMLTextAreaElement>(null);
  const { heroVisible, toggled, setToggled } = useGameDockScroll(root, hero, () =>
    setFocused(false),
  );
  const notify = (message: string, tone: "info" | "error") => toast.showToast(message, tone);

  const statuses = useRef(new Map<string, GameCard["status"]>());
  const loaded = useRef(false),
    openRef = useRef(openId);
  openRef.current = openId;

  const load = useEffectEvent(() =>
    gameApi
      .catalog()
      .then((catalog) => {
        acceptCatalogPlayOrigin(catalog.playOrigin);
        if (cloudHostedGames && loaded.current) {
          const fresh = catalog.games.find(
            (game) => game.source === "mine" && pending(game) && !statuses.current.has(game.id),
          );
          if (fresh) {
            if (!openRef.current) setOpenId(fresh.id);
            else
              notify(
                t("Your Agent started {title}. Find it in My games.", { title: fresh.title }),
                "info",
              );
          }
        }
        loaded.current = true;
        if (cloudHostedGames) {
          for (const game of catalog.games) {
            const before = statuses.current.get(game.id);
            if (before && before !== game.status && game.source === "mine") {
              if (game.status === "published" || game.status === "ready")
                notify(t("{title} is ready to play.", { title: game.title }), "info");
              if (game.status === "failed")
                notify(
                  t("{title} could not be finished. Hand it to your Agent again.", {
                    title: game.title,
                  }),
                  "error",
                );
            }
            statuses.current.set(game.id, game.status);
          }
        }
        setGames(catalog.games);
        setOffline(false);
        setDeferred(false);
        deferredRef.current = false;
      })
      .catch((error: unknown) => {
        if (requireIsolatedPlay) setCatalogPlayOrigin((current) => current ?? null);
        setGames((current) =>
          current.some((game) => game.source === "mine") ? current : bundledGames,
        );
        if (isDeferredP2Error(error)) {
          deferredRef.current = true;
          // In Stage 1 (`!cloudHostedGames`), stay silently usable on bundled + community catalog with zero 501 banners.
          if (cloudHostedGames) setDeferred(true);
          setOffline(false);
          return;
        }
        if (cloudHostedGames) setOffline(true);
      }),
  );

  useEffect(() => {
    if (!cloudHostedGames) return;
    void load();
  }, [cloudHostedGames, playOriginAttempt]);

  const acceptCatalogPlayOrigin = useCallback(
    (origin: string | null | undefined) => {
      if (requireIsolatedPlay) setCatalogPlayOrigin(isolatedGamePlayOrigin(origin));
      else if (origin !== undefined) setCatalogPlayOrigin(origin);
    },
    [requireIsolatedPlay],
  );
  const marketCategory = category === "mine" && !cloudHostedGames ? "all" : category;
  const market = usePagedGameMarket({
    enabled: !cloudHostedGames,
    category: marketCategory,
    tag,
    query,
    sort,
    locale,
    t,
    games,
    openId,
    scrollRoot: root,
    onPlayOrigin: acceptCatalogPlayOrigin,
    reloadAttempt: playOriginAttempt,
  });
  const { gallery } = market;
  useEffect(() => {
    if (cloudHostedGames || !gallery.settled) return;
    if (!gallery.initialFailed) acceptCatalogPlayOrigin(gallery.playOrigin);
    else if (requireIsolatedPlay) setCatalogPlayOrigin((current) => current ?? null);
  }, [
    cloudHostedGames,
    gallery.settled,
    gallery.initialFailed,
    gallery.playOrigin,
    requireIsolatedPlay,
    acceptCatalogPlayOrigin,
  ]);

  useEffect(() => {
    if (!readGamePlayOrigin) return;
    let active = true;
    void readGamePlayOrigin().then((origin) => {
      if (active) setRuntimePlayOrigin(origin);
    });
    return () => {
      active = false;
    };
  }, [readGamePlayOrigin, playOriginAttempt]);

  // Only poll every 4 s when cloud/local hosted drafts are active; Stage 1 catalog is read-only static.
  useEffect(() => {
    if (!cloudHostedGames || deferred) return;
    const tick = () => {
      if (!deferredRef.current && document.visibilityState === "visible") void load();
    };
    const timer = setInterval(tick, 4000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [cloudHostedGames, deferred]);

  const update = (card: GameCardWithMeta) =>
    setGames((list) => list.map((game) => (game.id === card.id ? card : game)));

  const brief = composeBrief({
    prompt,
    genre,
    style,
    setting,
    multiplayer: cloudHostedGames ? multiplayer : false,
  });
  const failure = (error: unknown) =>
    isDeferredP2Error(error) || deferred
      ? t("Game Studio is coming in Phase 2.")
      : error instanceof TypeError || offline
        ? t("The local game service is not available. Update OpenMotion and try again.")
        : t("The game could not be created: {reason}", { reason: (error as Error).message });

  const started = (created: GameCreated) => {
    rememberInstruction(created.game.id, created.agentInstruction);
    statuses.current.set(created.game.id, created.game.status);
    setGames((list) => [created.game, ...list.filter((game) => game.id !== created.game.id)]);
    setOpenId(created.game.id);
  };

  const openStandaloneMcpModal = () => {
    reportOpenGameMcpGuideClick("studio_header");
    setLaunchModal({ kind: "connect", entrySource: "studio_header" });
  };

  const submit = async () => {
    if (!brief || submitting) return;
    // Stage 1: never call unlaunched cloud project creation API -> open unified multi-client launch modal directly.
    if (!cloudHostedGames) {
      setLaunchModal({
        kind: "new-game",
        brief: prompt.trim() || brief,
        genre,
        style,
        setting,
        orientation,
        playableAd: adBuild,
      });
      return;
    }
    if (deferred) {
      notify(t("Game Studio is coming in Phase 2."), "info");
      return;
    }
    setSubmitting(true);
    try {
      started(
        await gameApi.create({
          prompt: prompt.trim() || brief,
          genre,
          style,
          setting,
          multiplayer,
          orientation,
          playableAd: adBuild,
        }),
      );
      setPrompt("");
    } catch (error) {
      if (isDeferredP2Error(error)) {
        deferredRef.current = true;
        setDeferred(true);
        notify(t("Game Studio is coming in Phase 2."), "info");
      } else notify(failure(error), "error");
    } finally {
      setSubmitting(false);
    }
  };

  const remix = async (game: GameCardWithMeta) => {
    if (!canRemixGame(game)) return;
    // Stage 1: open unified multi-client modal with official template ID or community inspiration remake prompt.
    if (!cloudHostedGames) {
      if (game.external) {
        setLaunchModal({
          kind: "community-remix",
          game,
          structuredBrief: communityBriefFor(game),
        });
      } else {
        const resolved = await market.resolveForRemix(game, (id) => openRef.current === id);
        if (!canRemixGame(resolved)) return;
        setLaunchModal({
          kind: "official-remix",
          game: resolved,
          isTopEarning: isTopEarningGame(resolved),
        });
      }
      return;
    }
    if (deferred) {
      notify(t("Game Studio is coming in Phase 2."), "info");
      return;
    }
    try {
      started(
        game.external
          ? await gameApi.create({
              prompt: communityRemixPrompt(game),
              genre: game.genre,
              style: game.style,
              setting: game.setting,
              multiplayer: game.multiplayer,
              orientation: game.orientation ?? "landscape",
            })
          : await gameApi.remix(game.id),
      );
    } catch (error) {
      if (isDeferredP2Error(error)) {
        deferredRef.current = true;
        setDeferred(true);
        notify(t("Game Studio is coming in Phase 2."), "info");
      } else notify(failure(error), "error");
    }
  };

  const open = (game: GameCardWithMeta) => {
    reportGameMarketCardClick(game);
    setOpenId(game.id);
  };

  const all = useMemo(() => {
    const officialAndMine = market.sourceGames.filter((game) => game.source !== "community");
    return [...officialAndMine, ...communityGames];
  }, [market.sourceGames]);

  const opened = market.openedFrom(all);
  const openedTitle = opened ? (opened.i18n?.[locale]?.title ?? opened.title) : null;
  useRouteDocumentTitle(
    openedTitle
      ? `${openedTitle} · ${t("Game Studio")} — OpenDesign`
      : `${t("Game Studio")} — OpenDesign`,
  );
  const published = useMemo(
    () => all.filter((game) => game.source !== "mine" && game.status === "published"),
    [all],
  );
  const taggedPublished = useMemo(
    () => (tag ? published.filter((game) => game.tagIds?.includes(tag)) : published),
    [published, tag],
  );
  const mine = useMemo(
    () =>
      games
        .filter((game) => game.source === "mine")
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [games],
  );
  const searchOutcome = useMemo(() => {
    if (market.searchOutcome) return market.searchOutcome;
    const scoped =
      marketCategory === "mine"
        ? mine
        : marketCategory === "all"
          ? taggedPublished
          : taggedPublished.filter((game) =>
              marketCategory === "top-earning"
                ? isTopEarningGame(game)
                : marketCategory === "portrait"
                  ? game.orientation === "portrait"
                  : gameCatalogGenre(game) === marketCategory,
            );
    const result = searchGamesWithFallback(scoped, taggedPublished, query, {
      locale,
      t,
      isFilteredCategory: marketCategory !== "all" && marketCategory !== "mine",
    });
    const matches =
      marketCategory === "mine"
        ? result.matches
        : sort === "plays"
          ? [...result.matches].sort((a, b) => b.plays - a.plays)
          : sort === "newest"
            ? [...result.matches].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            : query.trim()
              ? result.matches
              : interleavePortrait(result.matches);
    return { ...result, matches };
  }, [market.searchOutcome, taggedPublished, mine, marketCategory, query, sort, t, locale]);

  const lastReportedSearch = useRef<string>("");
  const visibleCountRef = useRef<number>(searchOutcome.matches.length);
  visibleCountRef.current = searchOutcome.matches.length;
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      lastReportedSearch.current = "";
      return;
    }
    const timer = setTimeout(() => {
      if (lastReportedSearch.current === trimmed) return;
      lastReportedSearch.current = trimmed;
      reportGameSearchResult(trimmed, visibleCountRef.current);
    }, 400);
    return () => clearTimeout(timer);
  }, [query]);
  const createFromSearch = () => {
    const draft = buildGameSearchCreatePrompt(query, t);
    if (!draft) return;
    if (!cloudHostedGames) {
      setLaunchModal({
        kind: "new-game",
        brief: draft,
        genre: null,
        style: null,
        setting: null,
        orientation,
        playableAd: adBuild,
      });
      return;
    }
    setPrompt(draft);
    hero.current?.scrollIntoView({ block: "center" });
    input.current?.focus({ preventScroll: true });
  };
  // Leaderboards (OpenGame's 排行榜 tab): a ranked game opens its detail page like a tile, Remix takes the same path as
  // the detail page's Remix, and a blue-ocean opportunity starts a new game from its brief like the composer does.
  const gameTitle = useGameTitle();
  const pickOrientation = (next: "landscape" | "portrait") => {
    if (next === "landscape") setPlayableAd(false);
    else setMultiplayer(false);
    setOrientation(next);
  };
  const expanded = toggled ?? focused;
  const createFromTrend = (opportunity: OpportunitySelection) => {
    if (!cloudHostedGames) {
      setLaunchModal({
        kind: "new-game",
        brief: opportunity.prompt,
        genre: opportunity.gameGenre,
        style: null,
        setting: null,
        orientation: opportunity.orientation,
        playableAd: opportunity.orientation === "portrait" && playableAd,
      });
      return;
    }
    setPrompt(opportunity.prompt);
    setGenre(opportunity.gameGenre);
    pickOrientation(opportunity.orientation);
    hero.current?.scrollIntoView({ block: "center" });
    input.current?.focus({ preventScroll: true });
  };
  const renderMarketTile = (game: GameCardWithMeta) => (
    <GameTile
      key={game.id}
      game={game}
      locale={locale}
      previewsEnabled={!opened && !launchModal}
      onOpen={() => open(game)}
    />
  );

  const composer = {
    genre,
    setGenre,
    style,
    setStyle,
    setting,
    setSetting,
    orientation,
    pickOrientation,
    multiplayer,
    setMultiplayer,
    playableAd,
    setPlayableAd,
    adBuild,
    prompt,
    setPrompt,
    brief,
    submitting,
    submit,
    cloudHostedGames,
    setToggled,
    expanded,
    setFocused,
    input,
    dockInput,
  };

  return (
    <div className="om-game-studio">
      {cloudHostedGames && <GameSidebar games={mine} openId={openId} onOpen={open} />}
      <div className="om-game-main">
        <div ref={root} className="om-game-scroll">
          <div className="om-game-page">
            <div className="om-game-studio-topbar">
              <div className="om-game-studio-topbar-actions">
                {onOpenSuperAgent && (
                  <Button
                    type="button"
                    variant="plain"
                    className="om-game-mcp"
                    data-testid="game-studio-superagent-entry"
                    onClick={onOpenSuperAgent}
                  >
                    <RemixIcon name="robot-line" size={15} />
                    <span>{t("Super Agent")}</span>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  className="om-button h-auto"
                  data-testid="game-studio-connect-mcp"
                  onClick={openStandaloneMcpModal}
                >
                  <RemixIcon name="plug-line" size={15} />
                  <span>{t("Connect Cloud MCP")}</span>
                </Button>
              </div>
            </div>

            <GameLandingHero
              theme={heroTheme}
              onThemeChange={switchHeroTheme}
              genre={genre}
              onGenreChange={setGenre}
            />

            <section ref={hero} className="om-game-hero" aria-label={t("Describe your game")}>
              {cloudHostedGames && deferred ? (
                <div
                  className="om-card"
                  role="status"
                  data-deferred-p2="true"
                  style={{ padding: 24, textAlign: "center" }}
                >
                  <p className="om-subtitle">{t("Game Studio is coming in Phase 2.")}</p>
                  <p className="om-muted">
                    {t(
                      "Game Studio requires local game runtime tools and is scheduled for Phase 2 in OpenMotion Cloud.",
                    )}
                  </p>
                </div>
              ) : (
                <GameComposer mode="hero" {...composer} />
              )}
            </section>

            <section className="om-game-market" aria-label={t("Game market")}>
              <h2 className="om-title om-game-explore-title">{t("Explore templates")}</h2>
              <GameMarketBar
                published={published}
                taggedPublished={taggedPublished}
                mine={cloudHostedGames ? mine : undefined}
                category={marketCategory}
                onCategoryChange={setCategory}
                tag={tag}
                onTagChange={setTag}
                query={query}
                onQueryChange={setQuery}
                sort={sort}
                onSortChange={setSort}
                categoryCounts={market.categoryCounts}
                availableTagsOverride={market.availableTags}
                hasRandomTarget={
                  market.pagedMode
                    ? (market.categoryCounts?.all ?? 0) > 0
                    : taggedPublished.length > 0
                }
                onRandom={() => {
                  const pool = market.pagedMode
                    ? [...gallery.page.games, ...market.communityTagged]
                    : taggedPublished;
                  const game = pool[Math.floor(Math.random() * pool.length)];
                  if (game) open(game);
                }}
                scrollRoot={root}
              />
              {cloudHostedGames && offline && (
                <p className="om-muted om-game-note">
                  {t(
                    "Showing the built-in games. Your games appear once the local game service is running.",
                  )}
                </p>
              )}
              {onOpenModelHub && marketCategory === "all" && !tag && !query.trim() && (
                <FableCollectionSpotlight
                  variant="banner"
                  onImpression={reportGameFableBannerView}
                  onOpen={() => {
                    reportGameCollectionBannerClick(FABLE_5_2_HUB_ID);
                    onOpenModelHub(FABLE_5_2_HUB_ID);
                  }}
                />
              )}
              {marketCategory === "leaderboard" ? (
                <GameLeaderboards
                  games={market.leaderboardGames ?? published}
                  getTitle={(game) => gameTitle(game as GameCardWithMeta)}
                  onOpen={(game) => open(game as GameCardWithMeta)}
                  onRemix={(game) => void remix(game as GameCardWithMeta)}
                  onCreateFromTrend={createFromTrend}
                />
              ) : searchOutcome.matches.length > 0 ? (
                <>
                  <GameMasonry games={searchOutcome.matches} render={renderMarketTile} />
                  {market.hasMorePages && (
                    <GameLoadMore
                      sentinel={market.loadMoreSentinel}
                      pending={gallery.pending}
                      failed={gallery.error}
                      onLoad={() => void gallery.fetchPage()}
                    />
                  )}
                </>
              ) : query.trim() ? (
                <div
                  className="om-game-search-recovery"
                  data-fallback-kind={searchOutcome.fallbackKind}
                >
                  <GameSearchRecovery
                    fallbackKind={searchOutcome.fallbackKind}
                    query={query}
                    topics={popularGameSearchTopics(t)}
                    showAllCategories={marketCategory !== "all"}
                    onCreateWithAi={createFromSearch}
                    onShowAllCategories={() => setCategory("all")}
                    onClear={() => setQuery("")}
                    onPickTopic={(topic) => {
                      setCategory("all");
                      setQuery(topic);
                    }}
                  />
                  {searchOutcome.fallbackGames.length > 0 && (
                    <GameMasonry games={searchOutcome.fallbackGames} render={renderMarketTile} />
                  )}
                </div>
              ) : (
                <div className="om-discovery-empty om-game-empty-state">
                  <p className="om-muted">{t("No matching games")}</p>
                </div>
              )}
            </section>
          </div>
        </div>
        {!(cloudHostedGames && deferred) && (
          <div
            className="om-game-dock"
            data-visible={!heroVisible}
            data-expanded={expanded}
            inert={heroVisible || undefined}
            aria-hidden={heroVisible || undefined}
          >
            <GameComposer mode="dock" {...composer} />
          </div>
        )}
      </div>

      {opened &&
        createMotionPortal(
          <GameProject
            key={opened.id}
            game={opened}
            playOrigin={playOrigin}
            requireIsolatedPlay={requireIsolatedPlay}
            onRetryPlayOrigin={() => {
              setCatalogPlayOrigin(undefined);
              setRuntimePlayOrigin(undefined);
              setPlayOriginAttempt((attempt) => attempt + 1);
            }}
            cloudHostedGames={cloudHostedGames}
            offline={offline || deferred}
            suspendPreview={Boolean(launchModal)}
            onClose={() => setOpenId(null)}
            onRemix={() => void remix(opened)}
            onChange={update}
            notify={notify}
          />,
        )}

      {launchModal && (
        <GameAgentLaunchModal
          target={launchModal}
          onClose={() => setLaunchModal(null)}
          onOpenAccountTokens={
            onOpenAccountTokens
              ? () => {
                  setLaunchModal(null);
                  onOpenAccountTokens();
                }
              : undefined
          }
          onNotify={notify}
        />
      )}

      <StudioToastViewport toasts={toast.toasts} dismissToast={toast.dismissToast} />
    </div>
  );
}

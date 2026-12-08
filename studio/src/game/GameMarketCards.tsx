import { Button } from "open-design-ui/button";
import { IconButton } from "open-design-ui/icon-button";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/shell/i18n";
import { motionLocalStorage } from "../motion/storage";
import { GAME_SIDEBAR_KEY } from "../motion/storageKeys";
import { MotionIcon } from "../motion/icons";
import { RemixIcon } from "../icons/RemixIcons";
import { Tooltip } from "../components/ui/Tooltip";
import { GameTilePreview } from "./GameTilePreview";
import {
  coverUrl,
  formatPlays,
  genreCovers,
  isTopEarningGame,
  type GameCardWithMeta,
} from "./gameCatalog";
import { pending, statusLabels, useGameTitle } from "./gameDisplay";

export function GameTile({
  game,
  locale,
  onOpen,
  previewsEnabled,
}: {
  game: GameCardWithMeta;
  locale: string;
  onOpen: () => void;
  previewsEnabled: boolean;
}) {
  const { t } = useI18n();
  const title = useGameTitle()(game);
  const cover = coverUrl(game) ?? (game.source === "mine" ? genreCovers[game.genre] : null);
  const status = game.source === "mine" ? statusLabels[game.status] : undefined;
  const topEarning = isTopEarningGame(game);
  const label =
    pending(game) || game.status === "failed"
      ? t("Show the Agent instruction for {title}", { title })
      : t("Play {title}", { title });
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const coverButton = useRef<HTMLButtonElement>(null);
  return (
    <article
      className="om-game-tile"
      data-game-id={game.id}
      data-status={game.status}
      data-orientation={game.orientation ?? "landscape"}
    >
      <Button
        ref={coverButton}
        variant="plain"
        type="button"
        className="om-game-tile-cover"
        aria-label={label}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
        onPointerCancel={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onClick={() => {
          setHovered(false);
          setFocused(false);
          onOpen();
        }}
      >
        {cover ? (
          <img src={cover} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="om-game-tile-placeholder">{title}</span>
        )}
        {previewsEnabled && game.source !== "mine" && (hovered || focused) && (
          <GameTilePreview gameId={game.id} anchor={coverButton} />
        )}
        {topEarning &&
          !status &&
          !game.multiplayer &&
          !(game.external && !game.external.embeddable) && (
            <span className="om-game-tag-featured">
              <RemixIcon name="sparkling-fill" size={12} />
              {t("Top Earning")}
            </span>
          )}
        {status && (
          <span className="om-game-status" data-tone={game.status}>
            {game.status === "building" && <RemixIcon name="loader-4-line" size={13} />}
            {t(status)}
          </span>
        )}
        {game.external && !game.external.embeddable && (
          <span className="om-game-status">
            <RemixIcon name="external-link-line" size={13} />
            {t("External link")}
          </span>
        )}
        {game.multiplayer && (
          <span className="om-game-badge">
            <RemixIcon name="group-line" size={13} />
            {t("{count} players", { count: game.maxPlayers })}
          </span>
        )}
      </Button>
      <div className="om-game-tile-meta">
        {cover && (
          <span className="om-game-tile-icon">
            <img src={cover} alt="" loading="lazy" decoding="async" />
          </span>
        )}
        <strong>{title}</strong>
        {game.external ? (
          <a
            className="om-muted"
            href={game.external.postUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {game.external.author}
          </a>
        ) : (
          game.plays > 0 && (
            <span className="om-muted">
              <RemixIcon name="play-circle-line" size={14} />
              {formatPlays(game.plays, locale)}
            </span>
          )
        )}
      </div>
    </article>
  );
}

/**
 * Playable template detail view:
 * - Desktop iframe & direct mobile touch link point to the independent cookieless static playable domain.
 * - Single merged Remix + Share bar (zero duplicate buttons).
 * - Social reactions, favorites, trailer generation, and comments stay hidden in Stage 1 (`!cloudHostedGames`)
 *   to prevent 501/401 errors while remaining 1-flag ready for Stage 2.
 */
export function GameLoadMore({
  sentinel,
  pending,
  failed,
  onLoad,
}: {
  sentinel: React.RefObject<HTMLDivElement | null>;
  pending: boolean;
  failed: boolean;
  onLoad: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="om-game-load-more">
      <div ref={sentinel} className="om-game-load-more-sentinel" aria-hidden="true" />
      <Button
        type="button"
        variant="ghost"
        className="om-button om-game-load-more-btn"
        disabled={pending}
        onClick={onLoad}
      >
        {pending ? t("Loading more…") : failed ? t("Retry") : t("Load more")}
      </Button>
    </div>
  );
}

const masonryGap = 12,
  masonryMinColumn = 248;

export function GameMasonry({
  games,
  render,
}: {
  games: GameCardWithMeta[];
  render: (game: GameCardWithMeta) => React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const count = Math.max(1, Math.floor((width + masonryGap) / (masonryMinColumn + masonryGap)));
  const columns = useMemo(() => {
    const column = width ? (width - masonryGap * (count - 1)) / count : masonryMinColumn;
    const lists: GameCardWithMeta[][] = Array.from({ length: count }, () => []),
      heights = Array(count).fill(0) as number[];
    for (const game of games) {
      const shortest = heights.indexOf(Math.min(...heights));
      lists[shortest].push(game);
      heights[shortest] += column / (game.orientation === "portrait" ? 3 / 4 : 16 / 9) + masonryGap;
    }
    return lists;
  }, [games, count, width]);
  return (
    <div ref={box} className="om-game-masonry">
      {columns.map((list, index) => (
        <div key={index} className="om-game-masonry-column">
          {list.map(render)}
        </div>
      ))}
    </div>
  );
}

export function GameSidebar({
  games,
  openId,
  onOpen,
}: {
  games: GameCardWithMeta[];
  openId: string | null;
  onOpen: (game: GameCardWithMeta) => void;
}) {
  const { t } = useI18n();
  const title = useGameTitle();
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsedState] = useState(
    () => motionLocalStorage.getItem(GAME_SIDEBAR_KEY) === "collapsed",
  );
  const setCollapsed = (value: boolean) => {
    setCollapsedState(value);
    void motionLocalStorage.setItem(GAME_SIDEBAR_KEY, value ? "collapsed" : "open");
  };
  const toggleLabel = t(collapsed ? "Show my games" : "Hide my games");
  const needle = query.trim().toLocaleLowerCase();
  const shown = needle
    ? games.filter((game) => title(game).toLocaleLowerCase().includes(needle))
    : games;
  return (
    <aside className="om-game-sidebar" data-collapsed={collapsed} aria-label={t("My games")}>
      <div className="om-game-sidebar-head">
        {!collapsed && <h2 className="om-game-sidebar-title">{t("My games")}</h2>}
        <Tooltip label={toggleLabel} wrap>
          <IconButton
            variant="ghost"
            type="button"
            className="motion-icon-button"
            aria-expanded={!collapsed}
            aria-label={toggleLabel}
            onClick={() => setCollapsed(!collapsed)}
            icon={<MotionIcon name="sidebar" size={16} />}
          />
        </Tooltip>
      </div>
      {!collapsed && games.length > 0 && (
        <span className="om-field om-game-sidebar-search">
          <RemixIcon name="search-line" size={15} />
          <input
            value={query}
            placeholder={t("Search my games")}
            aria-label={t("Search my games")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </span>
      )}
      <nav className="om-game-sidebar-list">
        {shown.map((game) => {
          const cover = coverUrl(game) ?? genreCovers[game.genre];
          const status =
            game.status === "draft"
              ? t("Waiting for your Agent")
              : game.status === "building"
                ? t("Agent is running")
                : game.status === "failed"
                  ? t("Not finished")
                  : game.status === "ready"
                    ? t("Ready to publish")
                    : t("Finished");
          return (
            <Button
              key={game.id}
              variant="plain"
              className="om-game-sidebar-row"
              aria-label={collapsed ? `${title(game)} · ${status}` : undefined}
              aria-current={openId === game.id ? "page" : undefined}
              onClick={() => onOpen(game)}
            >
              <span className="om-game-sidebar-thumb">
                {cover && <img src={cover} alt="" />}
                {collapsed && pending(game) && <RemixIcon name="loader-4-line" size={12} />}
              </span>
              {!collapsed && (
                <span className="om-game-sidebar-text">
                  <strong>{title(game)}</strong>
                  <span className="om-muted" data-tone={game.status}>
                    {game.status === "building" && <RemixIcon name="loader-4-line" size={12} />}
                    {status}
                  </span>
                </span>
              )}
            </Button>
          );
        })}
        {!games.length && !collapsed && (
          <p className="om-muted om-game-sidebar-empty">{t("Games you make appear here.")}</p>
        )}
      </nav>
    </aside>
  );
}

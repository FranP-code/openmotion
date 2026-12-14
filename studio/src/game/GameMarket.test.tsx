// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gameCatalogGenre, gameCatalogGenres } from "../../../shared/game-contract";
import { I18nProvider } from "@/shell/i18n";
import { setCloudFeatureOverridesForTest } from "../motion/runtime/cloudFeatures";
import { setCachedCloudDisklessMode } from "../motion/runtime/cloudRuntime";
import { gameCatalogPath } from "../../../shared/game-contract";
import { GameStudio } from "./GameStudio";
import {
  bundledGames,
  communityGames,
  isTopEarningGame,
  type GameCardWithMeta,
} from "./gameCatalog";
import { gamePreviewUrl } from "./gamePreviewUrl";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const animalTower = bundledGames.find((game) => game.id === "animal-tower-stack")!;
const railway: GameCardWithMeta = {
  ...animalTower,
  id: "test-railway",
  title: "Railway Dash",
  description: "Jump on a train.",
  i18n: {},
  genre: "platformer",
  orientation: "landscape",
  tags: [],
  topEarning: false,
  plays: 15,
  createdAt: "2026-06-14T00:00:00Z",
};
const portrait: GameCardWithMeta = {
  ...animalTower,
  orientation: "portrait",
  playableAd: false,
  plays: 1200,
};
const draft: GameCardWithMeta = { ...animalTower, id: "my-draft", source: "mine", status: "draft" };
const catalog = [portrait, railway, draft];
const published = [portrait, railway, ...communityGames].filter(
  (game) => game.status === "published",
);

let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  setCachedCloudDisklessMode(true);
  setCloudFeatureOverridesForTest({ gameStudio: true, cloudHostedGames: false });
  fetchMock = vi.fn(async (input: string) => {
    if (new URL(input, location.origin).pathname === gameCatalogPath)
      return Response.json({ games: catalog, playOrigin: "https://play.example.test" });
    return Response.json({}, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  history.replaceState(null, "", "/");
  setCloudFeatureOverridesForTest(null);
  setCachedCloudDisklessMode(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(locale: "en" | "zh-CN" = "en") {
  await act(async () => {
    root.render(
      <I18nProvider initialLocale={locale}>
        <GameStudio onExplore={vi.fn()} />
      </I18nProvider>,
    );
  });
}
const tab = (id: string) =>
  document.querySelector<HTMLButtonElement>(`[role="tab"][data-category="${id}"]`)!;
const count = (id: string) => Number(tab(id).querySelector(".om-game-tab-count")?.textContent);
const tiles = () =>
  [...document.querySelectorAll<HTMLElement>(".om-game-tile")].map((el) => el.dataset.gameId);
const search = () => document.querySelector<HTMLInputElement>('input[aria-label="Search games"]')!;
const click = (button: HTMLElement) => act(async () => button.click());
const enterQuery = (query: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      search(),
      query,
    );
    search().dispatchEvent(new Event("input", { bubbles: true }));
  });
const sortedIds = (games: readonly GameCardWithMeta[]) => games.map((game) => game.id).sort();

describe("Game Studio market", () => {
  it("counts every published category and filters portrait, genre and top-earning tabs", async () => {
    await mount();
    expect(tab("all").textContent).toContain("All games");
    for (const genre of ["puzzle", "rpg", "roguelike"]) expect(count(genre)).toBe(0);
    expect(gameCatalogGenres.map(count).reduce((sum, value) => sum + value, 0)).toBe(count("all"));
    expect(count("all")).toBe(published.length);
    expect(count("top-earning")).toBe(published.filter(isTopEarningGame).length);
    for (const genre of gameCatalogGenres)
      expect(count(genre)).toBe(
        published.filter((game) => gameCatalogGenre(game) === genre).length,
      );
    expect(tab("portrait").textContent).toContain("Playable ads");
    expect(count("portrait")).toBe(
      published.filter((game) => game.orientation === "portrait").length,
    );
    expect(tab("mine")).toBeNull();
    await click(tab("portrait"));
    expect(tiles().sort()).toEqual(
      sortedIds(published.filter((game) => game.orientation === "portrait")),
    );
    expect(tiles()).toContain(portrait.id); // Portrait counts even with playableAd=false.
    await click(tab("platformer"));
    expect(tiles().sort()).toEqual(
      sortedIds(published.filter((game) => gameCatalogGenre(game) === "platformer")),
    );
    await click(tab("top-earning"));
    expect(tiles().sort()).toEqual(sortedIds(published.filter(isTopEarningGame)));
    expect(document.querySelector(".om-game-tag-featured")?.textContent).toContain("Top Earning");
    expect(
      document.querySelector(`[data-game-id="${portrait.id}"] .om-game-tile-meta`)?.textContent,
    ).toContain("1,200");
  });

  it("uses imported catalog genres and intersects them with the selected tag", async () => {
    const arcade = {
      ...railway,
      id: "test-arcade",
      genre: "casual",
      genreId: "arcade",
      tagIds: ["genre-arcade", "platform-wechat"],
    } satisfies GameCardWithMeta;
    const cooking = {
      ...railway,
      id: "test-cooking",
      genre: "casual",
      genreId: "simulation",
      tagIds: ["genre-simulation", "platform-douyin"],
    } satisfies GameCardWithMeta;
    fetchMock.mockImplementation(async (input: string) =>
      new URL(input, location.origin).pathname === gameCatalogPath
        ? Response.json({
            games: [...catalog, arcade, cooking],
            playOrigin: "https://play.example.test",
          })
        : Response.json({}, { status: 404 }),
    );
    await mount();
    expect(count("arcade")).toBe(1);
    expect(count("simulation")).toBe(1);
    const genreCounts = gameCatalogGenres.map(count);
    expect(genreCounts.reduce((sum, value) => sum + value, 0)).toBe(count("all"));
    await click(tab("arcade"));
    expect(tiles()).toEqual([arcade.id]);

    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Game tags"]')!;
    const options = [...select.options];
    const genreTabLabels = gameCatalogGenres.map(
      (id) => tab(id).querySelector("span")!.textContent,
    );
    expect(options.map((option) => option.text)).toContain("WeChat Mini Games");
    expect(
      options.filter((option) => genreTabLabels.includes(option.text)).map((option) => option.text),
    ).toEqual([]);
    await act(async () => {
      select.value = "platform-douyin";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(count("arcade")).toBe(0);
    expect(tiles()).toEqual([]);
    await click(tab("all"));
    expect(count("all")).toBe(1);
    expect(tiles()).toEqual([cooking.id]);
    await enterQuery(arcade.id);
    expect(tiles()).not.toContain(arcade.id);
  });

  it("exposes My games only behind the cloudHostedGames flag", async () => {
    setCloudFeatureOverridesForTest({ gameStudio: true, cloudHostedGames: true });
    await mount();
    expect(count("mine")).toBe(1);
    await click(tab("mine"));
    expect(tiles()).toEqual([draft.id]);
    expect(document.querySelector(".om-game-sort")).toBeNull();
  });

  it("recalls a synonym, shows cross-category recovery, and clears the query without changing the active tab", async () => {
    await mount();
    await enterQuery("鐵路");
    expect(tiles()).toContain(railway.id);
    expect(document.querySelector("[data-fallback-kind]")).toBeNull();
    await click(tab("horror"));
    // Use an exact id to exercise cross-category even when related horror games exist.
    await enterQuery(railway.id);
    expect(document.querySelector('[data-fallback-kind="cross-category"]')).not.toBeNull();
    expect(tiles()).toContain(railway.id);
    await click(document.querySelector<HTMLButtonElement>(".om-game-search-tonal-btn")!);
    expect(tab("all").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector("[data-fallback-kind]")).toBeNull();
    await click(tab("horror"));
    const clear = document.querySelector<HTMLButtonElement>(
      '.om-game-search button[aria-label="Clear"]',
    )!;
    await click(clear);
    expect(search().value).toBe("");
    expect(tab("horror").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector("[data-fallback-kind]")).toBeNull();
    await enterQuery("qxvzlkj-blorf");
    expect(document.querySelector('[data-fallback-kind="popular"]')).not.toBeNull();
    expect(tiles().length).toBeGreaterThan(0);
    const create = document.querySelector<HTMLButtonElement>(
      ".om-game-search-fallback-actions button",
    )!;
    await click(create);
    expect(document.querySelector('[data-testid="game-agent-launch-modal"]')).not.toBeNull();
    expect(
      fetchMock.mock.calls.every(
        ([, init]: unknown[]) => !init || (init as RequestInit).method !== "POST",
      ),
    ).toBe(true);
  });

  it("uses the same game detail URL as a tile click for random published games", async () => {
    await mount();
    await click(tab("horror"));
    vi.spyOn(Math, "random").mockReturnValue(0);
    await click(document.querySelector<HTMLButtonElement>(".om-game-random")!);
    expect(new URLSearchParams(location.search).get("game")).toBe(portrait.id);
    expect(document.querySelector('[data-testid="game-detail-dialog"]')).not.toBeNull();
    expect(
      fetchMock.mock.calls.every(
        ([, init]: unknown[]) => !init || (init as RequestInit).method !== "POST",
      ),
    ).toBe(true);
  });

  it("uses the reference sort labels and sorts the primary matches", async () => {
    await mount();
    const sort = document.querySelector<HTMLSelectElement>(".om-game-sort select")!;
    expect([...sort.options].map((option) => option.text)).toEqual([
      "Default sort",
      "Most played",
      "Newest",
    ]);
    await act(async () => {
      sort.value = "plays";
      sort.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(tiles()[0]).toBe(portrait.id);
    await act(async () => {
      sort.value = "newest";
      sort.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(tiles()[0]).toBe(
      [...published].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0].id,
    );
  });

  it("requests a preview only after focus and removes it on blur", async () => {
    await mount();
    expect(document.querySelector(".om-game-tile video")).toBeNull();
    expect(gamePreviewUrl(portrait.id)).toMatch(
      /^https:\/\/releases\.open-design\.ai\/open-game\/media\/sha256\/[a-f0-9]{64}\.mp4$/,
    );
    expect(gamePreviewUrl("not-a-game")).toBeUndefined();
    const tile = document.querySelector<HTMLButtonElement>(
      `[data-game-id="${portrait.id}"] .om-game-tile-cover`,
    )!;
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => tile.focus());
      expect(document.querySelector(".om-game-tile video")).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(150));
      const video = document.querySelector<HTMLVideoElement>(".om-game-tile video");
      expect(video?.getAttribute("src")).toBe(gamePreviewUrl(portrait.id));
      expect(video?.muted).toBe(true);
      await act(async () => tile.blur());
      expect(document.querySelector(".om-game-tile video")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("matches the OpenGame zh-CN tab labels", async () => {
    await mount("zh-CN");
    expect(tab("all").textContent).toContain("全部游戏");
    expect(tab("top-earning").textContent).toContain("TOP赚钱");
    expect(tab("portrait").textContent).toContain("广告游戏");
    expect(tab("story").textContent).toContain("视觉小说");
    expect(tab("leaderboard").textContent).toBe("排行榜");
  });

  it("places the Leaderboards tab after All games, as in OpenGame, and swaps the masonry for the boards", async () => {
    await mount();
    const ids = [...document.querySelectorAll<HTMLElement>('[role="tab"][data-category]')].map(
      (el) => el.dataset.category,
    );
    expect(ids.slice(0, 3)).toEqual(["all", "leaderboard", "top-earning"]);
    expect(tab("leaderboard").textContent).toBe("Leaderboards");
    expect(tab("leaderboard").querySelector(".om-game-tab-count")).toBeNull();
    expect(tab("leaderboard").hasAttribute("data-featured")).toBe(true);
    expect(
      tab("leaderboard").querySelector('svg[data-remix-icon="bar-chart-fill"]'),
    ).not.toBeNull();
    await click(tab("leaderboard"));
    expect(tab("leaderboard").getAttribute("aria-selected")).toBe("true");
    expect(tiles()).toEqual([]);
    expect(
      [...document.querySelectorAll("[data-leaderboard-id]")].map((el) =>
        el.getAttribute("data-leaderboard-id"),
      ),
    ).toEqual(["market_trends", "opportunities", "monetize", "social", "new"]);
    expect(document.querySelector('[data-board="h5_playable"]')).toBeNull();
    // Searching from the Leaderboards tab goes back to All games, as in OpenGame.
    await enterQuery("railway");
    expect(tab("all").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector(".om-game-boards")).toBeNull();
    expect(tiles()).toContain(railway.id);
    // So does changing the sort.
    await click(tab("leaderboard"));
    const sort = document.querySelector<HTMLSelectElement>(".om-game-sort select")!;
    await act(async () => {
      sort.value = "plays";
      sort.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(tab("all").getAttribute("aria-selected")).toBe("true");
  });

  it("opens a board entry at ?game= and sends Remix and opportunities to the launch modal without POSTing", async () => {
    await mount();
    await click(tab("leaderboard"));
    // A template entry, so the detail stage loads the test play origin rather than a community site.
    const entry = document.querySelector<HTMLButtonElement>(
      '[data-board="market_trends"] .om-game-board-main',
    )!;
    const ranked = [portrait, railway].find((game) =>
      entry.getAttribute("aria-label")!.includes(game.title),
    )!;
    expect(ranked).toBeDefined();
    await click(entry);
    expect(new URLSearchParams(location.search).get("game")).toBe(ranked.id);
    expect(document.querySelector('[data-testid="game-detail-dialog"]')).not.toBeNull();
    await click(
      document.querySelector<HTMLButtonElement>('[aria-label="Back to the game market"]')!,
    );
    expect(new URLSearchParams(location.search).get("game")).toBeNull();

    const remix = document.querySelector<HTMLButtonElement>(
      '[data-board="market_trends"] .om-game-board-action[data-action="remix"]',
    )!;
    await click(remix);
    const modal = () => document.querySelector('[data-testid="game-agent-launch-modal"]');
    expect(modal()).not.toBeNull();
    expect(modal()!.textContent).toContain("Remix official template in a local Agent");
    expect(document.querySelector(".om-game-boards")).not.toBeNull();
    await click(
      document.querySelector<HTMLButtonElement>(
        '[data-testid="game-agent-launch-modal"] button[aria-label="Close"]',
      )!,
    );
    expect(modal()).toBeNull();

    await click(
      document.querySelector<HTMLButtonElement>(
        '[data-board="opportunities"] .om-game-board-action',
      )!,
    );
    expect(modal()).not.toBeNull();
    expect(new URLSearchParams(location.search).get("game")).toBeNull();
    expect(
      fetchMock.mock.calls.every(
        ([, init]: unknown[]) => !init || (init as RequestInit).method !== "POST",
      ),
    ).toBe(true);
  });
});

const baseTemplate = bundledGames[0]!;
const pageOneCards: GameCardWithMeta[] = [
  {
    ...baseTemplate,
    id: "paged-racer-1",
    title: "Paged Racer One",
    genre: "racing",
    genreId: "racing",
    orientation: "portrait",
    tags: ["TOP赚钱"],
    topEarning: true,
    tagIds: ["genre-racing", "platform-wechat"],
    i18n: { "zh-CN": { title: "极速分页 1", description: "第一页赛车" } },
  },
  {
    ...baseTemplate,
    id: "paged-puzzle-2",
    title: "Paged Puzzle Two",
    genre: "casual",
    genreId: "puzzle",
    orientation: "landscape",
    tags: [],
    topEarning: false,
    tagIds: ["genre-puzzle"],
    i18n: { "zh-CN": { title: "益智分页 2", description: "第一页益智" } },
  },
];
const pageTwoCards: GameCardWithMeta[] = [
  {
    ...baseTemplate,
    id: "paged-puzzle-3",
    title: "Paged Puzzle Three",
    genre: "casual",
    genreId: "puzzle",
    orientation: "landscape",
    tags: [],
    topEarning: false,
    tagIds: ["genre-puzzle"],
    i18n: { "zh-CN": { title: "益智分页 3", description: "第二页益智" } },
  },
];
const deepLinkCard: GameCardWithMeta = {
  ...baseTemplate,
  id: "deep-linked-game-99",
  title: "Deep Linked Game 99",
  genre: "arcade",
  genreId: "arcade",
  playUrl: "https://play.example.test/motion-api/games/deep-linked-game-99/play/index.html",
};

const flush = async () => {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

describe("GameStudio server-side gallery pagination", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    setCachedCloudDisklessMode(true);
    setCloudFeatureOverridesForTest({ gameStudio: true, cloudHostedGames: false });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    history.replaceState(null, "", "/");
    setCloudFeatureOverridesForTest(null);
    setCachedCloudDisklessMode(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("fetches single-locale pages, triggers infinite scroll via IntersectionObserver while preserving DOM nodes, and switches categories via server queries", async () => {
    const requestedUrls: URL[] = [];
    const ioCallbacks: Array<{ target: Element; callback: IntersectionObserverCallback }> = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private readonly callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          ioCallbacks.push({ target, callback: this.callback });
        }
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "https://studio.example.test");
        if (url.pathname === "/motion-api/games") {
          requestedUrls.push(url);
          const category = url.searchParams.get("category") ?? "all";
          const offset = Number(url.searchParams.get("offset") ?? "0");
          const counts = { all: 3, "top-earning": 1, portrait: 1, racing: 1, puzzle: 2 };
          if (category === "puzzle") {
            return Response.json({
              schemaVersion: 1,
              playOrigin: "https://play.example.test",
              publicationId: "pub-v1",
              counts,
              availableTags: ["platform-wechat"],
              total: 2,
              offset: 0,
              limit: 24,
              nextOffset: null,
              games: [pageOneCards[1], pageTwoCards[0]],
            });
          }
          return Response.json({
            schemaVersion: 1,
            playOrigin: "https://play.example.test",
            publicationId: "pub-v1",
            counts,
            availableTags: ["platform-wechat"],
            total: 3,
            offset,
            limit: 24,
            nextOffset: offset === 0 ? 24 : null,
            games: offset === 0 ? pageOneCards : pageTwoCards,
          });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} />
        </I18nProvider>,
      );
    });
    await flush();

    // First request asks for page 0 in zh-CN with explicit limit=24.
    expect(requestedUrls[0]?.searchParams.get("category")).toBe("all");
    expect(requestedUrls[0]?.searchParams.get("locale")).toBe("zh-CN");
    expect(requestedUrls[0]?.searchParams.get("limit")).toBe("24");
    expect(requestedUrls[0]?.searchParams.get("offset")).toBe("0");

    // Full category count includes server count + community count immediately on page 0.
    const communityPublishedCount = communityGames.filter((g) => g.status === "published").length;
    const allCount = Number(
      document.querySelector('[role="tab"][data-category="all"] .om-game-tab-count')?.textContent,
    );
    expect(allCount).toBe(3 + communityPublishedCount);

    const firstCardNode = document.querySelector<HTMLElement>('[data-game-id="paged-racer-1"]');
    expect(firstCardNode).not.toBeNull();
    expect(document.querySelector('[data-game-id="paged-puzzle-3"]')).toBeNull();

    // Trigger infinite scroll sentinel via IntersectionObserver and assert page-1 DOM node identity is preserved.
    const sentinel = document.querySelector<HTMLElement>(".om-game-load-more-sentinel")!;
    expect(sentinel).not.toBeNull();
    const sentinelObserver = ioCallbacks.find((entry) => entry.target === sentinel);
    expect(sentinelObserver).toBeDefined();
    await act(async () => {
      sentinelObserver!.callback(
        [{ isIntersecting: true, target: sentinel } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
    await flush();

    expect(requestedUrls.some((url) => url.searchParams.get("offset") === "24")).toBe(true);
    expect(document.querySelector('[data-game-id="paged-racer-1"]')).toBe(firstCardNode);
    expect(document.querySelector('[data-game-id="paged-puzzle-3"]')).not.toBeNull();
    expect(document.querySelector(".om-game-load-more-btn")).toBeNull();

    // Switching category sends server query for that category at offset=0.
    const puzzleTab = document.querySelector<HTMLButtonElement>(
      '[role="tab"][data-category="puzzle"]',
    )!;
    await act(async () => puzzleTab.click());
    await flush();

    expect(
      requestedUrls.some(
        (url) =>
          url.searchParams.get("category") === "puzzle" &&
          url.searchParams.get("locale") === "zh-CN" &&
          url.searchParams.get("offset") === "0",
      ),
    ).toBe(true);
  });

  it("restarts cleanly from offset=0 if publicationId changes mid-scroll and supports ?game= deep-link lookup", async () => {
    const requestedUrls: URL[] = [];
    let releaseSwitched = false;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "https://studio.example.test");
        requestedUrls.push(url);
        if (url.pathname === "/motion-api/games/deep-linked-game-99") {
          return Response.json({ game: deepLinkCard, playOrigin: "https://play.example.test" });
        }
        if (url.pathname === "/motion-api/games") {
          const offset = Number(url.searchParams.get("offset") ?? "0");
          if (offset === 24 && !releaseSwitched) {
            releaseSwitched = true;
            return Response.json({
              schemaVersion: 1,
              playOrigin: "https://play.example.test",
              publicationId: "pub-v2",
              counts: { all: 1 },
              availableTags: [],
              total: 1,
              offset: 24,
              limit: 24,
              nextOffset: null,
              games: pageTwoCards,
            });
          }
          return Response.json({
            schemaVersion: 1,
            playOrigin: "https://play.example.test",
            publicationId: releaseSwitched ? "pub-v2" : "pub-v1",
            counts: { all: 3 },
            availableTags: [],
            total: 3,
            offset: 0,
            limit: 24,
            nextOffset: releaseSwitched ? null : 24,
            games: releaseSwitched ? pageTwoCards : pageOneCards,
          });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    history.replaceState(null, "", "/?game=deep-linked-game-99");
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} />
        </I18nProvider>,
      );
    });
    await flush();

    // Deep-linked game not present on page 0 is fetched directly via GET /motion-api/games/:id.
    expect(
      requestedUrls.some((url) => url.pathname === "/motion-api/games/deep-linked-game-99"),
    ).toBe(true);
    expect(document.querySelector('iframe[title="Deep Linked Game 99"]')).not.toBeNull();

    // Close modal and click Load more -> publicationId changes from pub-v1 to pub-v2 -> restarts from offset=0.
    const closeBtn = document.querySelector<HTMLButtonElement>(
      '.om-game-project-head [aria-label="Close"]',
    );
    if (closeBtn) {
      await act(async () => closeBtn.click());
    }
    const loadMoreBtn = document.querySelector<HTMLButtonElement>(".om-game-load-more-btn")!;
    await act(async () => loadMoreBtn.click());
    await flush();

    const offsets = requestedUrls
      .filter((url) => url.pathname === "/motion-api/games")
      .map((url) => url.searchParams.get("offset"));
    expect(offsets).toEqual(["0", "24", "0"]);
    expect(document.querySelector('[data-game-id="paged-puzzle-3"]')).not.toBeNull();
  });

  it("loads and renders live server games when switching from the paged gallery to Leaderboards", async () => {
    const requestedUrls: URL[] = [];
    const liveTopGame: GameCardWithMeta = {
      ...baseTemplate,
      id: "prism-live-leaderboard-hit",
      title: "Prism Live Leaderboard Hit",
      genre: "arcade",
      genreId: "arcade",
      plays: 999999,
      createdAt: "2026-12-08T00:00:00Z",
    };
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "https://studio.example.test");
        if (url.pathname === "/motion-api/games") {
          requestedUrls.push(url);
          const sort = url.searchParams.get("sort");
          if (sort === "plays" && url.searchParams.get("limit") === "100") {
            return Response.json({
              schemaVersion: 1,
              playOrigin: "https://play.example.test",
              publicationId: "pub-v1",
              counts: { all: 3, arcade: 1 },
              availableTags: [],
              total: 3,
              offset: 0,
              limit: 100,
              nextOffset: null,
              games: [liveTopGame, ...pageOneCards],
            });
          }
          return Response.json({
            schemaVersion: 1,
            playOrigin: "https://play.example.test",
            publicationId: "pub-v1",
            counts: { all: 3, arcade: 1 },
            availableTags: [],
            total: 3,
            offset: 0,
            limit: 24,
            nextOffset: 24,
            games: pageOneCards,
          });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} />
        </I18nProvider>,
      );
    });
    await flush();

    const leaderboardTab = document.querySelector<HTMLButtonElement>(
      '[role="tab"][data-category="leaderboard"]',
    )!;
    expect(leaderboardTab).not.toBeNull();
    await act(async () => leaderboardTab.click());
    await flush();

    expect(
      requestedUrls.some(
        (url) =>
          url.searchParams.get("category") === "all" &&
          url.searchParams.get("sort") === "plays" &&
          url.searchParams.get("limit") === "100",
      ),
    ).toBe(true);
    expect(document.querySelector(".om-game-boards")?.textContent).toContain(
      "Prism Live Leaderboard Hit",
    );
  });

  it("still loads live server leaderboard games when switching to Leaderboards before page 0 finishes", async () => {
    const requestedUrls: URL[] = [];
    const pendingFirstPage = Promise.withResolvers<Response>();
    const liveTopGame: GameCardWithMeta = {
      ...baseTemplate,
      id: "prism-pending-leaderboard-hit",
      title: "Prism Pending Leaderboard Hit",
      genre: "arcade",
      genreId: "arcade",
      plays: 888888,
      createdAt: "2026-12-08T00:00:00Z",
    };
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "https://studio.example.test");
        if (url.pathname === "/motion-api/games") {
          requestedUrls.push(url);
          if (url.searchParams.get("sort") === "plays" && url.searchParams.get("limit") === "100") {
            return Response.json({
              schemaVersion: 1,
              playOrigin: "https://play.example.test",
              publicationId: "pub-v1",
              counts: { all: 1, arcade: 1 },
              availableTags: [],
              total: 1,
              offset: 0,
              limit: 100,
              nextOffset: null,
              games: [liveTopGame],
            });
          }
          return pendingFirstPage.promise;
        }
        return Response.json({}, { status: 404 });
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} />
        </I18nProvider>,
      );
    });

    // Click Leaderboards immediately while page 0 is still in-flight (aborted on tab switch).
    const leaderboardTab = document.querySelector<HTMLButtonElement>(
      '[role="tab"][data-category="leaderboard"]',
    )!;
    expect(leaderboardTab).not.toBeNull();
    await act(async () => leaderboardTab.click());
    await flush();

    expect(
      requestedUrls.some(
        (url) =>
          url.searchParams.get("category") === "all" &&
          url.searchParams.get("sort") === "plays" &&
          url.searchParams.get("limit") === "100",
      ),
    ).toBe(true);
    expect(document.querySelector(".om-game-boards")?.textContent).toContain(
      "Prism Pending Leaderboard Hit",
    );
  });

  it("keeps Remix available for un-enriched single-file list cards and resolves their digest on detail open", async () => {
    const requestedUrls: URL[] = [];
    const digest = "a".repeat(64);
    const unenrichedListCard: GameCardWithMeta = {
      ...baseTemplate,
      id: "single-file-tail-card",
      title: "Single File Tail Card",
      genre: "arcade",
      genreId: "arcade",
      playUrl:
        "https://play.example.test/motion-api/games/single-file-tail-card/play/v/" +
        "b".repeat(64) +
        "/index.html",
      bundleUrl: undefined,
      bundleSha256: undefined,
      bundleBytes: undefined,
    };
    const enrichedDetailCard: GameCardWithMeta = {
      ...unenrichedListCard,
      bundleUrl: `https://studio.example.test/motion-api/games/single-file-tail-card/bundles/${digest}.zip`,
      bundleSha256: digest,
      bundleBytes: 2048,
    };

    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "https://studio.example.test");
        requestedUrls.push(url);
        if (url.pathname === "/motion-api/games/single-file-tail-card") {
          return Response.json({
            game: enrichedDetailCard,
            playOrigin: "https://play.example.test",
          });
        }
        if (url.pathname === "/motion-api/games") {
          return Response.json({
            schemaVersion: 1,
            playOrigin: "https://play.example.test",
            publicationId: "pub-v1",
            counts: { all: 1, arcade: 1 },
            availableTags: [],
            total: 1,
            offset: 0,
            limit: 24,
            nextOffset: null,
            games: [unenrichedListCard],
          });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} />
        </I18nProvider>,
      );
    });
    await flush();

    const tileButton = document.querySelector<HTMLButtonElement>(
      '[data-game-id="single-file-tail-card"] .om-game-tile-cover',
    )!;
    expect(tileButton).not.toBeNull();
    await act(async () => tileButton.click());
    await flush();

    // Opening the un-enriched card fetches GET /motion-api/games/:id and exposes Remix with the detail card.
    expect(
      requestedUrls.some((url) => url.pathname === "/motion-api/games/single-file-tail-card"),
    ).toBe(true);
    const remixBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="game-detail-remix-btn"]',
    );
    expect(remixBtn).not.toBeNull();
    await act(async () => remixBtn!.click());
    await flush();

    expect(document.body.textContent).toContain("Remix official template");
    expect(document.body.textContent).toContain("single-file-tail-card");
  });
});

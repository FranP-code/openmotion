// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { gameCatalogPath } from "../../../shared/game-contract";
import { usePagedGameMarket } from "./usePagedGameMarket";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Market({
  attempt,
  onPlayOrigin,
}: {
  attempt: number;
  onPlayOrigin: (origin: string | null | undefined) => void;
}) {
  const scrollRoot = useRef<HTMLDivElement>(null);
  usePagedGameMarket({
    enabled: true,
    category: "leaderboard",
    tag: "",
    query: "",
    sort: "relevance",
    locale: "en",
    t: (text) => text,
    games: [],
    openId: null,
    scrollRoot,
    onPlayOrigin,
    reloadAttempt: attempt,
  });
  return <div ref={scrollRoot} />;
}

it("requests the leaderboard again on a play-origin retry", async () => {
  const origin = "https://play.example.test";
  let requests = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      if (String(input).split("?")[0] !== gameCatalogPath) {
        return Promise.resolve(Response.json({}, { status: 404 }));
      }
      requests += 1;
      return Promise.resolve(
        Response.json(requests === 1 ? { games: [] } : { games: [], playOrigin: origin }),
      );
    }),
  );
  const onPlayOrigin = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  try {
    await act(async () => root.render(<Market attempt={0} onPlayOrigin={onPlayOrigin} />));
    await settle();
    expect(requests).toBe(1);
    expect(onPlayOrigin).not.toHaveBeenCalled();

    await act(async () => root.render(<Market attempt={1} onPlayOrigin={onPlayOrigin} />));
    await settle();
    expect(requests).toBe(2);
    expect(onPlayOrigin).toHaveBeenCalledExactlyOnceWith(origin);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

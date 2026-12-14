// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { createFakeHost } from "@opendesignai/contracts/testing";
import { ShellProvider } from "@opendesignai/shell-sdk/react";
import { gameCatalogPath } from "../../../shared/game-contract";
import { MOTION_RUNTIME_CONFIG_ROUTE } from "../../../shared/spa-routes";
import { I18nProvider } from "@/shell/i18n";
import template from "../../../templates/games/sort-stack/game.json";
import { loadGameStudio } from "../game";
import { connectHostRuntime } from "./hostRuntime";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const titleHost = createFakeHost({ product: "motion" });

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it.each([
  "descriptor",
  "older catalog",
  "versioned catalog",
  "versioned descriptor first",
  "wrong URL origin",
  "same host",
  "retry",
] as const)(
  "handles the %s origin on a mounted cloud game deep link",
  async (source) => {
    const { default: GameStudio } = await loadGameStudio();
    const descriptor = Promise.withResolvers<Response>();
    const catalog = Promise.withResolvers<Response>();
    const origin = "https://play.example.test";
    const versionedUrl = `${origin}/motion-api/games/${template.id}/play/v/${"a".repeat(64)}/index.html`;
    const versioned = source === "versioned catalog" || source === "versioned descriptor first";
    const catalogResponse = (playOrigin: string) =>
      Response.json({
        games: [
          {
            ...template,
            source: "template",
            playUrl: versioned
              ? versionedUrl
              : source === "wrong URL origin"
                ? `https://unrelated.example.test/motion-api/games/${template.id}/play/index.html`
                : `/game-media/${template.id}/index.html`,
          },
        ],
        playOrigin,
      });
    let descriptorRequests = 0;
    let catalogRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        if (String(input) === MOTION_RUNTIME_CONFIG_ROUTE) {
          return descriptorRequests++ === 0
            ? descriptor.promise
            : Promise.resolve(Response.json({ gamePlayOrigin: origin }));
        }
        if (String(input).split("?")[0] === gameCatalogPath) {
          return catalogRequests++ === 0
            ? catalog.promise
            : Promise.resolve(catalogResponse(origin));
        }
        return Promise.resolve(Response.json({}, { status: 404 }));
      }),
    );
    const { env } = titleHost.context();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const disconnectRuntime = connectHostRuntime({ ...env, features: { diskless: true } }, true);
    try {
      await act(async () => {
        root.render(
          <ShellProvider context={titleHost.context()}>
            <I18nProvider initialLocale="en">
              <div data-motion-studio="">
                <GameStudio requestedGameId={template.id} />
              </div>
            </I18nProvider>
          </ShellProvider>,
        );
      });
      await flush();
      expect(document.querySelector('[data-testid="game-detail-dialog"]')).not.toBeNull();
      expect(document.querySelector(".om-game-stage iframe")).toBeNull();

      descriptor.resolve(
        source === "retry"
          ? new Response(null, { status: 503 })
          : Response.json({
              gamePlayOrigin:
                source === "descriptor" || source === "versioned descriptor first"
                  ? origin
                  : source === "same host"
                    ? location.origin
                    : undefined,
            }),
      );
      if (source === "descriptor" || source === "versioned descriptor first") {
        await flush();
        // The runtime descriptor alone must not launch a guessed static path.
        expect(document.querySelector(".om-game-stage iframe")).toBeNull();
      }
      catalog.resolve(
        source === "retry"
          ? new Response(null, { status: 503 })
          : catalogResponse(
              source === "same host" || source === "descriptor" ? location.origin : origin,
            ),
      );
      await flush();
      if (source === "retry") {
        expect(document.querySelector(".om-game-stage iframe")).toBeNull();
        expect(document.querySelector(".om-game-stage")?.textContent).toContain(
          "This game could not be loaded.",
        );
        await act(async () => {
          document.querySelector<HTMLButtonElement>('button[aria-label="Reload game"]')?.click();
        });
        await flush();
        expect(catalogRequests).toBe(2);
        expect(descriptorRequests).toBe(2);
      }
      expect(document.querySelector<HTMLIFrameElement>(".om-game-stage iframe")?.src).toBe(
        source === "same host"
          ? undefined
          : versioned
            ? versionedUrl
            : `${origin}/games/${template.id}/index.html`,
      );
      if (source === "same host") {
        expect(document.querySelector(".om-game-stage")?.textContent).toContain(
          "This game could not be loaded.",
        );
      }
    } finally {
      descriptor.resolve(Response.json({}));
      catalog.resolve(Response.json({ games: [] }));
      await act(async () => root.unmount());
      host.remove();
      history.replaceState(null, "", "/");
      disconnectRuntime();
      vi.unstubAllGlobals();
    }
  },
  20_000,
);

import { assertContractResponse } from "./openapi-assertions.ts";
import { documentedRoutes, serializeMotionOpenApi } from "../../src/openapi/document.ts";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MOTION_RUNTIME_CONFIG_ROUTE } from "../../shared/spa-routes.ts";
import type { StoragePort } from "../../src/contracts/storage.ts";
import type { Database } from "../../src/db/client.ts";
import {
  createApiApp,
  type ApiEventBusPort,
  type ApiQueuesPort,
} from "../../src/entrypoints/api.ts";
import { parseConfig } from "../../src/infra/config.ts";

const runtimeRoot = fileURLToPath(new URL("../../", import.meta.url));

function createApp(previewOrigin?: string, root = runtimeRoot, gamePlayOrigin?: string) {
  const config = parseConfig({
    NODE_ENV: "test",
    WORKER_ROLE: "api",
    AUTH_MODE: "dev",
    MODEL_GATEWAY_MODE: "mock",
    APP_PUBLIC_ORIGIN: "https://motion.example.test",
    PREVIEW_PUBLIC_ORIGIN: previewOrigin,
    GAME_PLAY_PUBLIC_ORIGIN: gamePlayOrigin,
    DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/openmotion",
    REDIS_URL: "redis://127.0.0.1:6379",
  });
  const eventBus = {
    publish: async () => {},
    subscribe: () => () => {},
    checkHealth: async () => true,
  } as unknown as ApiEventBusPort;
  return createApiApp({
    config,
    db: {} as unknown as Database,
    storage: {} as unknown as StoragePort,
    queues: {} as unknown as ApiQueuesPort,
    eventBus,
    runtimeRoot: root,
    disableWelcomeBootstrap: true,
  }).app;
}

describe("Studio runtime descriptor", () => {
  for (const [setting, previewOrigin, expected] of [
    ["no preview host", undefined, null],
    ["a preview host equal to the application host", "https://motion.example.test", null],
    ["an isolated preview host", "https://preview.example.test", "https://preview.example.test"],
  ] as const) {
    it(`reports the preview origin with ${setting}`, async () => {
      const app = createApp(previewOrigin);
      const bodies: string[] = [];
      for (const route of ["/__hyperframes_config", MOTION_RUNTIME_CONFIG_ROUTE]) {
        for (const query of ["", "?projectId=11111111-1111-4111-8111-111111111111"]) {
          const response = await app.request(route + query);
          assert.equal(response.status, 200, route);
          await assertContractResponse("GET", route, response);
          assert.match(response.headers.get("content-type") ?? "", /^application\/json/, route);
          const text = await response.text();
          const body = JSON.parse(text) as {
            diskless?: unknown;
            mode?: unknown;
            previewOrigin?: unknown;
          };
          assert.equal(body.diskless, true, route);
          assert.equal(body.mode, "cloud-diskless", route);
          assert.equal(body.previewOrigin, expected, route);
          assert.equal("gamePlayOrigin" in body && body.gamePlayOrigin, null, route);
          bodies.push(text);
        }
      }
      assert.equal(bodies[2], bodies[0]);
      assert.equal(bodies[3], bodies[1]);
      assert.notEqual(bodies[1], bodies[0]);
    });
  }

  it("serves the descriptor under the Motion API path", () => {
    assert.match(MOTION_RUNTIME_CONFIG_ROUTE, /^\/api\/motion\/[^/]+$/);
  });

  it("returns the same project-scoped descriptor through the gateway route", async () => {
    const app = createApp("https://preview.example.test");
    const query = "?projectId=project-test";
    const standalone = await app.request("/__hyperframes_config" + query);
    const hosted = await app.request(MOTION_RUNTIME_CONFIG_ROUTE + query);
    assert.equal(hosted.status, 200);
    const descriptor = await hosted.json();
    assert.deepEqual(descriptor, await standalone.json());
    assert.equal(descriptor.projectDir, "/virtual/project-test");
  });

  it("reports the same isolated game play origin in the descriptor and standalone document", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "om-game-play-hints-"));
    try {
      await mkdir(path.join(root, "studio/build"), { recursive: true });
      await writeFile(path.join(root, "studio/build/index.html"), "<html><head></head></html>");
      const playOrigin = "https://play.example.net";
      const app = createApp(undefined, root, playOrigin);
      for (const route of ["/__hyperframes_config", MOTION_RUNTIME_CONFIG_ROUTE]) {
        assert.equal((await (await app.request(route)).json()).gamePlayOrigin, playOrigin, route);
      }
      const response = await app.request("/studios/game");
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("location"), null);
      const html = await response.text();
      assert.ok(html.includes(`<meta name="openmotion-game-play-origin" content="${playOrigin}">`));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("sends the document hints a hosting page has to reproduce", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "om-runtime-hints-"));
    try {
      await mkdir(path.join(root, "studio/build"), { recursive: true });
      await writeFile(
        path.join(root, "studio/build/index.html"),
        "<!doctype html><html><head></head><body></body></html>",
      );
      for (const [previewOrigin, isolated] of [
        [undefined, false],
        ["https://motion.example.test", false],
        ["https://preview.example.test", true],
      ] as const) {
        const response = await createApp(previewOrigin, root).request("/explore");
        const html = await response.text();
        assert.match(
          html,
          /<link rel="preconnect" href="https:\/\/r\.open-design\.ai" crossorigin>/,
        );
        assert.equal(
          html.includes('<link rel="preconnect" href="https://preview.example.test" crossorigin>'),
          isolated,
        );
        assert.equal(response.headers.get("origin-agent-cluster"), isolated ? "?1" : null);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

it("keeps the versioned HTTP contract deterministic and tied to actual Hono registrations", () => {
  const snapshot = readFileSync(
    new URL("../../openapi/motion.openapi.json", import.meta.url),
    "utf8",
  );
  assert.equal(snapshot, serializeMotionOpenApi());
  assert.equal(snapshot, serializeMotionOpenApi());
  assert.equal(documentedRoutes.length, 20);
  const registered = createApp().routes;
  for (const { method, honoPath, operation } of documentedRoutes) {
    // Hono dispatches implicit HEAD through GET; real response semantics are verified separately.
    const routeMethod = method === "head" ? "GET" : method.toUpperCase();
    assert.ok(
      registered.some((route) => route.method === routeMethod && route.path === honoPath),
      operation.operationId + " is not mounted at " + honoPath,
    );
  }
});

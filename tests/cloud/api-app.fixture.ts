import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { InMemoryStorage, InMemoryEventBus } from "./api-test-storage.fixture.ts";
import { ApiTestPgClient } from "./api-test-pg.fixture.ts";
import { InMemoryAuthCache, InMemoryAuthStore } from "../../src/auth/index.ts";
import type { AuthContext } from "../../src/contracts/auth.ts";
import { CloudError } from "../../src/contracts/errors.ts";
import type { Database } from "../../src/db/client.ts";
import * as schema from "../../src/db/schema/index.ts";
import {
  createApiApp,
  type ApiQueuesPort,
  type CreateApiAppDeps,
} from "../../src/entrypoints/api.ts";
import { parseConfig, type AppConfig } from "../../src/infra/config.ts";
import { createLogger } from "../../src/infra/logger.ts";
import { InMemoryMcpSessionStore } from "../../src/mcp/index.ts";
import { MockModelGateway } from "../../src/services/mock-model-adapter.ts";
import type { WelcomeBootstrapService } from "../../src/services/welcome-bootstrap.ts";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SILENT_LOGGER = createLogger({ level: "error" });

function createFakeQueues(): {
  queues: ApiQueuesPort;
  enqueued: Array<{ queue: string; payload: unknown }>;
} {
  const enqueued: Array<{ queue: string; payload: unknown }> = [];
  const fakeQueue = {
    async getJob() {
      return null;
    },
  };
  const queues = {
    renderExport: fakeQueue as unknown as ApiQueuesPort["renderExport"],
    async enqueueMediaIngest(payload: unknown) {
      enqueued.push({ queue: "media-ingest", payload });
      return { id: randomUUID() } as never;
    },
    async enqueueMediaGenerate(_name: string, payload: unknown) {
      enqueued.push({ queue: "media-generate", payload });
      return { id: randomUUID() } as never;
    },
    async enqueueRenderExport(payload: unknown) {
      enqueued.push({ queue: "render-export", payload });
      return { id: randomUUID() } as never;
    },
  } as unknown as ApiQueuesPort;
  return { queues, enqueued };
}

export function makeConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return parseConfig({
    NODE_ENV: "test",
    WORKER_ROLE: "api",
    APP_PUBLIC_ORIGIN: "https://motion.example.test",
    AUTH_MODE: "dev",
    DEV_PAT: "om_pat_devlocal_123456789012345678901234",
    OIDC_ISSUER: "https://idp.example.test",
    OIDC_CLIENT_ID: "openmotion-cloud-client",
    OIDC_CLIENT_SECRET: "ephemeral-test-client-secret",
    SESSION_SECRET: "0".repeat(32),
    MODEL_GATEWAY_MODE: "mock",
    DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/openmotion",
    REDIS_URL: "redis://127.0.0.1:6379",
    ...overrides,
  });
}

export function createApiFixture(
  overrides: {
    config?: Record<string, string | undefined>;
    deps?: Partial<CreateApiAppDeps>;
  } = {},
) {
  const config = makeConfig(overrides.config);
  const pgClient = new ApiTestPgClient();
  const db = drizzle({ client: pgClient as never, schema }) as unknown as Database;
  const storage = new InMemoryStorage();
  const eventBus = new InMemoryEventBus();
  const { queues, enqueued } = createFakeQueues();
  const authStore = new InMemoryAuthStore();
  const authCache = new InMemoryAuthCache();
  const gateway = new MockModelGateway();
  const mcpSessionStore = new InMemoryMcpSessionStore();

  pgClient.seed("workspaces", {
    id: config.DEV_WORKSPACE_ID,
    slug: "dev-workspace",
    name: "Local Dev Workspace",
    owner_user_id: config.DEV_USER_ID,
    active_project_id: null,
    default_models: {},
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  const welcomeCalls: string[] = [];
  let welcomeThrowNotFound = false;
  const fakeWelcomeBootstrap = {
    async ensureWelcomeProject(auth: AuthContext) {
      welcomeCalls.push(auth.workspaceId);
      if (welcomeThrowNotFound) {
        throw new CloudError("NOT_FOUND", "Welcome template not synced", {
          status: 404,
          applied: false,
        });
      }
      return { created: false, projectId: "00000000-0000-4000-8000-000000000099" };
    },
  } as unknown as WelcomeBootstrapService;

  const { app, services } = createApiApp({
    config,
    db,
    storage,
    queues,
    eventBus,
    authStore,
    authCache,
    gateway,
    mcpSessionStore,
    welcomeBootstrap: fakeWelcomeBootstrap,
    logger: SILENT_LOGGER,
    runtimeRoot: REPO_ROOT,
    ...overrides.deps,
  });

  return {
    app,
    services,
    db,
    queues,
    gateway,
    config,
    pgClient,
    storage,
    eventBus,
    enqueued,
    authStore,
    authCache,
    welcomeCalls,
    setWelcomeThrowNotFound(value: boolean) {
      welcomeThrowNotFound = value;
    },
  };
}

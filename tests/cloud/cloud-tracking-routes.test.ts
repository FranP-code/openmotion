import crypto from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { createCloudTracking } from "../../src/cloud-tracking.ts";
import {
  createApiApp,
  type ApiEventBusPort,
  type ApiQueuesPort,
} from "../../src/entrypoints/api.ts";
import { McpToolDispatcher } from "../../src/mcp/tool-dispatcher.ts";
import type { AuthContext } from "../../src/contracts/auth.ts";
import type { AuthStore } from "../../src/auth/store.ts";
import { createBrowserSession } from "../../src/auth/session.ts";
import type { StoragePort } from "../../src/contracts/storage.ts";
import type { Database } from "../../src/db/client.ts";
import { parseConfig } from "../../src/infra/config.ts";

const VALID_TOKEN = "phc_testToken1234567890";
const TEST_RUN_UUID = "33333333-3333-4333-8333-333333333333";
const BASE_ENV: NodeJS.ProcessEnv = {
  OPENMOTION_TRACKING_ENABLED: "1",
  OPENMOTION_POSTHOG_TOKEN: VALID_TOKEN,
  OPENMOTION_POSTHOG_HOST: "https://us.i.posthog.com",
  OPENMOTION_TRACKING_ENV: "test",
  OPENMOTION_TRACKING_TEST_RUN_ID: TEST_RUN_UUID,
};

function makePacket(event: string, properties: Record<string, unknown> = {}) {
  return {
    event,
    event_id: crypto.randomUUID(),
    occurred_at: new Date().toISOString(),
    entrypoint: "studio",
    device_timezone: "Asia/Shanghai",
    utc_offset_minutes: 480,
    properties,
  };
}

function createMockSinks() {
  const posthogEvents: Array<{
    event: string;
    uuid: string;
    timestamp: string;
    properties: Record<string, unknown>;
  }> = [];
  const tracertEvents: Array<{
    id: string;
    event: string;
    timestamp?: string;
    identity: { user_id: string | null; anonymous_id: string | null };
    context: { environment: string; app_version: string };
    properties: Record<string, unknown>;
  }> = [];

  const posthogFetch: typeof fetch = async (_input, init) => {
    const parsed = JSON.parse(String(init?.body ?? "{}")) as {
      batch?: Array<{
        event: string;
        uuid: string;
        timestamp: string;
        properties: Record<string, unknown>;
      }>;
    };
    for (const item of parsed.batch ?? []) {
      posthogEvents.push(item);
    }
    return new Response(JSON.stringify({ status: 1 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  let tracertSeq = 0;
  const tracertFetch: typeof fetch = async (_input, init) => {
    tracertSeq += 1;
    const parsed = JSON.parse(String(init?.body ?? "{}")) as {
      batch: Array<{
        id: string;
        event: string;
        timestamp?: string;
        identity: { user_id: string | null; anonymous_id: string | null };
        context: { environment: string; app_version: string };
        properties: Record<string, unknown>;
      }>;
    };
    for (const item of parsed.batch ?? []) {
      tracertEvents.push(item);
    }
    return new Response(
      JSON.stringify({
        schema_version: 1,
        request_id: `req-${tracertSeq}`,
        results: (parsed.batch ?? []).map((ev, index) => ({
          index,
          id: ev.id,
          status: "accepted",
        })),
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  return { posthogEvents, tracertEvents, posthogFetch, tracertFetch };
}

test("POST /motion-api/tracking stays guest-accessible and maps distinct PostHog distinct_id, device_id, amr_user_id, and channel=cloud_web", async () => {
  const sinks = createMockSinks();
  const baseEnv: NodeJS.ProcessEnv = {
    NODE_ENV: "development",
    WORKER_ROLE: "api",
    AUTH_MODE: "oidc",
    OIDC_ISSUER: "https://auth.example.com",
    OIDC_CLIENT_ID: "openmotion-web",
    SESSION_SECRET: "s".repeat(40),
    MODEL_GATEWAY_MODE: "mock",
    DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/openmotion",
    REDIS_URL: "redis://127.0.0.1:6379",
    S3_ENDPOINT: "http://127.0.0.1:9000",
    S3_BUCKET: "openmotion",
  };

  const sessionMap = new Map<
    string,
    { id: string; userId: string; workspaceId: string; csrfTokenHash: string; expiresAt: Date }
  >();
  const mockAuthStore = {
    async createSession(input: {
      userId: string;
      workspaceId: string;
      tokenHash: string;
      csrfTokenHash: string;
      expiresAt: Date;
    }) {
      const row = { id: crypto.randomUUID(), ...input };
      sessionMap.set(input.tokenHash, row);
      return row;
    },
    async findActiveSessionByTokenHash(tokenHash: string) {
      return sessionMap.get(tokenHash) ?? null;
    },
    async touchSession() {},
    async findMembership(workspaceId: string, userId: string) {
      return {
        role: "owner" as const,
        user: {
          id: userId,
          oidcSub: "sub-alice",
          appUserId: "amr_user_alice_00000001",
          email: "alice@example.com",
          displayName: "Alice",
          avatarUrl: null,
        },
        workspace: {
          id: workspaceId,
          externalWorkspaceId: "ext-ws-alice",
          name: "Alice WS",
        },
      };
    },
  } as unknown as AuthStore;

  const aliceSession = await createBrowserSession(mockAuthStore, {
    userId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
  });

  const api = createApiApp({
    config: parseConfig(baseEnv),
    db: {} as unknown as Database,
    storage: {} as unknown as StoragePort,
    queues: {} as unknown as ApiQueuesPort,
    eventBus: {
      publish: async () => {},
      subscribe: () => () => {},
      checkHealth: async () => true,
    } as unknown as ApiEventBusPort,
    authStore: mockAuthStore,
    trackingEnv: BASE_ENV,
    trackingOptions: { posthogFetch: sinks.posthogFetch },
    disableWelcomeBootstrap: true,
  });

  const guestEv = makePacket("ui_click", {
    page_name: "explore",
    area: "header",
    element: "sign_in",
  });
  const guestRes = await api.app.request("/motion-api/tracking", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify({ events: [guestEv], device_id: "browser-guest-device-001" }),
  });
  assert.equal(guestRes.status, 202);

  // Invalid/expired cookie must STILL succeed (never 401) and fall back to browser device_id.
  const expiredCookieEv = makePacket("ui_click", {
    page_name: "explore",
    area: "header",
    element: "open_pricing",
  });
  const expiredRes = await api.app.request("/motion-api/tracking", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      cookie: "om_session=revoked_or_expired_session_token_value",
    },
    body: JSON.stringify({ events: [expiredCookieEv], device_id: "browser-guest-device-002" }),
  });
  assert.equal(expiredRes.status, 202);

  // Signed-in session cookie resolves canonical amr_user_id for distinct_id while keeping browser device_id.
  const signedInEv = makePacket("ui_click", {
    page_name: "studio",
    area: "header",
    element: "export",
  });
  const signedInRes = await api.app.request("/motion-api/tracking", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      cookie: `om_session=${encodeURIComponent(aliceSession.token)}`,
    },
    body: JSON.stringify({ events: [signedInEv], device_id: "browser-alice-device-003" }),
  });
  assert.equal(signedInRes.status, 202);

  const nativeEvent = makePacket("desktop_crash_event", {
    shell_version: "0.2.2-test.17",
    release_channel: "test",
    crash_kind: "renderer_gone",
  });
  const postNative = (site: string, extra: Record<string, string> = {}) =>
    api.app.request("/motion-api/tracking", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": site,
        "user-agent": "Chrome/128.0 Electron/39.1.0",
        ...extra,
      },
      body: JSON.stringify({
        events: [nativeEvent],
        client_type: "desktop",
        device_id: "browser-native-device-004",
      }),
    });
  assert.equal((await postNative("cross-site")).status, 403);
  assert.equal(
    (await postNative("same-origin", { origin: "https://other.example.com" })).status,
    403,
  );
  const nativeRes = await postNative("same-origin");
  assert.equal(nativeRes.status, 202);
  assert.deepEqual(await nativeRes.json(), {
    ok: true,
    accepted: true,
    acceptedCount: 1,
    nativeAcceptedEventIds: [nativeEvent.event_id],
  });
  const nativeReplayRes = await postNative("same-origin");
  assert.deepEqual(await nativeReplayRes.json(), {
    ok: true,
    accepted: false,
    acceptedCount: 0,
    nativeAcceptedEventIds: [nativeEvent.event_id],
  });

  // Diagnostics endpoint allows same-origin guest browser telemetry (202) without 401 noise,
  // while rejecting unauthenticated cross-site requests (401).
  const guestDiagRes = await api.app.request("/motion-api/diagnostics/events", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify({ events: [{ kind: "client_boot" }] }),
  });
  assert.equal(guestDiagRes.status, 202);

  const crossSiteDiagRes = await api.app.request("/motion-api/diagnostics/events", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "cross-site",
    },
    body: JSON.stringify({ events: [{ kind: "client_boot" }] }),
  });
  assert.equal(crossSiteDiagRes.status, 401);

  await api.cloudTracking.shutdown({ timeoutMs: 2000 });
  assert.equal(sinks.posthogEvents.length, 4);

  const byId = new Map(sinks.posthogEvents.map((ev) => [ev.uuid, ev.properties]));
  const nativeProps = byId.get(nativeEvent.event_id)!;
  assert.equal(nativeProps.client_type, "desktop");
  assert.equal(nativeProps.runtime, "electron");
  assert.equal(nativeProps.distinct_id, "browser-native-device-004");
  const guestProps = byId.get(guestEv.event_id)!;
  const expiredProps = byId.get(expiredCookieEv.event_id)!;
  const signedInProps = byId.get(signedInEv.event_id)!;

  assert.equal(guestProps.channel, "cloud_web");
  assert.equal(guestProps.distinct_id, "browser-guest-device-001");
  assert.equal(guestProps.device_id, "browser-guest-device-001");
  assert.equal(guestProps.device_id_source, "browser");
  assert.equal(guestProps.amr_user_id, undefined);

  assert.equal(expiredProps.distinct_id, "browser-guest-device-002");
  assert.equal(expiredProps.device_id, "browser-guest-device-002");

  assert.equal(signedInProps.channel, "cloud_web");
  assert.equal(signedInProps.distinct_id, "amr_user_alice_00000001");
  assert.equal(signedInProps.user_id, "amr_user_alice_00000001");
  assert.equal(signedInProps.amr_user_id, "amr_user_alice_00000001");
  assert.equal(signedInProps.device_id, "browser-alice-device-003");
  assert.equal(signedInProps.device_id_source, "browser");
  assert.equal(
    new Set([guestProps.distinct_id, expiredProps.distinct_id, signedInProps.distinct_id]).size,
    3,
  );
});

test("createCloudTracking dual-writes all OPEND-5807 P0-2 server & worker result events to PostHog and TracertNode with 1:1 event_id parity", async () => {
  const sinks = createMockSinks();
  const tracker = createCloudTracking(
    "1.5.0",
    {
      ...BASE_ENV,
      OPENMOTION_TRACERT_SPM_A: "3",
    },
    {
      posthogFetch: sinks.posthogFetch,
      tracertFetch: sinks.tracertFetch,
      serviceEntrypoint: "api",
    },
  );

  const workId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const revision = "a".repeat(64);
  const mediaJobId = crypto.randomUUID();
  const exportJobId = crypto.randomUUID();
  const now = new Date();
  const deadline = new Date(now.getTime() + 1_800_000);
  const userId = "amr_user_p02_0000000001";

  // 1. work_generation_stage (started -> generated -> edited -> exported, plus duplicate exported retry)
  tracker.trackWorkGenerationStage({
    workId,
    projectId,
    stage: "started",
    taskType: "create",
    versionId,
    revision,
    userId,
  });
  tracker.trackWorkGenerationStage({
    workId,
    projectId,
    stage: "generated",
    taskType: "create",
    versionId,
    revision,
    userId,
  });
  tracker.trackWorkGenerationStage({
    workId,
    projectId,
    stage: "edited",
    taskType: "create",
    versionId,
    revision,
    userId,
  });
  tracker.trackWorkGenerationStage({
    workId,
    projectId,
    stage: "exported",
    taskType: "create",
    versionId,
    revision,
    exportRoute: "studio",
    userId,
  });
  // Duplicate exported stage for the same workId must deduplicate on both sinks.
  tracker.trackWorkGenerationStage({
    workId,
    projectId,
    stage: "exported",
    taskType: "create",
    versionId,
    revision,
    exportRoute: "studio",
    userId,
    entrypoint: "worker",
  });

  // 2. media_generation_*
  tracker.trackMediaGenerationRequested({ modality: "video", userId });
  tracker.trackMediaGenerationSubmitted({ modality: "video", jobId: mediaJobId, userId });
  tracker.trackMediaGenerationResult({
    modality: "video",
    jobId: mediaJobId,
    jobState: "completed",
    assetCount: 2,
    userId,
  });

  // 3. export_result + task_accepted + task_terminal (task_type='export')
  tracker.trackTaskAccepted({
    taskId: exportJobId,
    taskType: "export",
    projectId,
    acceptedAt: now,
    deadlineAt: deadline,
    userId,
    entrypoint: "mcp",
  });
  const failedExportId = crypto.randomUUID();
  const verificationId = crypto.randomUUID();
  tracker.trackExportResult({
    jobId: verificationId,
    jobState: "failed",
    durationMs: 250,
    technicalCheck: "failed",
    failureStage: "verification",
    errorCode: "EXPORT_VERIFICATION_FAILED",
    verificationCheck: "full-decode",
    verificationReason: "decoder_error",
    userId,
  });
  tracker.trackExportResult({
    jobId: failedExportId,
    jobState: "failed",
    durationMs: 250,
    technicalCheck: "failed",
    failureStage: "render",
    errorCode: "EXPORT_RENDER_FAILED",
    renderReason: "encoder",
    userId,
  });
  tracker.trackExportResult({
    jobId: exportJobId,
    jobState: "completed",
    durationMs: 4200,
    technicalCheck: "passed",
    userId,
  });
  tracker.trackTaskTerminal({
    taskId: exportJobId,
    taskType: "export",
    projectId,
    outcome: "success",
    applied: "true",
    terminalAt: new Date(now.getTime() + 4200),
    userId,
    entrypoint: "worker",
  });

  // 4. mcp_tool_finished (via McpToolDispatcher)
  const config = parseConfig({
    NODE_ENV: "development",
    WORKER_ROLE: "api",
    AUTH_MODE: "dev",
    MODEL_GATEWAY_MODE: "mock",
    DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/openmotion",
    REDIS_URL: "redis://127.0.0.1:6379",
    S3_ENDPOINT: "http://127.0.0.1:9000",
    S3_BUCKET: "openmotion",
  });
  const dispatcher = new McpToolDispatcher(
    config,
    {
      catalog: {
        listTemplates: async () => ({ templates: [] }),
        getTemplate: async () => ({}),
        listSkills: async () => ({}),
        getSkill: async () => ({}),
      },
    },
    { cloudTracking: tracker },
  );
  const mcpAuth: AuthContext = {
    workspaceId: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    appUserId: userId,
    role: "owner",
    scopes: ["mcp:tools", "projects:read"],
    authMode: "oidc",
    authMethod: "oauth_bearer",
    entry: "mcp",
  };
  const mcpOk = await dispatcher.dispatch(
    "openmotion_list_templates",
    {},
    { auth: mcpAuth, supportsMcpAppsUi: false },
  );
  assert.equal(mcpOk.isError, undefined);
  // Studio bridge calls with skipMcpToolTracking=true must not emit mcp_tool_finished.
  await dispatcher.dispatch(
    "openmotion_list_templates",
    {},
    { auth: mcpAuth, supportsMcpAppsUi: false, skipMcpToolTracking: true },
  );

  await tracker.flush({ timeoutMs: 3000 });
  await tracker.shutdown({ timeoutMs: 3000 });

  // 4 work_generation_stage (with exported deduplicated? Note mcp vs worker tracker are separate instances in-memory,
  // so verify identical deterministic event_id on both exported entries; PostHog $insert_id & Tracert uuid deduplicate server-side!)
  const expectedNames = [
    "work_generation_stage",
    "media_generation_requested",
    "media_generation_submitted",
    "media_generation_result",
    "task_accepted",
    "export_result",
    "task_terminal",
    "mcp_tool_started",
    "mcp_tool_finished",
  ];
  for (const name of expectedNames) {
    const phMatches = sinks.posthogEvents.filter((ev) => ev.event === name);
    const trMatches = sinks.tracertEvents.filter((ev) => ev.event === name);
    assert.ok(phMatches.length >= 1, `expected PostHog to receive ${name}`);
    assert.ok(trMatches.length >= 1, `expected TracertNode to receive ${name}`);
    for (const ph of phMatches) {
      assert.equal(ph.properties.channel, "cloud_web");
      assert.equal(ph.properties.distinct_id, userId);
      assert.equal(ph.properties.amr_user_id, userId);
      const matchingTr = trMatches.find((tr) => tr.id === ph.uuid);
      assert.ok(
        matchingTr,
        `expected TracertNode event matching PostHog event_id ${ph.uuid} for ${name}`,
      );
      assert.equal(matchingTr.identity.user_id, userId);
    }
  }

  // Deterministic event_id on exported stage matches even across mcp/worker entrypoints.
  const exportedPosthogIds = new Set(
    sinks.posthogEvents
      .filter((ev) => ev.event === "work_generation_stage" && ev.properties.stage === "exported")
      .map((ev) => ev.uuid),
  );
  assert.equal(exportedPosthogIds.size, 1);

  const failedExport = sinks.posthogEvents.find(
    (ev) => ev.event === "export_result" && ev.properties.job_id === failedExportId,
  );
  assert.equal(failedExport?.properties.render_reason, "encoder");
  assert.equal(failedExport?.properties.diagnostics_version, 2);
  const verification = sinks.posthogEvents.find(
    (ev) => ev.event === "export_result" && ev.properties.job_id === verificationId,
  );
  assert.equal(verification?.properties.check_code, "full-decode");
  assert.equal(verification?.properties.verification_reason, "decoder_error");

  const mcpStartedEvents = sinks.posthogEvents.filter((ev) => ev.event === "mcp_tool_started");
  const mcpEvents = sinks.posthogEvents.filter((ev) => ev.event === "mcp_tool_finished");
  assert.equal(mcpStartedEvents.length, 1);
  assert.equal(mcpEvents.length, 1);
  assert.equal(mcpStartedEvents[0]?.properties.call_id, mcpEvents[0]?.properties.call_id);
  assert.equal(mcpStartedEvents[0]?.properties.tool_name, "motion_list_templates");
  assert.equal(mcpStartedEvents[0]?.properties.caller_surface, "external_mcp");
  assert.equal(mcpStartedEvents[0]?.properties.accepted, true);
  assert.equal(mcpEvents[0]?.properties.tool_name, "motion_list_templates");
  assert.equal(mcpEvents[0]?.properties.caller_surface, "external_mcp");
  assert.equal(mcpEvents[0]?.properties.accepted, true);
  assert.equal(mcpEvents[0]?.properties.outcome, "success");
});

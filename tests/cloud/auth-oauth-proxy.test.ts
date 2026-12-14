import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Hono } from "hono";
import { parseConfig, type AppConfig } from "../../src/infra/config.ts";
import {
  InMemoryAuthCache,
  InMemoryAuthStore,
  SESSION_COOKIE_NAME,
  buildOAuth21Config,
  createAuthRoutes,
  createBrowserSession,
  createMcpBearerAuthMiddleware,
  exchangeOAuthToken,
  generatePkcePair,
  getAuthContext,
  registerOAuthClient,
  revokeOAuthToken,
  sha256Hex,
  type AuthEnv,
} from "../../src/auth/index.ts";

// ---------------------------------------------------------------------------
// Test Config & Ephemeral RSA Keypair Helpers (Zero Static Keys on Disk!)
// ---------------------------------------------------------------------------

function makeConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return parseConfig({
    NODE_ENV: "test",
    WORKER_ROLE: "api",
    APP_PUBLIC_ORIGIN: "https://motion.example.test",
    AUTH_MODE: "oidc",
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

describe("OAuth 2.1 Proxy & Delegated Modes (RFC 9728, RFC 8414, DCR, PKCE S256, Rotation, Revoke)", () => {
  it("completes full DCR -> PKCE authorize -> token exchange -> refresh rotation -> revocation flow", async () => {
    const config = makeConfig({ MCP_OAUTH_MODE: "proxy" });
    const store = new InMemoryAuthStore();
    const cache = new InMemoryAuthCache();
    const seeded = store.seedWorkspace({ role: "editor", displayName: "Editor Bob" });
    const session = await createBrowserSession(store, {
      userId: seeded.user.id,
      workspaceId: seeded.workspace.id,
    });

    const app = new Hono<AuthEnv>();
    app.route("/", createAuthRoutes({ config, store, cache }));
    app.post("/mcp", createMcpBearerAuthMiddleware({ config, store, cache }), (c) => {
      const auth = getAuthContext(c);
      return c.json({
        workspaceId: auth.workspaceId,
        scopes: auth.scopes,
        authMethod: auth.authMethod,
      });
    });

    // RFC 9728 Protected Resource Metadata
    const prmRes = await app.request("/.well-known/oauth-protected-resource/mcp");
    assert.equal(prmRes.status, 200);
    assert.equal(prmRes.headers.get("cache-control"), "public, max-age=300");
    const prm = (await prmRes.json()) as { resource: string; authorization_servers: string[] };
    assert.equal(prm.resource, "https://motion.example.test/mcp");
    assert.deepEqual(prm.authorization_servers, ["https://motion.example.test"]);

    // RFC 8414 Authorization Server Metadata
    const asmRes = await app.request("/.well-known/oauth-authorization-server");
    assert.equal(asmRes.status, 200);
    assert.equal(asmRes.headers.get("cache-control"), "public, max-age=300");
    const asm = (await asmRes.json()) as {
      code_challenge_methods_supported: string[];
      registration_endpoint: string;
    };
    assert.deepEqual(asm.code_challenge_methods_supported, ["S256"]);
    assert.equal(asm.registration_endpoint, "https://motion.example.test/oauth/register");

    // RFC 7591 DCR rejects non-HTTPS non-loopback redirect URI
    const badDcr = await app.request("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Unsafe Client",
        redirect_uris: ["http://evil.example.com/callback"],
      }),
    });
    assert.equal(badDcr.status, 400);

    // Valid DCR registration
    const dcrRes = await app.request("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "ChatGPT Cloud",
        redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
        token_endpoint_auth_method: "none",
      }),
    });
    assert.equal(dcrRes.status, 201);
    const client = (await dcrRes.json()) as { client_id: string };
    assert.ok(client.client_id.startsWith("om_client_"));

    // PKCE S256 Authorization GET -> Consent HTML -> POST approve
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const authQuery = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
      response_type: "code",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      scope: "mcp:tools projects:read",
      state: "st-xyz",
      resource: "https://motion.example.test/mcp",
    });

    const consentRes = await app.request(`/oauth/authorize?${authQuery.toString()}`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` },
    });
    assert.equal(consentRes.status, 200);
    const consentHtml = await consentRes.text();
    const consentTokenMatch = /name="consent_token" value="([^"]+)"/.exec(consentHtml);
    assert.ok(consentTokenMatch);

    // Omitting consent_token when cache is active MUST be rejected (prevents CSRF bypass)
    const missingConsentBody = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
      response_type: "code",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      scope: "mcp:tools projects:read",
      state: "st-xyz",
      resource: "https://motion.example.test/mcp",
      decision: "approve",
    });
    const missingConsentRes = await app.request("/oauth/authorize", {
      method: "POST",
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${session.token}`,
        Origin: "https://motion.example.test",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: missingConsentBody.toString(),
    });
    assert.equal(missingConsentRes.status, 400);

    const approveBody = new URLSearchParams({
      consent_token: consentTokenMatch[1],
      client_id: client.client_id,
      redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
      response_type: "code",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      scope: "mcp:tools projects:read",
      state: "st-xyz",
      resource: "https://motion.example.test/mcp",
      decision: "approve",
    });

    const approveRes = await app.request("/oauth/authorize", {
      method: "POST",
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${session.token}`,
        Origin: "https://motion.example.test",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: approveBody.toString(),
    });
    assert.equal(approveRes.status, 302);
    const redirectUrl = new URL(approveRes.headers.get("location")!);
    const authCode = redirectUrl.searchParams.get("code")!;
    assert.equal(redirectUrl.searchParams.get("state"), "st-xyz");
    assert.ok(authCode.length > 20);

    // Replaying the same single-use consent_token MUST fail with 400
    const replayConsentRes = await app.request("/oauth/authorize", {
      method: "POST",
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${session.token}`,
        Origin: "https://motion.example.test",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: approveBody.toString(),
    });
    assert.equal(replayConsentRes.status, 400);

    // Wrong PKCE verifier fails (and single-use code is consumed!)
    // First test fresh code with valid verifier:
    const tokenRes = await app.request("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
        client_id: client.client_id,
        code_verifier: codeVerifier,
      }).toString(),
    });
    assert.equal(tokenRes.status, 200);
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      scope: string;
    };
    assert.equal(tokens.scope, "mcp:tools projects:read");

    // Replaying the same authorization code fails
    const replayRes = await app.request("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
        client_id: client.client_id,
        code_verifier: codeVerifier,
      }).toString(),
    });
    assert.equal(replayRes.status, 400);

    // Access token authenticates /mcp with exact granted scopes
    const mcpOk = await app.request("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    assert.equal(mcpOk.status, 200);
    const mcpData = (await mcpOk.json()) as {
      authMethod: string;
      scopes: string[];
      workspaceId: string;
    };
    assert.equal(mcpData.authMethod, "oauth_bearer");
    assert.equal(mcpData.workspaceId, seeded.workspace.id);
    assert.deepEqual(mcpData.scopes, ["mcp:tools", "projects:read"]);

    // Concurrent refresh token rotation race: even when both callers read the same active row
    // simultaneously before revocation, strictly ONE succeeds and the other fails with 400.
    const origFindByRefresh = store.findActiveOAuthTokenByRefreshHash.bind(store);
    let releaseBarrier!: () => void;
    let arrived = 0;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    store.findActiveOAuthTokenByRefreshHash = async (hash) => {
      const found = await origFindByRefresh(hash);
      arrived += 1;
      if (arrived === 2) releaseBarrier();
      await barrier;
      return found;
    };

    const [raceA, raceB] = await Promise.all([
      app.request("/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: client.client_id,
        }).toString(),
      }),
      app.request("/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: client.client_id,
        }).toString(),
      }),
    ]);
    store.findActiveOAuthTokenByRefreshHash = origFindByRefresh;

    const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 400]);
    const winnerRes = raceA.status === 200 ? raceA : raceB;
    const rotated = (await winnerRes.json()) as { access_token: string; refresh_token: string };
    assert.notEqual(rotated.access_token, tokens.access_token);

    const oldRefreshReplay = await app.request("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      }).toString(),
    });
    assert.equal(oldRefreshReplay.status, 400);

    // RFC 7009 revocation immediately invalidates rotated access token on /mcp
    const revokeRes = await app.request("/oauth/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: rotated.access_token }).toString(),
    });
    assert.equal(revokeRes.status, 200);

    const mcpAfterRevoke = await app.request("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${rotated.access_token}` },
    });
    assert.equal(mcpAfterRevoke.status, 401);
  });

  it("revokes every live token of the connection when a rotated refresh token is replayed after the grace window", async () => {
    const config = makeConfig();
    const oauthCfg = buildOAuth21Config(config);
    const store = new InMemoryAuthStore();
    const seeded = store.seedWorkspace({
      email: "reuse@example.test",
      displayName: "Reuse",
    });
    const client = await registerOAuthClient(store, {
      client_name: "Reuse probe",
      redirect_uris: ["http://127.0.0.1:53682/callback"],
    });
    const seedRefresh = async (fill: string) => {
      const refreshToken = `om_ort_${fill.repeat(48)}`;
      await store.createOAuthToken({
        clientId: client.client_id,
        userId: seeded.user.id,
        workspaceId: seeded.workspace.id,
        accessTokenHash: sha256Hex(`om_oat_${fill.repeat(48)}`),
        refreshTokenHash: sha256Hex(refreshToken),
        scope: "projects:read mcp:tools",
        resource: null,
        accessExpiresAt: new Date(Date.now() + 3600_000),
        refreshExpiresAt: new Date(Date.now() + 86_400_000),
      });
      return refreshToken;
    };
    const refresh = (refreshToken: string) =>
      exchangeOAuthToken(store, oauthCfg, {
        grantType: "refresh_token",
        refreshToken,
        clientId: client.client_id,
      });
    const isLive = async (accessToken: string) =>
      (await store.findActiveOAuthTokenByAccessHash(sha256Hex(accessToken))) !== null;

    // Explicit revocation (RFC 7009 / disconnect) is not rotation: replaying that token revokes nothing else.
    const explicitlyRevoked = await seedRefresh("e");
    const other = await refresh(await seedRefresh("o"));
    await revokeOAuthToken(store, explicitlyRevoked);
    const explicitRow = [...store.oauthTokens.values()].find(
      (t) => t.accessTokenHash === sha256Hex(`om_oat_${"e".repeat(48)}`),
    );
    explicitRow!.revokedAt = new Date(Date.now() - 31_000);
    await assert.rejects(refresh(explicitlyRevoked), /invalid_grant/);
    assert.equal(await isLive(other.access_token), true);

    const original = await seedRefresh("r");
    const rotated = await refresh(original);
    // A replay inside the grace window (e.g. a concurrent refresh) only fails; the winner stays valid.
    await assert.rejects(refresh(original), /invalid_grant/);
    assert.equal(await isLive(rotated.access_token), true);

    // Outside the window the replay is treated as theft and the connection's live tokens are revoked.
    const originalRow = await store.findOAuthTokenByRefreshHash(sha256Hex(original));
    originalRow!.revokedAt = new Date(Date.now() - 31_000);
    await assert.rejects(refresh(original), /invalid_grant/);
    assert.equal(await isLive(rotated.access_token), false);
    assert.equal(await isLive(other.access_token), false);
    await assert.rejects(refresh(rotated.refresh_token), /invalid_grant/);
  });

  it("advertises external issuer in MCP_OAUTH_MODE=delegated and disables proxy DCR endpoints", async () => {
    const config = makeConfig({
      MCP_OAUTH_MODE: "delegated",
      OIDC_ISSUER: "https://auth.open-design.ai",
    });
    const store = new InMemoryAuthStore();
    const app = new Hono<AuthEnv>();
    app.route("/", createAuthRoutes({ config, store }));

    const prmRes = await app.request("/.well-known/oauth-protected-resource/mcp");
    assert.equal(prmRes.status, 200);
    assert.equal(prmRes.headers.get("cache-control"), "public, max-age=300");
    const prm = (await prmRes.json()) as { authorization_servers: string[] };
    assert.deepEqual(prm.authorization_servers, ["https://auth.open-design.ai"]);

    const asmRes = await app.request("/.well-known/oauth-authorization-server");
    assert.equal(asmRes.status, 404);
  });
});

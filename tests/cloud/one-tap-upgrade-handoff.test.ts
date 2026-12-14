import assert from "node:assert/strict";

import { describe, it } from "node:test";
import { Hono } from "hono";
import { SignJWT } from "jose";
import {
  AmrIdentityClient,
  InMemoryAuthCache,
  InMemoryAuthStore,
  OIDC_TX_COOKIE_NAME,
  OidcService,
  SESSION_COOKIE_NAME,
  createAuthRoutes,
  createBrowserSession,
  createPat,
  oneTapSessionProofCacheKey,
  type AuthEnv,
} from "../../src/auth/index.ts";

import { parseConfig, type AppConfig } from "../../src/infra/config.ts";

const PUBLIC_ORIGIN = "https://app.open-design.ai";
const AMR_API_URL = "https://amr-api.open-design.ai";
const AMR_INTERNAL_ONE_TAP_URL = "http://amr-api.internal.svc.cluster.local:8080";
const INTERNAL_TOKEN = "test-internal-s2s-token";
const ONE_TAP_INTERNAL_TOKEN = "test-dedicated-onetap-s2s-token";

function makeConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return parseConfig({
    NODE_ENV: "test",
    WORKER_ROLE: "api",
    APP_PUBLIC_ORIGIN: PUBLIC_ORIGIN,
    AUTH_MODE: "oidc",
    OIDC_ISSUER: "https://amr-api.open-design.ai/oauth",
    OIDC_CLIENT_ID: "openmotion-cloud-client",
    OIDC_CLIENT_SECRET: "ephemeral-test-client-secret",
    SESSION_SECRET: "0".repeat(32),
    MODEL_GATEWAY_MODE: "mock",
    OPENDESIGN_API_URL: AMR_API_URL,
    OPENDESIGN_ONE_TAP_INTERNAL_URL: AMR_INTERNAL_ONE_TAP_URL,
    OPENDESIGN_ONE_TAP_INTERNAL_TOKEN: ONE_TAP_INTERNAL_TOKEN,
    OPENDESIGN_CONSOLE_URL: "https://open-design.ai/cloud",
    OPENDESIGN_PRICING_URL: "https://open-design.ai/pricing",
    OPENDESIGN_INTERNAL_API_TOKEN: INTERNAL_TOKEN,
    DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/openmotion",
    REDIS_URL: "redis://127.0.0.1:6379",
    ...overrides,
  });
}

function extractCookieValue(setCookieHeaders: string[], name: string): string | null {
  for (const header of setCookieHeaders) {
    const match = new RegExp(`^${name}=([^;]*)`).exec(header.trim());
    if (match) return decodeURIComponent(match[1]);
  }
  return null;
}

describe("Same-Origin Google One Tap & Upgrade Handoff Routes", () => {
  it("redirects GET /auth/upgrade-handoff via AMR handoff-ticket and degrades safely to Pricing URL", async () => {
    const config = makeConfig();
    const store = new InMemoryAuthStore();
    const cache = new InMemoryAuthCache();

    const projected = await store.projectAmrUserAndWorkspace({
      oidcSub: "ba_usr_upgrade",
      appUserId: "usr_app_upgrade",
      email: "free@example.com",
      displayName: "Free User",
      avatarUrl: null,
      externalWorkspaceId: "ws_amr_upgrade",
      workspaceName: "Free Workspace",
      role: "owner",
    });
    const session = await createBrowserSession(store, {
      userId: projected.user.id,
      workspaceId: projected.workspace.id,
    });
    await cache.set(oneTapSessionProofCacheKey(session.tokenHash), "otsp_upgrade_proof_1", 3600);

    let ticketMode: "ok" | "untrusted" | "unavailable" = "ok";
    const capturedTicketBodies: Array<Record<string, unknown>> = [];

    const amrIdentity = new AmrIdentityClient({
      apiUrl: AMR_API_URL,
      internalToken: INTERNAL_TOKEN,
      oneTapApiUrl: AMR_INTERNAL_ONE_TAP_URL,
      oneTapInternalToken: ONE_TAP_INTERNAL_TOKEN,
      cache,
      fetcher: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith(`${AMR_API_URL}/api/internal/identity/ba_usr_upgrade`)) {
          return Response.json({
            active: true,
            status: "active",
            authUserId: "ba_usr_upgrade",
            appUserId: "usr_app_upgrade",
            email: "free@example.com",
            name: "Free User",
            image: null,
            workspace: {
              workspaceId: "ws_amr_upgrade",
              workspaceName: "Free Workspace",
              workspaceType: "personal",
              workspaceMemberId: "wm_u",
              role: "owner",
              lifecycleState: "active",
              effectiveWriteAccess: "writable",
            },
          });
        }
        if (url === `${AMR_INTERNAL_ONE_TAP_URL}/api/internal/auth/one-tap/handoff-ticket`) {
          const headers = new Headers(init?.headers);
          assert.equal(headers.get("x-internal-token"), ONE_TAP_INTERNAL_TOKEN);
          const parsedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          assert.equal(parsedBody.sessionProof, "otsp_upgrade_proof_1");
          capturedTicketBodies.push(parsedBody);
          if (ticketMode === "unavailable") {
            return new Response("Service Unavailable", { status: 503 });
          }
          if (ticketMode === "untrusted") {
            return Response.json({
              ticket: "ht_evil",
              handoffUrl: "https://evil.example.com/steal",
              expiresAt: "2026-11-24T12:01:00.000Z",
            });
          }
          return Response.json({
            ticket: "ht_valid_123",
            handoffUrl: `${AMR_API_URL}/api/auth/one-tap/handoff?ticket=ht_valid_123`,
            expiresAt: "2026-11-24T12:01:00.000Z",
          });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch,
    });

    const app = new Hono<AuthEnv>();
    app.route("/", createAuthRoutes({ config, store, cache, amrIdentity }));

    // 1. Unauthenticated non-public target -> 401; guest public Pricing -> 302 to site root /pricing or /zh/pricing
    const unauth = await app.request("/auth/upgrade-handoff");
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("cache-control"), "no-store");

    const guestEnPricing = await app.request(
      "/auth/upgrade-handoff?targetPath=%2Fpricing&od_origin=openmotion&od_entry_source=openmotion_manage_subscription&od_entry_id=guest-1",
    );
    assert.equal(guestEnPricing.status, 302);
    assert.equal(guestEnPricing.headers.get("cache-control"), "no-store");
    const guestEnDest = new URL(guestEnPricing.headers.get("location")!);
    assert.equal(guestEnDest.origin, "https://open-design.ai");
    assert.equal(guestEnDest.pathname, "/pricing");
    assert.equal(guestEnDest.searchParams.get("od_entry_id"), "guest-1");

    const guestZhPricing = await app.request(
      "/auth/upgrade-handoff?targetPath=%2Fzh%2Fpricing&od_origin=openmotion&od_entry_source=openmotion_manage_subscription&od_entry_id=guest-zh-1",
    );
    assert.equal(guestZhPricing.status, 302);
    assert.equal(guestZhPricing.headers.get("cache-control"), "no-store");
    const guestZhDest = new URL(guestZhPricing.headers.get("location")!);
    assert.equal(guestZhDest.origin, "https://open-design.ai");
    assert.equal(guestZhDest.pathname, "/zh/pricing");
    assert.equal(guestZhDest.searchParams.get("od_entry_id"), "guest-zh-1");

    // 2. Non-session PAT Bearer -> 403
    const pat = await createPat(
      store,
      {
        userId: projected.user.id,
        workspaceId: projected.workspace.id,
        role: "owner",
        scopes: ["workspace:admin"],
        authMode: "oidc",
        authMethod: "session_cookie",
      },
      { name: "CI" },
    );
    const patRes = await app.request("/auth/upgrade-handoff", {
      headers: { Authorization: `Bearer ${pat.token}` },
    });
    assert.equal(patRes.status, 403);
    assert.equal(patRes.headers.get("cache-control"), "no-store");

    // 3. Authenticated browser session -> 302 to AMR handoffUrl with attribution preserved in targetPath
    const okRes = await app.request(
      "/auth/upgrade-handoff?billing=plan&od_origin=openmotion&od_entry_source=openmotion_manage_subscription&od_entry_id=1234",
      { headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` } },
    );
    assert.equal(okRes.status, 302);
    assert.equal(okRes.headers.get("cache-control"), "no-store");
    assert.equal(
      okRes.headers.get("location"),
      `${AMR_API_URL}/api/auth/one-tap/handoff?ticket=ht_valid_123`,
    );
    const ticketBody = capturedTicketBodies.at(-1);
    assert.equal(ticketBody?.authUserId, "ba_usr_upgrade");
    assert.equal(ticketBody?.appUserId, "usr_app_upgrade");
    assert.match(
      String(ticketBody?.targetPath),
      /^\/dashboard\?.*od_entry_source=openmotion_manage_subscription/,
    );

    // 3b. Authenticated header Pricing (/pricing and /zh/pricing) mints account-bound handoff tickets with aligned targets
    const okZhPricing = await app.request(
      "/auth/upgrade-handoff?targetPath=%2Fzh%2Fpricing&od_origin=openmotion&od_entry_source=openmotion_manage_subscription&utm_medium=header",
      { headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` } },
    );
    assert.equal(okZhPricing.status, 302);
    assert.equal(okZhPricing.headers.get("cache-control"), "no-store");
    assert.equal(
      okZhPricing.headers.get("location"),
      `${AMR_API_URL}/api/auth/one-tap/handoff?ticket=ht_valid_123`,
    );
    assert.match(
      String(capturedTicketBodies.at(-1)?.targetPath),
      /^\/zh\/pricing\?.*utm_medium=header/,
    );

    // 4. AMR handoff-ticket unavailable -> same-origin 303 to session-bound 503 retryable HTML (never unbound Pricing!)
    ticketMode = "unavailable";
    const fallbackInitRes = await app.request(
      "/auth/upgrade-handoff?od_origin=openmotion&od_entry_source=openmotion_manage_subscription",
      { headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` } },
    );
    assert.equal(fallbackInitRes.status, 303);
    assert.equal(fallbackInitRes.headers.get("cache-control"), "no-store");
    const boundUnavailableLoc = fallbackInitRes.headers.get("location")!;
    assert.match(
      boundUnavailableLoc,
      /^\/auth\/upgrade-handoff\?.*requireAuth=1.*expectedSession=.*unavailable=1/,
    );
    const fallbackRes = await app.request(boundUnavailableLoc, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` },
    });
    assert.equal(fallbackRes.status, 503);
    assert.equal(fallbackRes.headers.get("cache-control"), "no-store");
    assert.equal(fallbackRes.headers.get("location"), null);
    assert.match(await fallbackRes.text(), /Unable to verify billing handoff/);

    // 5. Untrusted handoffUrl -> same-origin 303 to session-bound 503 retryable HTML
    ticketMode = "untrusted";
    const untrustedInitRes = await app.request("/auth/upgrade-handoff", {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` },
    });
    assert.equal(untrustedInitRes.status, 303);
    assert.equal(untrustedInitRes.headers.get("cache-control"), "no-store");
    const untrustedBoundLoc = untrustedInitRes.headers.get("location")!;
    assert.match(untrustedBoundLoc, /^\/auth\/upgrade-handoff\?.*expectedSession=/);
    const untrustedRes = await app.request(untrustedBoundLoc, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` },
    });
    assert.equal(untrustedRes.status, 503);
    assert.equal(untrustedRes.headers.get("cache-control"), "no-store");
    assert.equal(untrustedRes.headers.get("location"), null);
  });

  it("opens account subscription with a fresh OIDC proof, reauthenticates expired proofs once, and stops after an unsuccessful sign-in", async () => {
    const config = makeConfig();
    const store = new InMemoryAuthStore();
    const cache = new InMemoryAuthCache();
    let issuedIdToken = "";
    let validProof = "otsp_initial";
    const handoffUrl = `${AMR_API_URL}/api/auth/one-tap/handoff?ticket=subscription-ticket`;
    const ticketTargets: string[] = [];
    const amrIdentity = new AmrIdentityClient({
      apiUrl: AMR_API_URL,
      internalToken: INTERNAL_TOKEN,
      oneTapApiUrl: AMR_INTERNAL_ONE_TAP_URL,
      oneTapInternalToken: ONE_TAP_INTERNAL_TOKEN,
      cache,
      fetcher: async (input, init) => {
        const url = String(input);
        if (url.startsWith(`${AMR_API_URL}/api/internal/identity/ba_subscription`)) {
          return Response.json({
            active: true,
            status: "active",
            authUserId: "ba_subscription",
            appUserId: "usr_subscription",
            email: "subscription@example.test",
            name: "Subscription User",
            workspace: {
              workspaceId: "ws_subscription",
              workspaceName: "Subscription Workspace",
              workspaceType: "personal",
              workspaceMemberId: "wm_subscription",
              role: "owner",
            },
          });
        }
        if (url === `${AMR_INTERNAL_ONE_TAP_URL}/api/internal/auth/one-tap/handoff-ticket`) {
          const body = JSON.parse(String(init?.body)) as {
            authUserId: string;
            appUserId: string;
            targetPath: string;
            sessionProof: string;
          };
          assert.equal(body.authUserId, "ba_subscription");
          assert.equal(body.appUserId, "usr_subscription");
          ticketTargets.push(body.targetPath);
          if (body.sessionProof !== validProof) {
            return Response.json(
              { code: "SESSION_PROOF_INVALID", message: "Expired proof" },
              { status: 401 },
            );
          }
          return Response.json({
            ticket: "subscription-ticket",
            handoffUrl,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          });
        }
        return new Response("Unexpected request", { status: 404 });
      },
    });
    const oidc = new OidcService(
      {
        issuer: "https://amr-api.open-design.ai/oauth",
        clientId: "openmotion-cloud-client",
        clientSecret: "ephemeral-test-client-secret",
        callbackUrl: `${PUBLIC_ORIGIN}/auth/callback`,
        scopes: "openid profile email",
        claimSub: "sub",
        claimEmail: "email",
        claimName: "name",
        discovery: {
          issuer: "https://amr-api.open-design.ai/oauth",
          authorization_endpoint: "https://amr-api.open-design.ai/oauth/authorize",
          token_endpoint: "https://amr-api.open-design.ai/oauth/token",
          id_token_signing_alg_values_supported: ["HS256"],
        },
        fetcher: async () =>
          Response.json({ id_token: issuedIdToken, access_token: "at_subscription" }),
      },
      cache,
    );
    const app = new Hono<AuthEnv>();
    app.route("/", createAuthRoutes({ config, store, cache, oidc, amrIdentity }));

    async function startLogin(loginPath: string, expectedPrompt: string | null) {
      const response = await app.request(loginPath);
      assert.equal(response.status, 302);
      const authorization = new URL(response.headers.get("location")!);
      assert.equal(authorization.searchParams.get("prompt"), expectedPrompt);
      const tx = extractCookieValue(response.headers.getSetCookie(), OIDC_TX_COOKIE_NAME)!;
      assert.ok(tx);
      return { authorization, cookie: `${OIDC_TX_COOKIE_NAME}=${tx}` };
    }

    async function completeLogin(loginPath: string, expectedPrompt: string | null, proof?: string) {
      const { authorization, cookie } = await startLogin(loginPath, expectedPrompt);
      issuedIdToken = await new SignJWT({
        sub: "ba_subscription",
        email: "subscription@example.test",
        name: "Subscription User",
        nonce: authorization.searchParams.get("nonce"),
        ...(proof ? { motion_session_proof: proof } : {}),
      })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuer("https://amr-api.open-design.ai/oauth")
        .setAudience("openmotion-cloud-client")
        .setIssuedAt()
        .setExpirationTime("10m")
        .sign(new TextEncoder().encode("ephemeral-test-client-secret"));
      const callback = await app.request(
        `/auth/callback?code=subscription&state=${authorization.searchParams.get("state")}`,
        {
          headers: { Cookie: cookie },
        },
      );
      assert.equal(callback.status, 302);
      const token = extractCookieValue(callback.headers.getSetCookie(), SESSION_COOKIE_NAME)!;
      assert.ok(token);
      return {
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
        returnTo: callback.headers.get("location")!,
      };
    }

    const subscription =
      "/auth/upgrade-handoff?targetPath=%2Fdashboard&requireAuth=1&expectedAppUserId=usr_subscription&billing=plan&od_origin=openmotion&od_entry_source=openmotion_manage_subscription&od_entry_id=subscription-entry";
    const navigate = (path: string, cookie = "") =>
      app.request(path, { headers: { Accept: "text/html", Cookie: cookie } });

    // Normal OIDC sign-in (not One Tap) must persist the verified ID-token proof,
    // and the real account-page target must go directly to AMR without another login.
    const signedIn = await completeLogin("/auth/login", null, validProof);
    const fresh = await navigate(subscription, signedIn.cookie);
    assert.equal(fresh.status, 302);
    assert.equal(fresh.headers.get("location"), handoffUrl);

    // AMR, not the reauth marker or a current browser cookie, decides whether
    // the existing proof is still valid. A newly verified OIDC proof recovers it.
    validProof = "otsp_refreshed";
    const expired = await navigate(subscription, signedIn.cookie);
    assert.equal(expired.status, 302);
    const reauth = expired.headers.get("location")!;
    assert.match(reauth, /^\/auth\/login\?prompt=login&returnTo=/);
    const refreshed = await completeLogin(reauth, "login", validProof);
    assert.match(refreshed.returnTo, /reauth=1/);
    const recovered = await navigate(refreshed.returnTo, refreshed.cookie);
    assert.equal(recovered.status, 302);
    assert.equal(recovered.headers.get("location"), handoffUrl);
    assert.equal(ticketTargets.length, 3);
    for (const target of ticketTargets) {
      const destination = new URL(target, PUBLIC_ORIGIN);
      assert.equal(destination.pathname, "/dashboard");
      assert.equal(destination.searchParams.get("billing"), "plan");
      assert.equal(destination.searchParams.get("od_entry_id"), "subscription-entry");
      assert.equal(destination.searchParams.has("reauth"), false);
    }

    // If the provider does not issue a proof, a successful login alone cannot open billing.
    const missingProof = await completeLogin(reauth, "login");
    const denied = await navigate(missingProof.returnTo, missingProof.cookie);
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get("location"), null);

    // If the new session was not retained, do not redirect back to login and
    // lose reauth=1. A missing-cookie sign-in is bounded in the same way.
    const cookieLost = await navigate(refreshed.returnTo);
    assert.equal(cookieLost.status, 401);
    assert.equal(cookieLost.headers.get("location"), null);
    const guest = await navigate(subscription);
    assert.equal(guest.status, 302);
    const guestLogin = guest.headers.get("location")!;
    assert.match(new URL(guestLogin, PUBLIC_ORIGIN).searchParams.get("returnTo")!, /reauth=1/);
    const { authorization, cookie } = await startLogin(guestLogin, null);
    const cancel = await app.request(
      `/auth/callback?error=access_denied&state=${authorization.searchParams.get("state")}`,
      {
        headers: { Cookie: cookie },
      },
    );
    assert.equal(cancel.status, 302);
    const cancelled = await navigate(cancel.headers.get("location")!);
    assert.equal(cancelled.status, 401);
    assert.equal(cancelled.headers.get("location"), null);
    assert.match(await cancelled.text(), /Back to Studio/);
    // A cancellation from a login started before this change may not have the marker.
    const oldReturn = new URL(cancel.headers.get("location")!, PUBLIC_ORIGIN);
    oldReturn.searchParams.delete("reauth");
    const oldCancelled = await navigate(`${oldReturn.pathname}${oldReturn.search}`);
    assert.equal(oldCancelled.status, 401);
    assert.equal(oldCancelled.headers.get("location"), null);
    assert.equal(
      ticketTargets.length,
      3,
      "Unsuccessful sign-ins never request a new billing ticket",
    );
  });
});

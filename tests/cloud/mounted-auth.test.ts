import { serverEnv } from "../../src/infra/process-env.ts";
import { publicBasePath, withPublicBase } from "../../src/infra/public-base.ts";
import { motionHttpPaths } from "../../src/openapi/paths.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import {
  authCookies,
  assertSafeReturnTo,
  InMemoryAuthCache,
  InMemoryAuthStore,
  OidcService,
  createAuthRoutes,
  oidcConfigFromAppConfig,
} from "../../src/auth/index.ts";
import { makeConfig, makeVelaConfig, signHs256Jwt, VELA_ISSUER } from "./oidc.fixture.ts";
it("isolates mounted browser sessions, silent completion, logout and late callbacks", async () => {
  const base = "/motion/_svc";
  const config = makeVelaConfig({
    MOTION_PUBLIC_BASE_PATH: "motion/_svc/",
    AUTH_COOKIE_PREFIX: "omm_",
    AUTH_COOKIE_PATH: "/motion",
  });
  const origin = config.APP_PUBLIC_ORIGIN;
  const complete = base + "/auth/silent-complete";
  const client = oidcConfigFromAppConfig(config);
  assert.equal(client.callbackUrl, origin + base + "/auth/callback");
  assert.equal(client.postLogoutRedirectUri, origin + "/motion");
  const cache = new InMemoryAuthCache();
  const store = new InMemoryAuthStore();
  let nonce = "";
  let onExchange: (() => Promise<void>) | undefined;
  const oidc = new OidcService(
    {
      ...client,
      discovery: {
        issuer: VELA_ISSUER,
        authorization_endpoint: VELA_ISSUER + "/authorize",
        token_endpoint: VELA_ISSUER + "/token",
        id_token_signing_alg_values_supported: ["HS256"],
      },
      fetcher: async () => {
        await onExchange?.();
        return Response.json({
          id_token: await signHs256Jwt({ sub: "mounted", name: "Test", nonce }),
          access_token: "opaque",
          token_type: "Bearer",
        });
      },
    },
    cache,
  );
  const app = createAuthRoutes({ config, cache, store, oidc });
  const cookiesOf = (res: Response) =>
    res.headers.getSetCookie().map((header) => {
      assert.match(header, /^omm_.*; Path=\/motion;.*HttpOnly.*SameSite=Lax.*Secure/);
      assert.doesNotMatch(header, /Domain=/i);
      return header.split(";")[0]!;
    });
  const start = async (query: string, cookie = "") => {
    const res = await app.request("/auth/login?" + query, { headers: { cookie } });
    assert.equal(res.status, 302);
    const url = new URL(res.headers.get("location")!);
    assert.equal(url.searchParams.get("redirect_uri"), client.callbackUrl);
    nonce = url.searchParams.get("nonce")!;
    const state = url.searchParams.get("state");
    const sent = cookiesOf(res);
    return {
      sent,
      finish: (result = "code=ok", cookie = sent.join("; ")) =>
        app.request(
          `/auth/callback?state=${state}&${result}&iss=${encodeURIComponent(VELA_ISSUER)}`,
          { headers: { cookie } },
        ),
    };
  };
  const silent = "prompt=none&returnTo=/auth/silent-complete";
  const first = await start(silent);
  assert.match(first.sent[0]!, /^omm_oidc_silent_[a-f0-9]{16}=/);
  const success = await first.finish();
  assert.equal(success.headers.get("location"), complete);
  const issued = cookiesOf(success);
  assert.equal(issued.length, 2);
  const cookie = issued.find((pair) => /^omm_sso_session_[a-f0-9]{16}=./.test(pair))!;
  assert.ok(cookie);
  const me = (cookie: string, headers = {}) =>
    app.request("/auth/me", { headers: { cookie, ...headers } });
  assert.equal((await me(cookie)).status, 200);
  assert.equal((await me("om_session=" + cookie.split("=")[1])).status, 401);
  assert.equal((await me(cookie, { "X-OpenMotion-Workspace-Id": randomUUID() })).status, 403);
  const logout = (cookie: string, headers = {}) =>
    app.request("/auth/logout", { method: "POST", headers: { cookie, ...headers } });
  assert.equal((await logout(cookie, { "sec-fetch-site": "same-origin" })).status, 403);
  assert.equal((await logout(cookie, { origin, "sec-fetch-site": "cross-site" })).status, 403);
  const out = await logout(cookie, { origin });
  assert.equal(out.status, 200);
  assert.ok(cookiesOf(out).includes(cookie.split("=")[0] + "="));
  assert.equal((await me(cookie)).status, 401);
  const miss = await start(silent);
  assert.equal(
    (await miss.finish("error=login_required")).headers.get("location"),
    complete + "?od_sso=login_required",
  );
  assert.equal(
    (await (await start(silent)).finish("error=consent_required")).headers.get("location"),
    complete + "?od_sso=miss",
  );
  assert.equal(
    (await (await start(silent)).finish("code=ok", "")).headers.get("location"),
    complete + "?od_sso=miss",
  );
  const late = await start(silent);
  onExchange = async () => {
    assert.equal((await logout(late.sent.join("; "), { origin })).status, 200);
  };
  const canceled = await late.finish();
  onExchange = undefined;
  assert.equal(canceled.headers.get("location"), complete + "?od_sso=miss");
  assert.ok(cookiesOf(canceled).every((pair) => pair.startsWith("omm_oidc_silent_")));
  const aborted = await start("returnTo=/motion/editor");
  const cancel = await aborted.finish("error=access_denied");
  assert.equal(cancel.headers.get("location"), "/motion/editor?auth_cancelled=1");
  assert.ok(cookiesOf(cancel).includes("omm_oidc_tx="));
  const pending = await start(silent);
  const interactive = await start(
    "returnTo=/motion/editor?item=1&hook_id=header_signin",
    pending.sent.join("; "),
  );
  assert.ok(interactive.sent.some((pair) => pair.startsWith("omm_oidc_tx=")));
  assert.ok(interactive.sent.some((pair) => pair.startsWith("omm_auth_attr=")));
  const signedIn = await interactive.finish();
  assert.equal(signedIn.headers.get("location"), "/motion/editor?item=1");
  const explicit = cookiesOf(signedIn)
    .filter((pair) => !pair.endsWith("="))
    .join("; ");
  assert.match(explicit, /omm_session=./);
  assert.match(explicit, /omm_oidc_intent=./);
  assert.equal((await me(explicit)).status, 200);
  assert.equal((await me(cookie + "; " + explicit)).status, 200);
  assert.equal((await pending.finish()).headers.get("location"), complete + "?od_sso=miss");
  const stale = await start(silent);
  assert.equal(
    (await stale.finish("code=ok", stale.sent.join("; ") + "; " + explicit)).headers.get(
      "location",
    ),
    complete + "?od_sso=miss",
  );
  const old = await start("returnTo=/motion/editor");
  await start("switch=1", old.sent.join("; "));
  assert.equal((await old.finish()).headers.get("location"), "/motion");
  const desktop = new URLSearchParams({
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
    redirect_uri: "http://127.0.0.1:45123/callback",
    state: "desktop-test",
  });
  const login = new URL(
    (await app.request("/auth/desktop/start?" + desktop)).headers.get("location")!,
    origin,
  );
  assert.equal(login.pathname, base + "/auth/login");
  assert.equal(login.searchParams.get("returnTo"), base + "/auth/desktop/start?" + desktop);
  const desktopResponse = await (await start(login.searchParams.toString())).finish();
  assert.ok(cookiesOf(desktopResponse).some((pair) => pair.startsWith("omm_desktop_oidc_ctx=")));
});

it("limits mounted login returns to Motion navigation and exact continuations", async () => {
  const config = makeConfig({ AUTH_MODE: "dev", MOTION_PUBLIC_BASE_PATH: "/motion/_svc" });
  const app = createAuthRoutes({ config, store: new InMemoryAuthStore() });
  for (const value of [
    "/",
    motionHttpPaths.projectCatalog,
    "/settings",
    "//example.test",
    "https://example.test",
    "/motion/../outside",
    "/motion/%2e%2e/outside",
    "/motion/%252e%252e/",
    "/motion/%5Fsvc/auth/login",
    "/motion/_sh%65ll/session",
    "/motion//_svc/auth/login",
    "/motion/%zz",
    "/motion/\\outside",
    "/motion/_shell/session",
    "/motion/_svc/auth/login",
    "/motion/_svc/oauth/authorize/extra",
    "/motion/_svc/oauth/authorize?state=a&state=b",
  ]) {
    const response = await app.request("/auth/login?returnTo=" + encodeURIComponent(value));
    assert.equal(response.headers.get("location"), "/motion", value);
  }
  const duplicate = await app.request("/auth/login?returnTo=/motion/a&returnTo=/motion/b");
  assert.equal(duplicate.headers.get("location"), "/motion");
  for (const value of [
    "/motion/editor?tab=1#clip",
    "/motion/_svc/oauth/authorize?client_id=test&state=s",
  ]) {
    assert.equal(
      (await app.request("/auth/login?returnTo=" + encodeURIComponent(value))).headers.get(
        "location",
      ),
      value,
    );
  }
});

it("normalizes configured service paths and rejects malformed settings", (t) => {
  const read = t.mock.method(
    serverEnv,
    "motionPublicBasePath",
    (): string | undefined => undefined,
  );
  assert.equal(withPublicBase("/auth/login"), "/auth/login");
  read.mock.mockImplementation(() => "motion/_svc/");
  assert.equal(publicBasePath(), "/motion/_svc");
  assert.equal(withPublicBase("/auth/login"), "/motion/_svc/auth/login");
  for (const invalid of [
    "//outside.test/a",
    "/motion/../settings",
    "/motion?query",
    "/motion#hash",
  ]) {
    assert.throws(() => makeConfig({ MOTION_PUBLIC_BASE_PATH: invalid }), /INVALID_CONFIG/);
  }
  assert.throws(() => makeConfig({ AUTH_COOKIE_PREFIX: "bad;name" }), /INVALID_CONFIG/);
  assert.throws(
    () => makeConfig({ AUTH_COOKIE_PATH: "/motion; Domain=outside.test" }),
    /INVALID_CONFIG/,
  );
});

it("uses the navigation mount for transaction cookies when only a base is configured", () => {
  for (const base of ["/motion/_svc", "/motion"]) {
    const config = makeConfig({ MOTION_PUBLIC_BASE_PATH: base });
    const { serializeCookie, clearCookie, OIDC_TX_COOKIE_NAME, silentSignInCookieName } =
      authCookies(config);
    for (const name of [OIDC_TX_COOKIE_NAME, silentSignInCookieName("example")]) {
      assert.match(
        serializeCookie(name, "test", { secure: true, path: "/auth" }),
        /; Path=\/motion;/,
      );
      assert.match(clearCookie(name, true, "/auth"), /; Path=\/motion;/);
    }
    for (const path of ["/motion/editor?tab=1", "/motion/studios/game", "/motion#clip"]) {
      assert.equal(assertSafeReturnTo(path, base), path);
    }
    assert.equal(assertSafeReturnTo(base + "/auth/login", base), "/motion");
    assert.equal(assertSafeReturnTo(base + "/oauth/authorize?state=a&state=b", base), "/motion");
  }
});

it("requires Origin for mounted desktop exchanges and preserves standalone native requests", async () => {
  for (const base of ["", "/motion/_svc"]) {
    const config = makeConfig({ MOTION_PUBLIC_BASE_PATH: base });
    const app = createAuthRoutes({ config, store: new InMemoryAuthStore() });
    const exchange = (headers: Record<string, string>) =>
      app.request("/auth/desktop/exchange", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: "{}",
      });
    // A 400 means the request reached payload validation without consuming a handoff code.
    assert.equal((await exchange({})).status, base ? 403 : 400);
    assert.equal((await exchange({ origin: config.APP_PUBLIC_ORIGIN })).status, 400);
    assert.equal((await exchange({ origin: "https://other.example.test" })).status, 403);
  }
});

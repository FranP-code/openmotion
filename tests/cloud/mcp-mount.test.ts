import assert from "node:assert/strict";
import { it } from "node:test";
import { createBrowserSession, generatePkcePair, silentSessionName } from "../../src/auth/index.ts";
import { assertSafeReturnTo } from "../../src/auth/return-to.ts";
import { createApiFixture } from "./api-app.fixture.ts";

for (const base of ["", "/motion/_svc"]) {
  it(`discovers and calls the MCP service at ${base}/mcp through revocation`, async () => {
    const {
      config,
      app,
      authStore: store,
    } = createApiFixture({
      config: {
        AUTH_MODE: "oidc",
        ...(base && {
          MOTION_PUBLIC_BASE_PATH: "motion/_svc/",
          AUTH_COOKIE_PREFIX: "omm_",
          AUTH_COOKIE_PATH: "/motion",
        }),
        MCP_OAUTH_MODE: "proxy",
        MCP_OAUTH_ISSUER: "https://motion.example.test",
      },
    });
    const origin = config.APP_PUBLIC_ORIGIN;
    const service = origin + base;
    const studio = origin + (base ? "/motion" : "");
    const resource = service + "/mcp";
    const resourcePath = "/.well-known/oauth-protected-resource" + base + "/mcp";
    const issuerPath = "/.well-known/oauth-authorization-server" + base;
    const seeded = store.seedWorkspace({
      role: "editor",
      userId: config.DEV_USER_ID,
      workspaceId: config.DEV_WORKSPACE_ID,
    });
    const session = await createBrowserSession(store, {
      userId: seeded.user.id,
      workspaceId: seeded.workspace.id,
    });
    // Mirror the gateway. Only the two inserted discovery paths bypass prefix stripping.
    const request = (url: string, init?: RequestInit) => {
      const target = new URL(url, origin);
      assert.equal(target.origin, origin);
      if (![resourcePath, issuerPath].includes(target.pathname)) {
        assert.ok(target.pathname.startsWith(base + "/"), target.pathname);
        target.pathname = target.pathname.slice(base.length);
      }
      const headers = new Headers(init?.headers);
      headers.set("Host", target.host);
      return app.request(target.href, { ...init, headers });
    };
    const challenge = await request(resource);
    assert.equal(challenge.status, 401);
    assert.equal(
      challenge.headers.get("www-authenticate"),
      `Bearer resource_metadata="${origin + resourcePath}"`,
    );
    const { authGuidance } = await challenge.json();
    assert.equal(authGuidance.mcpUrl, resource);
    assert.equal(authGuidance.installGuideUrl, service + "/install.md");
    assert.equal(authGuidance.connectPageUrl, studio + "/mcp-setup");
    const prm = await (await request(authGuidance.resourceMetadataUrl)).json();
    assert.equal(prm.resource, resource);
    assert.deepEqual(prm.authorization_servers, [service]);
    const issuer = new URL(prm.authorization_servers[0]);
    const metadata = await (
      await request("/.well-known/oauth-authorization-server" + issuer.pathname.replace(/\/$/, ""))
    ).json();
    assert.equal(metadata.issuer, service);
    for (const [field, path] of Object.entries({
      authorization_endpoint: "authorize",
      token_endpoint: "token",
      registration_endpoint: "register",
      revocation_endpoint: "revoke",
    }))
      assert.equal(metadata[field], service + "/oauth/" + path);
    assert.deepEqual(
      await (await request(service + "/.well-known/oauth-protected-resource/mcp")).json(),
      prm,
    );
    assert.deepEqual(
      await (await request(service + "/.well-known/oauth-authorization-server")).json(),
      metadata,
    );
    if (!base) {
      assert.equal((await app.request(issuerPath + "/motion/_svc")).status, 404);
      assert.equal(
        (await app.request("/.well-known/oauth-protected-resource/motion/_svc/mcp")).status,
        404,
      );
    }

    const redirect = "http://127.0.0.1:4123/callback";
    const registration = await request(metadata.registration_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Local MCP",
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
      }),
    });
    assert.equal(registration.status, 201);
    const { client_id } = await registration.json();
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const query = new URLSearchParams({
      client_id,
      redirect_uri: redirect,
      response_type: "code",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      scope: "mcp:tools projects:read",
      resource,
      state: "local",
    });
    const authorize = metadata.authorization_endpoint + "?" + query;
    const login = await request(authorize);
    const location = new URL(login.headers.get("location")!, origin);
    assert.equal(location.pathname, base + "/auth/login");
    assert.equal(location.searchParams.get("returnTo"), authorize.slice(origin.length));
    const other = store.seedWorkspace({ userId: seeded.user.id });
    const cookieName = base ? "omm_session" : "om_session";
    const Cookie = `${cookieName}=${session.token}`;
    if (base) {
      const ignored = await request(authorize, {
        headers: { Cookie: `om_session=${session.token}` },
      });
      assert.equal(ignored.status, 302);
      const silent = await request(authorize, {
        headers: { Cookie: `${silentSessionName(config, {})}=${session.token}` },
      });
      assert.equal(silent.status, 200);
      assert.equal(
        assertSafeReturnTo(location.searchParams.get("returnTo"), base),
        authorize.slice(origin.length),
      );
    }
    const html = await (await request(authorize, { headers: { Cookie } })).text();
    const action = /<form method="POST" action="([^"]+)"/.exec(html)?.[1];
    assert.equal(action, base + "/oauth/authorize");
    assert.ok(html.includes(`href="${base}/design-system/ui.css"`));
    const consent = /name="consent_token" value="([^"]+)"/.exec(html);
    assert.ok(consent);
    query.set("consent_token", consent[1]);
    query.set("decision", "approve");
    assert.equal(html.includes('name="selected_workspace_id"'), !base);
    assert.equal(html.includes("换一个账号"), !base);
    if (base) {
      assert.ok(html.includes(seeded.workspace.name));
      for (const headers of [
        new Headers({ Cookie, "Sec-Fetch-Site": "same-origin" }),
        new Headers({ Cookie, Origin: origin, "Sec-Fetch-Site": "cross-site" }),
      ]) {
        assert.equal(
          (await request(action!, { method: "POST", headers, body: query })).status,
          403,
        );
      }
      const otherSession = await createBrowserSession(store, {
        userId: seeded.user.id,
        workspaceId: other.workspace.id,
      });
      const switched = await request(action!, {
        method: "POST",
        headers: { Cookie: `${cookieName}=${otherSession.token}`, Origin: origin },
        body: query,
      });
      assert.equal(switched.status, 403);
      const fresh = await (await request(authorize, { headers: { Cookie } })).text();
      query.set("consent_token", /name="consent_token" value="([^"]+)"/.exec(fresh)![1]);
      const changed = new URLSearchParams(query);
      changed.set("selected_workspace_id", other.workspace.id);
      assert.equal(
        (
          await request(action!, {
            method: "POST",
            headers: { Cookie, Origin: origin },
            body: changed,
          })
        ).status,
        403,
      );
    }
    const approved = await request(action!, {
      method: "POST",
      headers: { Cookie, Origin: origin },
      body: query,
    });
    assert.equal(approved.status, 302);
    const callback = new URL(approved.headers.get("location")!);
    assert.equal(callback.searchParams.get("iss"), service);
    const exchange = await request(metadata.token_endpoint, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: callback.searchParams.get("code")!,
        client_id,
        redirect_uri: redirect,
        code_verifier: codeVerifier,
        resource,
      }),
    });
    assert.equal(exchange.status, 200);
    const { access_token } = await exchange.json();
    const headers = new Headers({
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer " + access_token,
    });
    const rpc = (id: number, method: string, params: object) =>
      request(resource, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
    const init = await rpc(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "local", version: "1" },
    });
    assert.equal(init.status, 200);
    assert.ok((await init.json()).result.instructions.includes(service + "/install.md"));
    headers.set("Mcp-Session-Id", init.headers.get("mcp-session-id")!);
    const params = { name: "openmotion_get_project", arguments: {} };
    const call = await rpc(2, "tools/call", params);
    assert.equal(call.status, 200);
    assert.equal((await call.json()).result.structuredContent.workspaceId, seeded.workspace.id);
    const preview = await rpc(3, "tools/call", {
      name: "openmotion_open_preview",
      arguments: { target: "templates" },
    });
    assert.ok(
      (await preview.json()).result.structuredContent.previewUrl.startsWith(
        studio + "/?templates=1",
      ),
    );
    const revoked = await request(metadata.revocation_endpoint, {
      method: "POST",
      body: new URLSearchParams({ token: access_token }),
    });
    assert.equal(revoked.status, 200);
    assert.equal((await rpc(4, "tools/call", params)).status, 401);
  });
}

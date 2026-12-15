import type { Hono, Context } from "hono";
import { publicMcpUrls } from "../mcp/public-urls.ts";
import type { AuthEnv } from "./middleware.ts";
import {
  buildProtectedResourceMetadata,
  buildAuthorizationServerMetadata,
  type OAuth21Config,
} from "./oauth21.ts";

export function mountOAuthDiscovery(app: Hono<AuthEnv>, cfg: OAuth21Config) {
  const urls = publicMcpUrls(cfg.publicOrigin, cfg.serviceBase);
  const resource = (c: Context<AuthEnv>) => {
    c.header("Cache-Control", "public, max-age=300");
    return c.json(buildProtectedResourceMetadata(cfg), 200);
  };
  const issuer = (c: Context<AuthEnv>) => {
    if (cfg.mode !== "proxy") {
      return c.json(
        {
          code: "NOT_FOUND",
          error: "Authorization server metadata is delegated to the external OIDC issuer",
          issuer: cfg.issuer,
        },
        404,
      );
    }
    c.header("Cache-Control", "public, max-age=300");
    return c.json(buildAuthorizationServerMetadata(cfg), 200);
  };
  // The gateway preserves inserted discovery paths and strips the base from compatibility requests.
  app.get("/.well-known/oauth-protected-resource", resource);
  app.get("/.well-known/oauth-protected-resource/mcp", resource);
  app.get("/.well-known/oauth-authorization-server", issuer);
  app.get("/.well-known/oauth-authorization-server/mcp", issuer);
  if (cfg.serviceBase) {
    app.get(urls.resourcePath, resource);
    app.get(urls.authorizationPath, issuer);
  }
}

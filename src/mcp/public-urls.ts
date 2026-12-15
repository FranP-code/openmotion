import type { AuthContext } from "../contracts/auth.ts";
import { motionMountPath } from "../infra/public-base.ts";

// Discovery inserts the resource or issuer path *after* the well-known name.
export function publicMcpUrls(publicOrigin: string, base = "") {
  const origin = publicOrigin.replace(/\/$/, "");
  const studioPath = motionMountPath(base);
  const serviceUrl = origin + base;
  const resourcePath = `/.well-known/oauth-protected-resource${base}/mcp`;
  return {
    serverOrigin: origin,
    studioPath,
    studioUrl: origin + studioPath,
    serviceUrl,
    resourceUrl: `${serviceUrl}/mcp`,
    resourcePath,
    resourceMetadataUrl: origin + resourcePath,
    authorizationPath: `/.well-known/oauth-authorization-server${base}`,
  };
}

export function mcpConnectionDetails(urls: ReturnType<typeof publicMcpUrls>, auth: AuthContext) {
  const { serverOrigin, serviceUrl, studioUrl } = urls;
  const connectPageUrl = studioUrl + "/mcp-setup";
  return {
    serverOrigin,
    authMode: auth.authMode,
    workspaceId: auth.workspaceId,
    installGuideUrl: `${serviceUrl}/install.md`,
    installGuideAudience: "agent",
    connectPageUrl,
    hint: `Connected to ${serverOrigin} (workspace:${auth.workspaceId}). Verify that the MCP server origin and signed-in workspace match the target project URL. For user-facing setup help, open ${connectPageUrl}.`,
  };
}

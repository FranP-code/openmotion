import { expect, it } from "vitest";
import {
  agentConnectionGuideUrl,
  buildCloudIntegrationInfo,
  setupPrompt,
} from "../../../shared/integration";
import { cloudClientManualConnection, resolveDynamicMcpUrl } from "./mcpClients";

it.each(["", "/motion/_svc"])("uses discovered MCP links for the %s service", (base) => {
  const origin = "https://lane.example.test";
  const studio = origin + (base ? "/motion" : "");
  const service = origin + base;
  const info = buildCloudIntegrationInfo({
    publicOrigin: studio,
    serviceUrl: service,
    authorizationServerUrl: service,
    resourceMetadataUrl: origin + "/.well-known/oauth-protected-resource" + base + "/mcp",
    version: "1",
    authMode: "oidc",
    tools: [],
  });

  const url = resolveDynamicMcpUrl(info, origin);
  expect(url).toBe(service + "/mcp");
  expect(JSON.parse(cloudClientManualConnection("doubao", url!)).url).toBe(url);
  expect(agentConnectionGuideUrl(info)).toBe(service + "/install.md");
  expect(setupPrompt(info, "codex", "en")).toContain(studio + "/mcp-setup");
});

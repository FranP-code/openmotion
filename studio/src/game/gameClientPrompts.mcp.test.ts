import { expect, it } from "vitest";
import { gameTemplatePath } from "../../../shared/game-contract";
import { buildCloudIntegrationInfo } from "../../../shared/integration";
import {
  buildGameConnectPrompt,
  buildOfficialTemplateRemixPrompt,
  resolveGameMcpEndpoints,
} from "./gameClientPrompts";

it.each(["", "/motion/_svc"])("keeps Studio and service links separate for %s", (base) => {
  const origin = "https://game.example.test";
  const studio = origin + (base ? "/motion" : "");
  const service = origin + base;
  const endpoints = resolveGameMcpEndpoints(
    buildCloudIntegrationInfo({
      publicOrigin: studio,
      serviceUrl: service,
      version: "1",
      authMode: "oidc",
      tools: [],
    }),
  );
  expect(endpoints.mcpUrl).toBe(service + "/mcp");
  expect(endpoints.installGuideUrl).toBe(service + "/install.md");
  for (const locale of ["en", "zh-CN"] as const) {
    const connect = buildGameConnectPrompt({ ...endpoints, clientId: "codex", locale });
    const remix = buildOfficialTemplateRemixPrompt({
      ...endpoints,
      templateId: "demo",
      title: "Example",
      locale,
    });
    expect(connect).toContain(studio + "/mcp-setup");
    expect(remix).toContain(service + gameTemplatePath("demo"));
    for (const prompt of [connect, remix]) {
      expect(prompt).toContain(endpoints.mcpUrl);
      expect(prompt).toContain(endpoints.installGuideUrl);
    }
  }
});

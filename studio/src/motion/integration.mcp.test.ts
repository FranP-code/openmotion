import { expect, it } from "vitest";
import {
  agentConnectionGuideUrl,
  buildCloudIntegrationInfo,
  reviewPromptConnection,
  setupPrompt,
  transcriptExamplePrompt,
} from "../../../shared/integration";
import { designProjectPrompt } from "../../../shared/design-project";
import { projectAgentPrompt } from "../../../shared/project-agent-prompt";
import { reviewCommentsPrompt } from "../../../shared/review-comments";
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
    workspaceId: "ws-test",
    authMode: "oidc",
    tools: [],
  });

  const url = resolveDynamicMcpUrl(info, origin);
  expect(url).toBe(service + "/mcp");
  expect(JSON.parse(cloudClientManualConnection("doubao", url!)).url).toBe(url);
  expect(agentConnectionGuideUrl(info)).toBe(service + "/install.md");
  expect(setupPrompt(info, "codex", "en")).toContain(studio + "/mcp-setup");

  const project = { id: "demo", title: "Example" };
  const review = reviewCommentsPrompt({ ...reviewPromptConnection(info), projectId: project.id });
  expect(review).toContain("Studio: " + studio + "\n");
  for (const locale of ["en", "zh-CN"] as const) {
    const brief = projectAgentPrompt(info, project, locale);
    const transcript = transcriptExamplePrompt(info, locale);
    const design = designProjectPrompt(
      { ...project, revision: "r1", scenario: "prototype" },
      undefined,
      { integration: info, language: locale },
    );
    expect(brief).toContain(studio + "/#project/demo");
    expect(transcript).toContain(studio + "/#project/SELECTED_PROJECT_ID");
    expect(design).toContain(studio + "\n");
    for (const prompt of [brief, transcript, design, review]) {
      expect(prompt).toContain(service + "/mcp");
      expect(prompt).toContain(service + "/install.md");
      if (base) expect(prompt).not.toMatch(/https:\/\/lane\.example\.test\/(?!motion\b)/);
    }
  }
});

import { parseSafeHttpUrl } from "../../../shared/opendesign-urls";
import prompts from "./gamePromptTemplates.json";
import { gameTemplatePath } from "../../../shared/game-contract";
import type { GameGenre, GameSetting, GameStyle } from "../../../shared/game-contract";
import type { IntegrationInfo } from "../../../shared/integration";
import {
  cloudMcpConflictPolicy,
  cloudMcpConflictPolicyZh,
  compactCloudMcpConflictPolicy,
} from "../../../shared/cloud-mcp-connection-policy.ts";
import { resolveDynamicMcpUrl, type GameMcpClientId } from "../motion/mcpClients";

/** Prompts above this threshold degrade to launching an empty client session + paste hint (never blank/error). */
export const MAX_PROTOCOL_PROMPT_CHARS = 3200;

export type PromptLocale = "zh-CN" | "en";

export type ClientLaunchAction = {
  uri: string;
  degradedToEmptySession: boolean;
};

export type GameConnectPromptInput = {
  mcpUrl: string;
  installGuideUrl: string;
  clientId: GameMcpClientId;
  locale: PromptLocale;
};

export type NewGamePromptInput = {
  mcpUrl: string;
  installGuideUrl: string;
  brief: string;
  genre?: GameGenre | null;
  style?: GameStyle | null;
  setting?: GameSetting | null;
  orientation: "landscape" | "portrait";
  playableAd?: boolean;
  locale: PromptLocale;
};

export type OfficialTemplateRemixPromptInput = {
  mcpUrl: string;
  installGuideUrl: string;
  templateId: string;
  title: string;
  genre?: GameGenre | null;
  style?: GameStyle | null;
  setting?: GameSetting | null;
  orientation?: "landscape" | "portrait";
  customNotes?: string;
  locale: PromptLocale;
};

export type CommunityInspirationPromptInput = {
  mcpUrl: string;
  installGuideUrl: string;
  title: string;
  author: string;
  postUrl?: string;
  description?: string;
  genre?: GameGenre | null;
  style?: GameStyle | null;
  orientation?: "landscape" | "portrait";
  customNotes?: string;
  structuredBrief?: unknown;
  locale: PromptLocale;
};

function resolveDynamicOrigin(
  info: IntegrationInfo | null | undefined,
  fallbackOrigin?: string,
): string {
  const mcpUrl = resolveDynamicMcpUrl(info, fallbackOrigin);
  if (mcpUrl) {
    try {
      return new URL(mcpUrl).origin;
    } catch {
      return mcpUrl.replace(/\/mcp\/?$/, "");
    }
  }
  if (fallbackOrigin) return fallbackOrigin.replace(/\/+$/, "");
  if (
    typeof window !== "undefined" &&
    window.location?.origin &&
    window.location.origin !== "null"
  ) {
    return window.location.origin.replace(/\/+$/, "");
  }
  return "";
}

function resolveDynamicInstallGuideUrl(
  info: IntegrationInfo | null | undefined,
  fallbackOrigin?: string,
): string {
  const origin = resolveDynamicOrigin(info, fallbackOrigin);
  return origin ? `${origin}/install.md` : "/install.md";
}

export function resolveGameMcpEndpoints(
  info: IntegrationInfo | null | undefined,
  fallbackOrigin?: string,
): { origin: string; mcpUrl: string; installGuideUrl: string } {
  const origin = resolveDynamicOrigin(info, fallbackOrigin);
  const mcpUrl = resolveDynamicMcpUrl(info, origin) ?? (origin ? `${origin}/mcp` : "/mcp");
  const installGuideUrl = resolveDynamicInstallGuideUrl(info, origin);
  return { origin, mcpUrl, installGuideUrl };
}

export function gamePromptLocale(locale: string): PromptLocale {
  return Object.hasOwn(prompts, locale) ? (locale as PromptLocale) : "en";
}

const conflictPolicies = (locale: PromptLocale) => ({
  conflictPolicy: locale === "zh-CN" ? cloudMcpConflictPolicyZh : cloudMcpConflictPolicy,
  compactConflictPolicy: compactCloudMcpConflictPolicy,
});

function renderPrompt(template: string, values: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (placeholder, key: string) => values[key] ?? placeholder);
}

function promptPreamble(input: { locale: PromptLocale; mcpUrl: string; installGuideUrl: string }) {
  return renderPrompt(prompts[input.locale].preamble, {
    ...input,
    ...conflictPolicies(input.locale),
  });
}

export function buildGameConnectPrompt(input: GameConnectPromptInput): string {
  const copy = prompts[input.locale];
  const mcpOrigin = parseSafeHttpUrl(input.mcpUrl)?.origin;
  const prompt = renderPrompt(copy.connect, {
    mcpUrl: input.mcpUrl,
    installGuideUrl: input.installGuideUrl,
    setupPageUrl: mcpOrigin ? `${mcpOrigin}/mcp-setup` : "/mcp-setup",
    client: copy.clients[input.clientId],
    ...conflictPolicies(input.locale),
  });
  return input.clientId === "workbuddy" ? `${prompt}\n${copy.workBuddyHint}` : prompt;
}

export function buildNewGamePrompt(input: NewGamePromptInput): string {
  const copy = prompts[input.locale];
  return [
    promptPreamble(input),
    "",
    renderPrompt(copy.createHeading, { brief: input.brief.trim() }),
    ...(input.genre ? [renderPrompt(copy.genre, { genre: input.genre })] : []),
    ...(input.style ? [renderPrompt(copy.style, { style: input.style })] : []),
    ...(input.setting ? [renderPrompt(copy.setting, { setting: input.setting })] : []),
    copy.orientation[input.orientation],
    ...(input.playableAd ? [copy.playableAd] : []),
    "",
    copy.execution,
  ].join("\n");
}

export function buildOfficialTemplateRemixPrompt(input: OfficialTemplateRemixPromptInput): string {
  const copy = prompts[input.locale];
  const origin =
    parseSafeHttpUrl(input.mcpUrl)?.origin ??
    input.mcpUrl.replace(/\/mcp\/?$/, "").replace(/\/+$/, "");
  const notes = input.customNotes?.trim();
  return [
    promptPreamble(input),
    renderPrompt(copy.officialHeading, { title: input.title }),
    ...(input.orientation ? [copy.officialOrientation[input.orientation]] : []),
    renderPrompt(copy.officialBody, {
      templateId: input.templateId,
      templateUrl: origin + gameTemplatePath(input.templateId),
    }),
    notes ? renderPrompt(copy.officialWithNotes, { notes }) : copy.officialWithoutNotes,
  ].join("\n");
}

export function buildCommunityInspirationPrompt(input: CommunityInspirationPromptInput): string {
  const copy = prompts[input.locale];
  const notes = input.customNotes?.trim();
  const attribution = input.postUrl ? `${input.author} (${input.postUrl})` : input.author;
  const compactBrief = input.structuredBrief
    ? JSON.stringify(input.structuredBrief, null, 2).slice(0, 1100)
    : null;
  return [
    promptPreamble(input),
    "",
    renderPrompt(copy.communityHeading, { title: input.title, attribution }),
    ...(input.description
      ? [renderPrompt(copy.communityDescription, { description: input.description })]
      : []),
    ...(notes ? [renderPrompt(copy.communityNotes, { notes })] : []),
    "",
    renderPrompt(copy.communityBody, { title: input.title, author: input.author }),
    ...(compactBrief ? ["", copy.communityBrief, compactBrief] : []),
  ].join("\n");
}

export function buildClientLaunchAction(
  clientId: GameMcpClientId,
  prompt: string,
): ClientLaunchAction | null {
  const tooLong = prompt.length > MAX_PROTOCOL_PROMPT_CHARS;
  if (clientId === "codex") {
    return {
      uri: tooLong ? "codex://new" : `codex://new?prompt=${encodeURIComponent(prompt)}`,
      degradedToEmptySession: tooLong,
    };
  }
  if (clientId === "cursor") {
    return {
      uri: tooLong
        ? "cursor://anysphere.cursor-deeplink/prompt"
        : `cursor://anysphere.cursor-deeplink/prompt?text=${encodeURIComponent(prompt)}`,
      degradedToEmptySession: tooLong,
    };
  }
  if (clientId === "claude") {
    return {
      uri: tooLong ? "claude://new" : `claude://new?prompt=${encodeURIComponent(prompt)}`,
      degradedToEmptySession: tooLong,
    };
  }
  return null;
}

export type GameClientConfigSnippet = {
  mcpUrl: string;
  installGuideUrl: string;
  codexCli: string;
  claudeCli: string;
  dshYaml: string;
  cursorJson: string;
  workbuddyPath: string;
  workbuddyOauthJson: string;
  workbuddyPatJson: string;
  doubaoJson: string;
  claudeDesktopGuide: string;
  genericJson: string;
};

/** Generate dynamic, zero-hardcoded-domain setup snippets for every supported Stage 1 client. */
export function buildGameClientConfigs(
  info: IntegrationInfo | null | undefined,
  locale: PromptLocale,
  fallbackOrigin?: string,
): GameClientConfigSnippet {
  const { mcpUrl, installGuideUrl } = resolveGameMcpEndpoints(info, fallbackOrigin);
  const quotedUrl = `'${mcpUrl.replaceAll("'", "'\"'\"'")}'`;

  const codexCli = [
    `codex mcp add openmotion --url ${quotedUrl}`,
    `codex mcp login openmotion`,
    `codex mcp get openmotion`,
  ].join("\n");

  const claudeCli = [
    `claude mcp add --transport http --scope user openmotion ${quotedUrl}`,
    `claude mcp login openmotion`,
    `claude mcp get openmotion`,
  ].join("\n");

  const dshYaml = [
    "- insert:",
    "    - id: mcp-openmotion",
    "      name: '@deepseek-ai/dsh-mcp-client'",
    "      config:",
    "        serverName: openmotion",
    "        transport: streamable-http",
    `        url: ${JSON.stringify(mcpUrl)}`,
    "        headers:",
    '          Authorization: "Bearer ${OPENMOTION_TOKEN}"',
    "        failOnStartupError: true",
    "        toolCallTimeoutMs: 180000",
  ].join("\n");

  const cursorJson = JSON.stringify(
    {
      mcpServers: {
        openmotion: {
          url: mcpUrl,
        },
      },
    },
    null,
    2,
  );

  const workbuddyOauthJson = JSON.stringify(
    {
      mcpServers: {
        openmotion: {
          type: "http",
          url: mcpUrl,
        },
      },
    },
    null,
    2,
  );

  const workbuddyPatJson = JSON.stringify(
    {
      mcpServers: {
        openmotion: {
          type: "http",
          url: mcpUrl,
          headers: {
            Authorization: "Bearer ${OPENMOTION_TOKEN}",
          },
        },
      },
    },
    null,
    2,
  );

  const doubaoJson = JSON.stringify(
    {
      name: "OpenGame / OpenDesign Cloud MCP",
      transport: "streamable-http",
      url: mcpUrl,
      authentication: ["oauth2", "bearer_pat"],
      headers: {
        Authorization: "Bearer ${OPENMOTION_TOKEN}",
      },
    },
    null,
    2,
  );

  const claudeDesktopGuide = renderPrompt(prompts[locale].desktop, { mcpUrl });

  const genericJson = JSON.stringify(
    {
      mcpServers: {
        openmotion: {
          type: "http",
          url: mcpUrl,
          headers: {
            Authorization: "Bearer ${OPENMOTION_TOKEN}",
          },
        },
      },
    },
    null,
    2,
  );

  return {
    mcpUrl,
    installGuideUrl,
    codexCli,
    claudeCli,
    dshYaml,
    cursorJson,
    workbuddyPath: "~/.workbuddy-ai/mcp.json",
    workbuddyOauthJson,
    workbuddyPatJson,
    doubaoJson,
    claudeDesktopGuide,
    genericJson,
  };
}

import { serviceUrl } from "../../../shared/motion-service-url";
import {
  isStreamableHttpTransport,
  supportsChatgptCloud,
  type IntegrationHost,
  type IntegrationInfo,
} from "../../../shared/integration";
import type { Translate } from "@/shell/i18n";

export const mcpClients = [
  { id: "codex", name: "Codex", brand: "codex", host: "codex" },
  { id: "claude", name: "Claude Code", brand: "claude-code", host: "claude" },
  { id: "desktop", name: "Claude Desktop", brand: "claude-desktop", host: "mcp" },
  { id: "cursor", name: "Cursor", brand: "cursor-agent", host: "mcp" },
  { id: "deepseek", name: "DeepSeek Harness", brand: "deepseek", host: "deepseek" },
  { id: "workbuddy", name: "WorkBuddy", brand: "codebuddy", host: "mcp" },
  { id: "doubao", name: "Doubao Work", brand: "doubao", host: "mcp" },
  { id: "chatgpt", name: "ChatGPT", brand: "openai", host: "chatgpt" },
  { id: "mcp", name: "Other MCP clients", brand: "mcp", host: "mcp" },
] as const satisfies readonly { id: string; name: string; brand: string; host: IntegrationHost }[];

export type McpClient = (typeof mcpClients)[number]["id"];

const cloudSetupClientOrder = [
  "codex",
  "claude",
  "cursor",
  "deepseek",
  "workbuddy",
  "doubao",
  "desktop",
  "mcp",
] as const;

export const cloudSetupClients = cloudSetupClientOrder.map((id) =>
  mcpClients.find(
    (client): client is Exclude<(typeof mcpClients)[number], { id: "chatgpt" }> => client.id === id,
  )!,
);

export type GameMcpClientId = (typeof cloudSetupClients)[number]["id"];

export function workbuddyTrustNote(t: Translate, patEnabled: boolean): string {
  return t(
    patEnabled
      ? "WorkBuddy reads {path}. After adding openmotion, click MCP Server Management → openmotion → Trust. If OAuth fails, expand Manual setup for the Personal Access Token (PAT) fallback."
      : "WorkBuddy reads {path}. After adding openmotion, click MCP Server Management → openmotion → Trust.",
    { path: "~/.workbuddy-ai/mcp.json" },
  );
}

export function cloudClientManualConnection(client: "workbuddy" | "doubao", url: string): string {
  const headers = { Authorization: "Bearer ${OPENMOTION_TOKEN}" };
  const config =
    client === "workbuddy"
      ? { mcpServers: { openmotion: { type: "http", url, headers } } }
      : {
          name: "OpenMotion Cloud MCP",
          transport: "streamable-http",
          url,
          authentication: ["oauth2", "bearer_pat"],
          headers,
        };
  return JSON.stringify(config, null, 2);
}
type Client = (typeof mcpClients)[number];

export function supportsLocalConnection(
  client: Client,
): client is Exclude<Client, { host: "chatgpt" }> {
  return client.host !== "chatgpt" && client.id !== "workbuddy" && client.id !== "doubao";
}

export function supportsConnection(
  client: (typeof mcpClients)[number],
  info: IntegrationInfo | null | undefined,
): boolean {
  if (client.host !== "chatgpt") return true;
  return supportsChatgptCloud(info);
}

function encodeBase64Utf8(json: string): string | null {
  try {
    const bytes = new TextEncoder().encode(json);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  } catch {
    return null;
  }
}

/**
 * Resolve the active Cloud MCP endpoint URL dynamically from discovery info or current browser origin.
 * Never hardcodes a production domain.
 */
export function resolveDynamicMcpUrl(
  info: IntegrationInfo | null | undefined,
  fallbackOrigin?: string,
): string | null {
  if (info && isStreamableHttpTransport(info.transport) && info.transport.url) {
    return info.transport.url;
  }
  const rawOrigin =
    fallbackOrigin ??
    info?.previewUrl ??
    (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
      ? window.location.origin
      : null);
  if (!rawOrigin) return null;
  try {
    return serviceUrl(`${new URL(rawOrigin).origin}/mcp`);
  } catch {
    return null;
  }
}

/** Local stdio launcher only. Cloud setup must use the safe Agent prompt or manual config:
 * the browser cannot inspect or back up the host's existing MCP settings. */
export function buildLocalCursorMcpInstallDeeplink(
  info: IntegrationInfo | null | undefined,
): string | null {
  if (info && info.transport.type === "stdio" && info.deployment?.type !== "docker") {
    const encoded = encodeBase64Utf8(
      JSON.stringify({
        command: info.transport.command,
        args: info.transport.args,
        env: info.transport.env,
      }),
    );
    return encoded
      ? `cursor://anysphere.cursor-deeplink/mcp/install?name=openmotion&config=${encodeURIComponent(encoded)}`
      : null;
  }
  return null;
}

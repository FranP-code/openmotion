import { Button } from "open-design-ui/button";
import { useI18n } from "@/shell/i18n";
import { RemixIcon } from "../icons/RemixIcons";
import type { GameMcpClientId } from "../motion/mcpClients";
import type { buildGameClientConfigs } from "./gameClientPrompts";

export function GameAgentSetup({
  clientId,
  mcpUrl,
  configs,
  open,
  onCopyConfig,
  onOpenAccountTokens,
}: {
  clientId: GameMcpClientId;
  mcpUrl: string;
  configs: ReturnType<typeof buildGameClientConfigs>;
  open: boolean;
  onCopyConfig: (snippet: string, label: string) => Promise<void>;
  onOpenAccountTokens?: () => void;
}) {
  const { t } = useI18n();
  return (
    <details className="om-game-launch-setup" open={open}>
      <summary>
        <span>
          {t("Cloud MCP setup & configuration ({endpoint})", {
            endpoint: mcpUrl,
          })}
        </span>
        <RemixIcon name="arrow-down-s-line" size={16} />
      </summary>

      <div className="om-game-launch-setup-body">
        <p className="om-muted">
          {t(
            "You can keep using local OpenMotion. Check for existing MCP entries before applying this setup. Back up existing settings and replace a same-name conflict only with your explicit consent. Keep plugins installed; use a separate profile if tools conflict.",
          )}
        </p>
        {clientId === "cursor" && (
          <>
            <pre className="om-game-launch-code">{configs.cursorJson}</pre>
            <div className="om-game-launch-setup-actions">
              <Button
                type="button"
                variant="plain"
                className="om-game-launch-cta-secondary"
                onClick={() => void onCopyConfig(configs.cursorJson, t("Cursor config"))}
              >
                <RemixIcon name="file-copy-line" size={14} />
                <span>{t("Copy configuration")}</span>
              </Button>
            </div>
          </>
        )}

        {clientId === "codex" && (
          <>
            <pre className="om-game-launch-code">{configs.codexCli}</pre>
            <div className="om-game-launch-setup-actions">
              <Button
                type="button"
                variant="plain"
                className="om-game-launch-cta-secondary"
                onClick={() => void onCopyConfig(configs.codexCli, t("Codex commands"))}
              >
                <RemixIcon name="file-copy-line" size={14} />
                <span>{t("Copy commands")}</span>
              </Button>
            </div>
          </>
        )}

        {clientId === "claude" && (
          <>
            <p className="om-muted">
              {t(
                "Register the Streamable HTTP MCP server in your terminal, then paste the prompt above in Claude Code.",
              )}
            </p>
            <pre className="om-game-launch-code">{configs.claudeCli}</pre>
            <div className="om-game-launch-setup-actions">
              <Button
                type="button"
                variant="plain"
                className="om-game-launch-cta-secondary"
                onClick={() => void onCopyConfig(configs.claudeCli, t("Claude Code commands"))}
              >
                <RemixIcon name="file-copy-line" size={14} />
                <span>{t("Copy commands")}</span>
              </Button>
            </div>
          </>
        )}

        {clientId === "deepseek" && (
          <>
            <p className="om-muted">
              {t(
                "DeepSeek Harness connects via Streamable HTTP + Personal Access Token (OPENMOTION_TOKEN). Generate a token in Account Settings and merge this YAML snippet.",
              )}
            </p>
            <pre className="om-game-launch-code" data-testid="dsh-pat-config">
              {configs.dshYaml}
            </pre>
            <div className="om-game-launch-setup-actions">
              <Button
                type="button"
                variant="plain"
                className="om-game-launch-cta-secondary"
                onClick={() => void onCopyConfig(configs.dshYaml, t("DSH YAML config"))}
              >
                <RemixIcon name="file-copy-line" size={14} />
                <span>{t("Copy YAML config")}</span>
              </Button>
              {onOpenAccountTokens && (
                <Button
                  type="button"
                  variant="plain"
                  className="om-game-launch-cta-secondary"
                  data-testid="dsh-pat-settings-link"
                  onClick={onOpenAccountTokens}
                >
                  <RemixIcon name="lock-line" size={14} />
                  <span>{t("Account Settings → Personal Access Token")}</span>
                </Button>
              )}
            </div>
          </>
        )}

        {clientId === "workbuddy" && (
          <>
            <div className="om-game-launch-highlight" data-testid="workbuddy-pat-fallback">
              <div className="om-game-launch-highlight-copy">
                <strong>{t("WorkBuddy setup & PAT fallback")}</strong>
                <span className="om-muted">
                  {t(
                    "Config file path: {path}. After adding openmotion, open MCP Server Management → openmotion → Trust to activate it. If OAuth fails in WorkBuddy, use the Personal Access Token (PAT) config below.",
                    {
                      path: configs.workbuddyPath,
                    },
                  )}
                </span>
              </div>
              {onOpenAccountTokens && (
                <Button
                  type="button"
                  variant="plain"
                  className="om-game-launch-cta-primary"
                  data-testid="workbuddy-pat-settings-link"
                  onClick={onOpenAccountTokens}
                >
                  <RemixIcon name="lock-line" size={14} />
                  <span>{t("Generate PAT")}</span>
                </Button>
              )}
            </div>
            <strong className="om-subtitle">
              {t("Option 1: Streamable HTTP with PAT (Recommended fallback)")}
            </strong>
            <pre className="om-game-launch-code">{configs.workbuddyPatJson}</pre>
            <strong className="om-subtitle">{t("Option 2: Streamable HTTP with OAuth 2.1")}</strong>
            <pre className="om-game-launch-code">{configs.workbuddyOauthJson}</pre>
            <div className="om-game-launch-setup-actions">
              <Button
                type="button"
                variant="plain"
                className="om-game-launch-cta-secondary"
                onClick={() =>
                  void onCopyConfig(configs.workbuddyPatJson, t("WorkBuddy PAT config"))
                }
              >
                <RemixIcon name="file-copy-line" size={14} />
                <span>{t("Copy PAT config")}</span>
              </Button>
              <Button
                type="button"
                variant="plain"
                className="om-game-launch-cta-secondary"
                onClick={() =>
                  void onCopyConfig(configs.workbuddyOauthJson, t("WorkBuddy OAuth config"))
                }
              >
                <RemixIcon name="file-copy-line" size={14} />
                <span>{t("Copy OAuth config")}</span>
              </Button>
            </div>
          </>
        )}

        {clientId === "doubao" && (
          <>
            <div className="om-game-launch-highlight" data-testid="doubao-http-guide">
              <div className="om-game-launch-highlight-copy">
                <strong>{t("Doubao Work Streamable HTTP checklist")}</strong>
                <span className="om-muted">
                  {t(
                    "Connect using Streamable HTTP transport with OAuth 2.1 or a Personal Access Token Bearer header.",
                  )}
                </span>
              </div>
            </div>
            <ol className="om-game-launch-checklist">
              <li>{t("Transport type: Streamable HTTP")}</li>
              <li>{t("Endpoint URL: {endpoint}", { endpoint: mcpUrl })}</li>
              <li>{t("Auth: OAuth 2.1 auto-discovery or Authorization: Bearer <PAT>")}</li>
            </ol>
            <pre className="om-game-launch-code">{configs.doubaoJson}</pre>
            <div className="om-game-launch-setup-actions">
              <Button
                type="button"
                variant="plain"
                className="om-game-launch-cta-secondary"
                onClick={() => void onCopyConfig(configs.doubaoJson, t("Doubao Work config"))}
              >
                <RemixIcon name="file-copy-line" size={14} />
                <span>{t("Copy configuration")}</span>
              </Button>
              {onOpenAccountTokens && (
                <Button
                  type="button"
                  variant="plain"
                  className="om-game-launch-cta-secondary"
                  onClick={onOpenAccountTokens}
                >
                  <RemixIcon name="lock-line" size={14} />
                  <span>{t("Account Settings → Personal Access Token")}</span>
                </Button>
              )}
            </div>
          </>
        )}

        {clientId === "desktop" && (
          <>
            <p className="om-muted">
              {t(
                "If you still want to browse game templates or search free 2D/3D assets in Claude Desktop, add a manual Custom Connector below:",
              )}
            </p>
            <pre className="om-game-launch-code">{configs.claudeDesktopGuide}</pre>
            <div className="om-game-launch-setup-actions">
              <Button
                type="button"
                variant="plain"
                className="om-game-launch-cta-secondary"
                onClick={() =>
                  void onCopyConfig(configs.claudeDesktopGuide, t("Connector instructions"))
                }
              >
                <RemixIcon name="file-copy-line" size={14} />
                <span>{t("Copy connector instructions")}</span>
              </Button>
            </div>
          </>
        )}

        {clientId === "mcp" && (
          <>
            <p className="om-muted">
              {t(
                "Merge this Streamable HTTP configuration into VS Code, Windsurf, or any MCP-compatible client, and supply a Personal Access Token if your client does not support OAuth 2.1.",
              )}
            </p>
            <pre className="om-game-launch-code">{configs.genericJson}</pre>
            <div className="om-game-launch-setup-actions">
              <Button
                type="button"
                variant="plain"
                className="om-game-launch-cta-secondary"
                onClick={() => void onCopyConfig(configs.genericJson, t("MCP config"))}
              >
                <RemixIcon name="file-copy-line" size={14} />
                <span>{t("Copy configuration")}</span>
              </Button>
              {onOpenAccountTokens && (
                <Button
                  type="button"
                  variant="plain"
                  className="om-game-launch-cta-secondary"
                  onClick={onOpenAccountTokens}
                >
                  <RemixIcon name="lock-line" size={14} />
                  <span>{t("Account Settings → Personal Access Token")}</span>
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </details>
  );
}

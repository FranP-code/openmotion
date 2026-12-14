import { Button } from "open-design-ui/button";
import { IconButton } from "open-design-ui/icon-button";
import { Tooltip } from "../../components/ui/Tooltip";
import { useRef, useState, type FormEvent } from "react";
import { RemixIcon } from "../../icons/RemixIcons";
import { useI18n } from "@/shell/i18n";
import { Select } from "../../components/ui/Select";
import { useMountEffect } from "../../hooks/useMountEffect";
import { useToast } from "../../hooks/useToast";
import { gatewayRequest } from "../../motion/gatewayClient";

export interface PersonalAccessTokenRecord {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

const DEFAULT_PAT_SCOPES = [
  "projects:read",
  "projects:write",
  "assets:read",
  "assets:write",
  "exports:write",
  "media:generate",
  "mcp:tools",
] as const;
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleDateString();
}

export function WorkspaceTokens({
  switchingWorkspace,
  showToast,
}: {
  switchingWorkspace: boolean;
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  const { t } = useI18n();
  const mounted = useRef(true);
  const latestRead = useRef(0);
  const [tokens, setTokens] = useState<PersonalAccessTokenRecord[] | null>(null);
  const [tokensError, setTokensError] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [tokenExpiryDays, setTokenExpiryDays] = useState("90");
  const [creatingToken, setCreatingToken] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [createdToken, setCreatedToken] = useState<{ token: string; name: string } | null>(null);

  async function loadTokens() {
    if (!mounted.current) return;
    const request = ++latestRead.current;
    try {
      const response = await gatewayRequest<{ tokens: PersonalAccessTokenRecord[] }>("tokens");
      if (request !== latestRead.current) return;
      setTokens(Array.isArray(response.tokens) ? response.tokens : []);
      setTokensError(false);
    } catch {
      if (request === latestRead.current) setTokensError(true);
    }
  }

  useMountEffect(() => {
    mounted.current = true;
    void loadTokens();
    return () => {
      mounted.current = false;
      latestRead.current++;
    };
  });

  function notify(message: string, tone: "info" | "error") {
    if (mounted.current) showToast(message, tone);
  }

  async function createToken(event: FormEvent) {
    event.preventDefault();
    const trimmed = tokenName.trim();
    if (!trimmed) {
      notify(t("Enter a name for this token"), "error");
      return;
    }
    setCreatingToken(true);
    try {
      const expiresInDays = tokenExpiryDays === "never" ? undefined : Number(tokenExpiryDays);
      // Omit explicit `scopes` so `createPat()` intersects DEFAULT_PAT_SCOPES with the user's live workspace role (incl. viewers).
      const response = await gatewayRequest<{
        id?: string;
        name?: string;
        token: string;
        scopes?: string[];
        record?: PersonalAccessTokenRecord;
      }>("tokens", "POST", {
        name: trimmed,
        ...(expiresInDays ? { expiresInDays } : {}),
      });
      if (!mounted.current) return;
      setCreatedToken({
        token: response.token,
        name: response.name ?? response.record?.name ?? trimmed,
      });
      setTokenName("");
      await loadTokens();
      notify(t("Personal access token created"), "info");
    } catch (error) {
      notify(error instanceof Error ? error.message : t("Could not create token"), "error");
    } finally {
      setCreatingToken(false);
    }
  }

  async function revokeToken(id: string) {
    setRevokingId(id);
    try {
      await gatewayRequest(`tokens/${encodeURIComponent(id)}`, "DELETE");
      await loadTokens();
      notify(t("Token revoked"), "info");
    } catch (error) {
      notify(error instanceof Error ? error.message : t("Could not revoke token"), "error");
    } finally {
      setRevokingId(null);
    }
  }

  async function copyCreatedToken() {
    if (!createdToken) return;
    try {
      await navigator.clipboard.writeText(createdToken.token);
      notify(t("Token copied"), "info");
    } catch {
      notify(t("Could not copy token"), "error");
    }
  }

  const activeTokens = (tokens ?? []).filter((item) => !item.revokedAt);

  return (
    <section
      id="account-tokens"
      className="om-settings-section"
      aria-label={t("Personal access tokens")}
      inert={switchingWorkspace}
    >
      <div className="om-settings-row">
        <div>
          <h2 className="om-subtitle">{t("Personal access tokens")}</h2>
          <p className="om-muted">
            {t(
              "Use a Bearer token to connect external MCP Agents over Streamable HTTP (/mcp) when OAuth 2.1 is unavailable.",
            )}
          </p>
        </div>
        <Tooltip label={t("Refresh tokens")} wrap>
          <IconButton
            variant="ghost"
            className="motion-icon-button"
            aria-label={t("Refresh tokens")}
            onClick={() => void loadTokens()}
            icon={<RemixIcon name="refresh-line" size={17} />}
          />
        </Tooltip>
      </div>

      {createdToken && (
        <div className="om-card om-card-stack" role="status" data-pat-created="true">
          <div className="om-settings-row">
            <strong>
              {t("Copy your new token now")} · {createdToken.name}
            </strong>
            <div className="om-settings-actions">
              <Button
                variant="ghost"
                className="om-button h-auto"
                data-primary
                onClick={() => void copyCreatedToken()}
              >
                <RemixIcon name="file-copy-line" size={15} />
                {t("Copy token")}
              </Button>
              <IconButton
                variant="ghost"
                className="motion-icon-button"
                aria-label={t("Dismiss")}
                onClick={() => setCreatedToken(null)}
                icon={<RemixIcon name="close-line" size={16} />}
              />
            </div>
          </div>
          <p className="om-muted">
            {t("For security, this token is shown once and cannot be retrieved later.")}
          </p>
          <code className="om-inset">{createdToken.token}</code>
        </div>
      )}

      <form className="om-card om-card-stack" onSubmit={(event) => void createToken(event)}>
        <div className="om-settings-row">
          <label className="om-label" style={{ flex: 1 }}>
            {t("Token name")}
            <span className="om-field">
              <input
                type="text"
                value={tokenName}
                onChange={(event) => setTokenName(event.target.value)}
                placeholder={t("e.g. Cursor laptop or CI runner")}
                aria-label={t("Token name")}
                maxLength={80}
              />
            </span>
          </label>
          <div className="om-label">
            {t("Expiration")}
            <Select
              label={t("Expiration")}
              value={tokenExpiryDays}
              onCommit={setTokenExpiryDays}
              options={[
                { value: "30", label: t("30 days") },
                { value: "90", label: t("90 days") },
                { value: "365", label: t("1 year") },
                { value: "never", label: t("No expiration") },
              ]}
            />
          </div>
        </div>
        <div className="om-settings-row">
          <span className="om-muted">
            {t("Scopes")}: {DEFAULT_PAT_SCOPES.join(", ")}
          </span>
          <Button
            variant="ghost"
            className="om-button h-auto"
            data-primary
            type="submit"
            disabled={creatingToken || !tokenName.trim()}
          >
            <RemixIcon name="lock-line" size={15} />
            {t(creatingToken ? "Creating token…" : "Create token")}
          </Button>
        </div>
      </form>

      <div className="om-card om-card-stack">
        {tokensError ? (
          <p className="om-muted">{t("Could not load personal access tokens.")}</p>
        ) : tokens === null ? (
          <p className="om-muted">{t("Loading tokens…")}</p>
        ) : activeTokens.length === 0 ? (
          <p className="om-muted">{t("No active personal access tokens yet.")}</p>
        ) : (
          activeTokens.map((item) => (
            <div className="om-preference-row" key={item.id}>
              <div>
                <strong>{item.name}</strong>
                <p className="om-muted">
                  <code>{item.tokenPrefix}…</code> · {t("Created")} {formatDate(item.createdAt)} ·{" "}
                  {t("Expires")} {item.expiresAt ? formatDate(item.expiresAt) : t("Never")}
                  {item.lastUsedAt ? ` · ${t("Last used")} ${formatDate(item.lastUsedAt)}` : ""}
                </p>
              </div>
              <Button
                variant="ghost"
                className="om-button h-auto"
                disabled={revokingId === item.id}
                onClick={() => void revokeToken(item.id)}
              >
                {t(revokingId === item.id ? "Revoking…" : "Revoke")}
              </Button>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

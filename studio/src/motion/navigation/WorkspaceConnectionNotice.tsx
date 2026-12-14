import type { ComponentType } from "react";
import { useI18n } from "@/shell/i18n";
import { StudioToastViewport } from "../../components/StudioToastViewport";
import { isConnectionFailure } from "../../components/ui/errorNoticeMessage";
import { useMountEffect } from "../../hooks/useMountEffect";
import { useToast } from "../../hooks/useToast";

type WorkspaceConnection = {
  connectionError: string;
  checkingConnection: boolean;
  retryConnection: () => void;
};

export function workspaceReconnecting(workspace: Pick<WorkspaceConnection, "connectionError">) {
  return Boolean(workspace.connectionError && isConnectionFailure(workspace.connectionError));
}

export function WorkspaceConnectionNotice({
  workspace,
  overlays: Overlays,
}: {
  workspace: WorkspaceConnection;
  overlays?: ComponentType<{ reconnecting: boolean }>;
}) {
  const reconnecting = workspaceReconnecting(workspace);
  if (Overlays) return <Overlays reconnecting={reconnecting} />;
  return reconnecting && !workspace.checkingConnection ? (
    <ServiceUnavailableToast onRetry={workspace.retryConnection} />
  ) : null;
}

function ServiceUnavailableToast({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  useMountEffect(() => {
    toast.showToast(
      "The service is temporarily unavailable. We will keep trying to reconnect.",
      "error",
      "feedback",
      { key: "retry-connection", label: t("Retry"), onClick: onRetry },
    );
  });
  return <StudioToastViewport {...toast} />;
}

import type { ComponentType } from "react";
import { useI18n } from "@/shell/i18n";
import { StudioToastViewport } from "../../components/StudioToastViewport";
import { isConnectionFailure } from "../../components/ui/errorNoticeMessage";
import { useMountEffect } from "../../hooks/useMountEffect";
import { useToast } from "../../hooks/useToast";
import { useHostedMotion } from "../../utils/motionDom";

type WorkspaceConnection = {
  connectionError: string;
  serviceUnavailable: boolean;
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
  const hosted = useHostedMotion();
  if (Overlays) return <Overlays reconnecting={workspaceReconnecting(workspace)} />;
  return hosted && workspace.serviceUnavailable && !workspace.checkingConnection ? (
    <ServiceUnavailableToast onRetry={workspace.retryConnection} />
  ) : null;
}

const RETRY = "Retry";

function ServiceUnavailableToast({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  useMountEffect(() => {
    toast.showToast(
      "The service is temporarily unavailable. We will keep trying to reconnect.",
      "error",
      "feedback",
      { key: "retry-connection", label: RETRY, onClick: onRetry },
    );
  });
  const toasts = toast.toasts.map((item) =>
    item.action ? { ...item, action: { ...item.action, label: t(RETRY) } } : item,
  );
  return <StudioToastViewport toasts={toasts} dismissToast={toast.dismissToast} />;
}

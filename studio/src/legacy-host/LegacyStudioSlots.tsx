import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { StudioConnectionToast } from "../legacy-shell/components/StudioConnectionToast";
import { StandaloneHeaderActions, StandaloneHeaderBrand } from "../motion/shell/applicationChrome";
import { useAccountSummary } from "../legacy-shell/settings/AccountSettings";
import { Magi2LaunchModal } from "../motion/campaign";
import { AuthRecoveryNotice } from "../legacy-shell/session/authRecovery";
import { DesktopUpdatePrompt } from "../legacy-shell/chrome/DesktopUpdatePrompt";
import { EntitlementModalHost } from "../legacy-shell/billing/EntitlementModalHost";
import { StandaloneSlotsContext } from "../motion/StandaloneSlotsContext";
import { lazyPage } from "../motion/router/lazyPages";
import { WorkspaceGoogleOneTap } from "./WorkspaceGoogleOneTap";
import {
  CutoverBlockingModal,
  CutoverDevPreviewBar,
  CutoverTopBanner,
} from "../legacy-shell/cutover/CutoverNotice";
import { useCutoverStatus } from "../legacy-shell/cutover/useCutoverStatus";

const CutoverContext = createContext<ReturnType<typeof useCutoverStatus> | null>(null);

function CutoverOverlays() {
  const cutover = useContext(CutoverContext);
  if (!cutover) return null;
  return (
    <>
      <CutoverBlockingModal
        status={cutover.status}
        checking={cutover.checking}
        isPreview={cutover.previewPhase !== null}
        onCheckNow={() => {
          void cutover.checkNow();
        }}
      />
      <CutoverDevPreviewBar
        previewPhase={cutover.previewPhase}
        onSelectPhase={cutover.setPreviewPhase}
      />
    </>
  );
}

function LegacyAuthNotice(props: ComponentProps<typeof AuthRecoveryNotice>) {
  const cutover = useContext(CutoverContext);
  return (
    <>
      {cutover && (
        <CutoverTopBanner
          status={cutover.status}
          dismissed={cutover.bannerDismissed}
          onDismiss={cutover.dismissBanner}
        />
      )}
      <AuthRecoveryNotice {...props} />
    </>
  );
}

export function LegacyMagi2Modal(props: ComponentProps<typeof Magi2LaunchModal>) {
  const { account } = useAccountSummary({ eager: false });
  return <Magi2LaunchModal {...props} consoleUrl={account?.consoleUrl} />;
}

const slots = {
  headerBrand: StandaloneHeaderBrand,
  headerActions: StandaloneHeaderActions,
  frameOverlays: ({ reconnecting }: { reconnecting: boolean }) => (
    <>
      <StudioConnectionToast reconnecting={reconnecting} />
      <DesktopUpdatePrompt />
      <CutoverOverlays />
    </>
  ),
  googleOneTap: WorkspaceGoogleOneTap,
  authNotice: LegacyAuthNotice,
  entitlementHost: EntitlementModalHost,
  magi2Modal: LegacyMagi2Modal,
  settingsPage: lazyPage("settings", () =>
    import("../legacy-shell/settings/SettingsCenter").then(({ SettingsCenter }) => ({
      default: SettingsCenter,
    })),
  ),
  notFoundPage: lazyPage("notFound", () =>
    import("../legacy-shell/chrome/NotFoundPage").then(({ NotFoundPage }) => ({
      default: NotFoundPage,
    })),
  ),
};

export function LegacyStudioSlots({ children }: { children: ReactNode }) {
  const cutover = useCutoverStatus();
  return (
    <CutoverContext.Provider value={cutover}>
      <StandaloneSlotsContext.Provider value={slots}>{children}</StandaloneSlotsContext.Provider>
    </CutoverContext.Provider>
  );
}

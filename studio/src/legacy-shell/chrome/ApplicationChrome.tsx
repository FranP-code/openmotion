import { serviceFetch } from "../../motion/runtime/diagnosticRequests";
import { requestSignIn, useStandaloneSession } from "../../motion/sessionSdk";
import { notifyLegacyAccountChanged } from "../../legacy-host/accountChanges";
import { Button } from "open-design-ui/button";
import { IconButton } from "open-design-ui/icon-button";
import { RemixIcon } from "../../icons/RemixIcons";
import {
  Menu,
  MenuItem,
  MenuSeparator,
  MenuSubmenu,
  MenuRadioGroup,
  MenuRadioItem,
} from "../../components/ui/Menu";
import { languages, useI18n, type Locale } from "../i18n/I18n";
import { setStudioTheme, StudioThemeRoot, useStudioThemePreference } from "../../utils/studioTheme";
import {
  getDesktopHostBridge,
  isDesktopApp,
  useDesktopChrome,
  useDesktopUpdateState,
} from "../runtime/platformHost";
import { HOST_CAPABILITIES } from "../../../../shared/desktop-contract";
import { useAccountSummary } from "../settings/AccountSettings";
import { resolveDefaultConsoleUrl } from "../../motion/runtime/accountOffer";
import { suppressOneTapAfterConfirmedLogout } from "../session/googleOneTap";
import { clearPrivateSwrCache } from "../../motion/swrCache";
import { markAuthenticatedSession } from "../../motion/runtime/authRecoveryStore";
import { optOutOfOdSilentSignIn, useOdSilentSignInPending } from "../session/odSilentSignIn";
import { CommunityLink } from "../../motion/runtime/CommunityLink";
import { clickMethod, clickOption, trackStudioClick } from "../../motion/editorTracking";
import {
  resetMotionTrackingIdentity,
  syncMotionTrackingIdentity,
} from "../tracking/trackingIdentity";
import { GitHubLink } from "./GitHubLink";
import { repositorySupportLinks } from "../../motion/runtime/githubRepository";
import type { SettingsSection } from "../../motion/navigation/workspacePageRouting";
import { useContext, useEffect } from "react";
import { setObservabilityContext } from "@openmotion/observability/browser";

import type { CreativePage } from "../../motion/exploreTracking";
import {
  AccountAvatar,
  BalanceMenuItem,
  isDisplayablePlan,
  planLabel,
  quotaShare,
} from "../billing/BalanceEntry";
import balanceStyles from "../billing/BalanceEntry.module.css";
import { PricingEntry } from "../billing/PricingEntry";
import { preloadWorkspacePage } from "../../motion/router/lazyPages";

const avatarSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const themeLabels = { light: "Light", dark: "Dark", system: "System" } as const;

export { WorkspaceHeaderBrand as StandaloneHeaderBrand } from "../../motion/navigation/WorkspaceHeaderBrand";

export function StandaloneHeaderActions({
  settings,
  openSettings,
  trackingPage,
}: {
  settings: SettingsSection | null;
  openSettings: (section: SettingsSection) => void;
  trackingPage: CreativePage;
}) {
  const { t } = useI18n();
  const standaloneSession = useStandaloneSession();
  const desktopChrome = useDesktopChrome();
  const desktopBridge = getDesktopHostBridge();
  return (
    <>
      <div className="om-app-header-links">
        <CommunityLink />
        <GitHubLink />
      </div>
      <PricingEntry trackingPage={trackingPage} />
      {standaloneSession && (
        <ApplicationAccountMenu
          settings={settings}
          openSettings={openSettings}
          trackingPage={trackingPage}
        />
      )}
      {desktopChrome?.customWindowControls && desktopBridge && (
        <div className="om-desktop-window-controls" role="group" aria-label={t("Window controls")}>
          <IconButton
            variant="plain"
            type="button"
            className="om-nav-item"
            aria-label={t("Minimize window")}
            onClick={() => void desktopBridge.invoke(HOST_CAPABILITIES.WINDOW, "minimize")}
            icon={<RemixIcon name="subtract-line" size={14} />}
          />
          <IconButton
            variant="plain"
            type="button"
            className="om-nav-item"
            aria-label={t(desktopChrome.maximized ? "Restore window" : "Maximize window")}
            onClick={() => void desktopBridge.invoke(HOST_CAPABILITIES.WINDOW, "toggleMaximize")}
            icon={
              <RemixIcon
                name={
                  desktopChrome.maximized ? "checkbox-multiple-blank-line" : "checkbox-blank-line"
                }
                size={13}
              />
            }
          />
          <IconButton
            variant="plain"
            type="button"
            className="om-nav-item om-desktop-window-close"
            aria-label={t("Close window")}
            onClick={() => void desktopBridge.invoke(HOST_CAPABILITIES.WINDOW, "close")}
            icon={<RemixIcon name="close-line" size={14} />}
          />
        </div>
      )}
    </>
  );
}

export function ApplicationAccountMenu({
  settings,
  openSettings,
  trackingPage,
}: {
  settings: SettingsSection | null;
  openSettings: (section: SettingsSection) => void;
  trackingPage?: CreativePage;
}) {
  const { t, locale, setLocale } = useI18n();
  const { account, refresh, setAccount } = useAccountSummary();
  const silentSignInPending = useOdSilentSignInPending();
  useEffect(() => {
    if (!account) return;
    setObservabilityContext({
      userId: account.state === "signed-in" ? (account.userId ?? null) : null,
      workspaceId: account.activeWorkspace?.id ?? null,
      workspaceRole: account.activeWorkspace?.role ?? null,
      authMode: account.authMode ?? null,
    });
    syncMotionTrackingIdentity({
      signedIn: account.state === "signed-in",
      userId: account.state === "signed-in" ? (account.appUserId ?? account.userId ?? null) : null,
      workspaceId:
        account.activeWorkspace?.externalWorkspaceId ?? account.activeWorkspace?.id ?? null,
      workspaceRole: account.activeWorkspace?.role ?? null,
      planTier:
        account.state === "signed-in" && !account.billingUnavailable
          ? (account.plan ?? null)
          : null,
    });
  }, [account]);
  const signedIn = account?.state === "signed-in";
  // Top-ups and upgrades happen in the console: refresh plan, quota and balance when returning to Studio.
  useEffect(() => {
    if (!signedIn || !refresh) return;
    const onReturn = () => {
      if (document.visibilityState === "visible") void refresh(true);
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [signedIn, refresh]);
  const mountRoot = useContext(StudioThemeRoot);
  const theme = useStudioThemePreference();
  const desktopApp = isDesktopApp();
  const updater = useDesktopUpdateState();
  const updateState = desktopApp ? updater.state : null;
  const hasPendingDesktopUpdate = Boolean(
    updateState &&
    (updateState.mandatory ||
      updateState.status === "downloaded" ||
      updateState.status === "available"),
  );
  const updateMenuVersion = updateState?.availableVersion
    ? /^v/i.test(updateState.availableVersion)
      ? updateState.availableVersion
      : `v${updateState.availableVersion}`
    : "";
  const userName = account?.user?.name?.trim() || account?.user?.email?.trim() || t("Account");
  const isDevMode = account?.authMode === "dev";
  const avatarInitial = avatarSegmenter.segment(userName)[Symbol.iterator]().next().value?.segment;
  const planText =
    signedIn && !account?.billingUnavailable && isDisplayablePlan(account?.plan)
      ? planLabel(account.plan, t)
      : null;
  const balance =
    signedIn && !account?.billingUnavailable && account?.balance != null ? account.balance : null;
  const quota = signedIn && !account?.billingUnavailable ? account?.quota : undefined;
  const share = quotaShare(quota);
  async function signOut() {
    try {
      const response = await serviceFetch("/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error("Could not sign out");
      suppressOneTapAfterConfirmedLogout();
      optOutOfOdSilentSignIn();
      markAuthenticatedSession(false);
      // Publish the signed-out account before clearing private data so every surface switches in one render
      // instead of briefly showing emptied signed-in pages (the sign-out flash).
      const signedOut = {
        state: "signed-out",
        consoleUrl: account?.consoleUrl || resolveDefaultConsoleUrl(),
        authMode: account?.authMode ?? "oidc",
      } as const;
      setAccount(signedOut);
      clearPrivateSwrCache("logout");
      resetMotionTrackingIdentity();
      notifyLegacyAccountChanged(signedOut);
    } catch {
      openSettings("account");
    }
  }

  return (
    <Menu
      tooltip={t("Account menu")}
      modal={false}
      side="bottom"
      align="end"
      aria-label={t("Account menu")}
      className="om-account-menu om-selection-panel om-menu-panel"
      trigger={
        <Button
          variant="plain"
          type="button"
          className="om-nav-item om-account-trigger"
          aria-current={settings === "account" || settings === "subscription" ? "page" : undefined}
          aria-label={t("Account menu")}
          onPointerEnter={() => preloadWorkspacePage("settings")}
          onFocus={() => preloadWorkspacePage("settings")}
        >
          <span
            className="om-avatar"
            aria-hidden="true"
            data-round={signedIn || silentSignInPending || undefined}
          >
            {signedIn ? (
              <AccountAvatar initial={avatarInitial} share={share} />
            ) : silentSignInPending ? (
              <span
                className="ui-skeleton om-avatar-skeleton"
                data-testid="od-silent-signin-avatar"
              />
            ) : (
              <>
                <RemixIcon
                  className="om-default-avatar-icon om-default-avatar-icon-outline"
                  name="user-3-line"
                  size={14}
                />
                <svg
                  className="om-default-avatar-icon om-default-avatar-icon-solid"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path d="M20 22H4V20C4 17.2386 6.23858 15 9 15H15C17.7614 15 20 17.2386 20 20V22ZM12 13C8.68629 13 6 10.3137 6 7C6 3.68629 8.68629 1 12 1C15.3137 1 18 3.68629 18 7C18 10.3137 15.3137 13 12 13Z" />
                </svg>
              </>
            )}
            {hasPendingDesktopUpdate && <span className="om-desktop-update-dot" />}
          </span>
          {isDevMode && (
            <span className="om-badge" data-active="true">
              {t("Dev")}
            </span>
          )}
        </Button>
      }
    >
      <MenuItem onClick={() => openSettings("account")}>
        <span className="om-menu-label">
          <RemixIcon name="user-3-line" size={16} />
          <span className={balanceStyles.identity}>
            <strong>{userName}</strong>
            {planText && <span className={balanceStyles.plan}>{planText}</span>}
          </span>
        </span>
      </MenuItem>
      {(balance !== null || share !== null) && (
        <BalanceMenuItem
          balance={balance}
          quota={quota}
          trackingPage={trackingPage}
          openUsage={() => openSettings("subscription")}
        />
      )}
      {hasPendingDesktopUpdate && updateState && (
        <>
          <MenuSeparator />
          <MenuItem
            onClick={() => {
              if (updateState.status === "downloaded") {
                void updater.installUpdateNow();
              } else {
                openSettings("about");
              }
            }}
          >
            <span className="om-menu-label">
              <span className="om-desktop-update-menu-dot" aria-hidden="true" />
              {updateState.status === "downloaded"
                ? updateMenuVersion
                  ? t("Restart to update ({version})", { version: updateMenuVersion })
                  : t("Restart and install update")
                : updateMenuVersion
                  ? t("Update available: {version}", { version: updateMenuVersion })
                  : t("Update available")}
            </span>
          </MenuItem>
        </>
      )}
      <MenuSeparator />
      <MenuItem onClick={() => openSettings("subscription")}>
        <span className="om-menu-label">
          <RemixIcon name="bank-card-line" size={16} />
          {t("Subscription & usage")}
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem shortcut="⌘ ," onClick={() => openSettings("general")}>
        <span className="om-menu-label">
          <RemixIcon name="settings-3-line" size={16} />
          {t("Settings")}
        </span>
      </MenuItem>
      {!mountRoot && (
        <MenuSubmenu
          aria-label={t("Appearance")}
          className="om-selection-panel om-menu-panel"
          label={
            <span className="om-menu-label">
              <RemixIcon name="sun-line" size={16} />
              {t("Appearance")}
            </span>
          }
          detail={t(themeLabels[theme])}
        >
          <MenuRadioGroup value={theme}>
            {(["light", "dark", "system"] as const).map((value) => (
              <MenuRadioItem
                key={value}
                value={value}
                closeOnClick
                onClick={(event) => {
                  if (theme === value) return;
                  trackStudioClick(
                    "settings",
                    "theme_toggle",
                    undefined,
                    clickMethod(event),
                    clickOption(value),
                  );
                  setStudioTheme(value);
                }}
              >
                {t(themeLabels[value])}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuSubmenu>
      )}
      <MenuSubmenu
        aria-label={t("Language")}
        className="om-selection-panel om-menu-panel"
        label={
          <span className="om-menu-label">
            <RemixIcon name="global-line" size={16} />
            {t("Language")}
          </span>
        }
        detail={languages.find((language) => language.locale === locale)?.label}
      >
        <MenuRadioGroup value={locale} onValueChange={(value) => setLocale(value as Locale)}>
          {languages.map((language) => (
            <MenuRadioItem key={language.locale} value={language.locale} closeOnClick>
              {language.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSubmenu>
      <MenuSeparator />
      {repositorySupportLinks.map((link) => (
        <MenuItem
          key={link.href}
          render={<a href={link.href} target="_blank" rel="noopener noreferrer" />}
        >
          <span className="om-menu-label">
            <RemixIcon name={link.icon} size={16} />
            {t(link.label)}
            <RemixIcon className="om-menu-external" name="external-link-line" size={14} />
          </span>
        </MenuItem>
      ))}
      <MenuItem onClick={() => openSettings("help")}>
        <span className="om-menu-label">
          <RemixIcon name="question-line" size={16} />
          {t("Help")}
        </span>
      </MenuItem>
      {!isDevMode && (
        <>
          <MenuSeparator />
          {signedIn ? (
            <MenuItem onClick={() => void signOut()}>
              <span className="om-menu-label">
                <RemixIcon name="login-box-line" mirrored size={16} />
                {t("Sign out")}
              </span>
            </MenuItem>
          ) : (
            <MenuItem
              onClick={() => void requestSignIn({ mode: "guest", hookId: "header_signin" })}
            >
              <span className="om-menu-label">
                <RemixIcon name="login-box-line" size={16} />
                {t("Sign in with OpenDesign")}
              </span>
            </MenuItem>
          )}
        </>
      )}
    </Menu>
  );
}

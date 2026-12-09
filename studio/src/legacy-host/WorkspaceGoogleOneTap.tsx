import { useCallback, useRef } from "react";
import { buildLoginUrl, useAccountSummary } from "../legacy-shell/settings/AccountSettings";
import {
  MotionGoogleOneTap,
  type RegisteredLoginErrorCode,
} from "../legacy-shell/session/googleOneTap";
import { useOdSilentSignInOneTapAllowed } from "../legacy-shell/session/odSilentSignIn";
import { requestSignIn } from "../motion/sessionSdk";
import type { GoogleOneTapProps } from "../motion/StandaloneSlotsContext";
import { useI18n } from "../motion/shell/i18n";

export function WorkspaceGoogleOneTap({
  bfBannerVisible,
  hostChrome,
  showToast,
  dismissToast,
  navigateToLogin,
}: GoogleOneTapProps & {
  navigateToLogin?: (url: string) => void;
}) {
  const { locale, t } = useI18n();
  const { account, error, refresh } = useAccountSummary();
  const allowAutomaticPrompt = useOdSilentSignInOneTapAllowed();
  const oneTapErrorToastIdRef = useRef<number | null>(null);
  const handleOneTapError = useCallback(
    (_errorMessage: string, errorCode?: RegisteredLoginErrorCode) => {
      if (oneTapErrorToastIdRef.current !== null) {
        dismissToast(oneTapErrorToastIdRef.current);
        oneTapErrorToastIdRef.current = null;
      }
      const displayMessage =
        errorCode === "ACCOUNT_BANNED"
          ? t(
              "Account temporarily suspended. We detected abnormal payment risk on this account and have temporarily suspended account access. If you believe this is a mistake, please contact support@open-design.ai and we will help investigate.",
            )
          : errorCode === "ACCOUNT_FROZEN"
            ? t("This account is frozen or scheduled for deletion.")
            : errorCode === "LINK_CONFIRM_REQUIRED"
              ? t(
                  "An account with this email already exists. Sign in with your existing method to verify and link your account.",
                )
              : errorCode === "EMAIL_DOMAIN_BLOCKED"
                ? t(
                    "This email domain is not eligible for quick sign-in. Please sign in with another method.",
                  )
                : t("Sign-in failed. Please try again or choose another sign-in method.");
      oneTapErrorToastIdRef.current = showToast(displayMessage, "error", "feedback", {
        key: "onetap-go-login",
        label: t("Go to sign in"),
        onClick: () => {
          if (navigateToLogin)
            navigateToLogin(buildLoginUrl(undefined, { hookId: "header_signin" }));
          else void requestSignIn({ hookId: "header_signin" });
        },
      });
    },
    [dismissToast, showToast, t, navigateToLogin],
  );
  const handleOneTapSuccess = useCallback(() => {
    if (oneTapErrorToastIdRef.current !== null) {
      dismissToast(oneTapErrorToastIdRef.current);
      oneTapErrorToastIdRef.current = null;
    }
  }, [dismissToast]);
  return (
    <MotionGoogleOneTap
      account={account}
      accountError={error}
      allowAutomaticPrompt={allowAutomaticPrompt}
      bfBannerVisible={bfBannerVisible}
      hostChrome={hostChrome}
      refreshAccount={() => refresh(false)}
      onError={handleOneTapError}
      onSuccess={handleOneTapSuccess}
      locale={locale}
    />
  );
}

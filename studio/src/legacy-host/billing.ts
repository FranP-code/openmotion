import { serviceUrl } from "../../../shared/motion-service-url";
import {
  hostErr,
  hostOk,
  isInAppPath,
  provideCapability,
  type BillingSummary,
  type HostHandlerContext,
} from "@opendesignai/contracts";
import { isEntitlementHookId } from "../../../shared/entitlement-hooks";
import { DEFAULT_OPENDESIGN_ORIGIN, parseSafeHttpUrl } from "../../../shared/opendesign-urls";
import {
  getCachedAccountSummary,
  imageResolutionCap,
  subscribeAccountSummary,
  type CloudAccountSummary,
} from "../legacy-shell/settings/AccountSettings";
import {
  buildSubscriptionUrl,
  resolveDefaultConsoleUrl,
  resolveDefaultPricingOrigin,
} from "../motion/runtime/accountOffer";
import {
  hasEntitlementModalListeners,
  isCloudWebMode,
  markExternalCheckoutPending,
  openEntitlementModal,
} from "../motion/runtime/entitlementModalBus";
import { refreshExternalCheckout } from "../legacy-shell/billing/EntitlementModalHost";
import { getGatewayConsoleUrl } from "../motion/gatewayClient";
import { legacyPricingPath } from "../motion/runtime/legacyPricingLinks";
import { isDesktopApp, openBillingAndRefreshOnFocus } from "../legacy-shell/runtime/platformHost";

function toSummary(account: CloudAccountSummary | null): BillingSummary {
  if (account?.state !== "signed-in" || account.billingUnavailable) return { available: false };
  const quota = account.quota;
  return {
    available: true,
    plan: account.plan?.trim().toLowerCase(),
    balance: account.balance,
    quota: quota && {
      window: quota.kind,
      remainingPercent: quota.remainingPercent,
      resetsAt: quota.resetsAt,
    },
    mediaEntitlement: account.mediaEntitlement,
  };
}

function checkoutUrl(url: string | undefined, entryId: string | undefined, locale: string) {
  const pricingOrigin = resolveDefaultPricingOrigin();
  try {
    const target = new URL(
      url ?? legacyPricingPath(locale),
      url ? window.location.origin : pricingOrigin,
    );
    const trusted = [
      DEFAULT_OPENDESIGN_ORIGIN,
      pricingOrigin,
      parseSafeHttpUrl(resolveDefaultConsoleUrl())?.origin,
      parseSafeHttpUrl(getCachedAccountSummary()?.consoleUrl)?.origin,
      parseSafeHttpUrl(getGatewayConsoleUrl())?.origin,
    ];
    const handoff =
      target.origin === window.location.origin &&
      target.pathname === serviceUrl("/auth/upgrade-handoff");
    if (
      (target.protocol !== "https:" && target.protocol !== "http:") ||
      target.username ||
      target.password ||
      (!handoff && !trusted.includes(target.origin))
    )
      return;
    if (entryId) {
      target.searchParams.set("od_entry_id", entryId);
      target.searchParams.set("od_entry_source", "openmotion_manage_subscription");
      target.searchParams.set("od_origin", "openmotion");
      target.searchParams.set("od_entry_at", new Date().toISOString());
    }
    return target.href;
  } catch {
    return undefined;
  }
}

export function createLegacyBilling(
  readAccount: (refresh?: boolean) => Promise<CloudAccountSummary | undefined>,
  readLocale: () => string,
) {
  let cancelCheckout: (() => void) | undefined;
  let checkoutRevision = 0;
  const provider = provideCapability("billing@1", {
    async getSummary({ refresh }) {
      try {
        if (refresh || (isCloudWebMode() && !getCachedAccountSummary())) await readAccount(refresh);
        return hostOk(toSummary(getCachedAccountSummary()));
      } catch {
        return hostOk({ available: false });
      }
    },
    getResolutionCap({ modelId }) {
      return hostOk({ cap: imageResolutionCap(getCachedAccountSummary(), modelId) ?? null });
    },
    openUpgrade({ hookId, returnTo, ...request }) {
      if (!isEntitlementHookId(hookId) || (returnTo !== undefined && !isInAppPath(returnTo))) {
        return hostErr("INVALID_PARAMS", "Invalid upgrade request");
      }
      const opened = hasEntitlementModalListeners();
      if (opened)
        openEntitlementModal({
          ...request,
          hookId,
          ...(returnTo === undefined ? {} : { returnTo }),
        });
      return hostOk({ opened });
    },
    async openCheckout({ url, hookId, entryId, attribution }) {
      const destination =
        url ??
        (hookId === "studio_free_gate"
          ? buildSubscriptionUrl(parseSafeHttpUrl(getCachedAccountSummary()?.consoleUrl)?.href)
          : undefined);
      const target = checkoutUrl(destination, entryId, readLocale());
      if (!target) return hostErr("POLICY_DENIED", "Untrusted billing URL");
      const knownHook = hookId && isEntitlementHookId(hookId) ? hookId : undefined;
      markExternalCheckoutPending(knownHook, entryId, attribution);
      const pricingLink = knownHook === "header_pricing" || knownHook?.startsWith("bf_");
      if (pricingLink && !isDesktopApp() && window.parent === window) {
        window.location.assign(target);
        return hostOk({ opened: true });
      }
      const revision = ++checkoutRevision;
      cancelCheckout?.();
      const result = await openBillingAndRefreshOnFocus(target, refreshExternalCheckout, {
        dispatchAccountChanged: false,
      });
      if (checkoutRevision === revision) cancelCheckout = result.cancel;
      else result.cancel();
      return hostOk({ opened: result.opened });
    },
  });

  return {
    provider,
    bind(emit: HostHandlerContext["emit"]) {
      return subscribeAccountSummary((account) =>
        emit("billing@1", "summaryChanged", toSummary(account)),
      );
    },
    dispose() {
      checkoutRevision++;
      cancelCheckout?.();
    },
  };
}

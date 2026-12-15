import { serviceUrl } from "../../../../shared/motion-service-url";
import { isDesktopApp } from "../../utils/desktopHost";
import { resolveDefaultPricingOrigin } from "./accountOffer";
import { appendWebAttributionParams, getWebAttribution } from "../webAttribution";
import { BLACK_FRIDAY_CAMPAIGN, blackFridayActive } from "../campaign";

/**
 * Where the Pricing entry happened: the top campaign banner, the Explore hero, a model hub promo pill, the header
 * Pricing entry, or the automatic Pricing redirect after a Free/Go Google One Tap sign-in.
 */
export type CampaignEntrySource =
  | "openmotion_bf_banner"
  | "openmotion_bf_hero"
  | "openmotion_bf_hub"
  | "openmotion_header_pricing"
  | "openmotion_onetap";
/**
 * The `od_entry_source` sent for these entries. AMR keeps an attribution only for registered sources, and
 * `openmotion_manage_subscription` is the OpenMotion source it already accepts; an unregistered value would drop the
 * whole attribution, entry id included. Entries are told apart by `utm_medium` and by the OpenMotion click
 * event that carries the same `entry_id`.
 */
export const REGISTERED_ENTRY_SOURCE = "openmotion_manage_subscription";
const utmMedium: Record<CampaignEntrySource, string> = {
  openmotion_bf_banner: "banner",
  openmotion_bf_hero: "hero",
  openmotion_bf_hub: "model_hub",
  openmotion_header_pricing: "header",
  openmotion_onetap: "onetap",
};

const pricingPaths: Readonly<Record<string, string>> = { zh: "/zh/pricing/" };

export function legacyPricingPath(locale: string): string {
  return pricingPaths[locale.split("-")[0]] ?? "/pricing/";
}

export function campaignPricingUrl(
  locale: string,
  source: CampaignEntrySource,
  entryId: string,
  at = new Date(),
  campaign = blackFridayActive(at.getTime()),
  hostedHref?: string,
) {
  const url = hostedHref
    ? new URL(hostedHref)
    : new URL(legacyPricingPath(locale), resolveDefaultPricingOrigin());
  const attribution = new URLSearchParams({
    od_origin: "openmotion",
    od_entry_source: REGISTERED_ENTRY_SOURCE,
    od_entry_id: entryId,
    od_entry_at: at.toISOString(),
    utm_source: "openmotion",
    utm_medium: utmMedium[source],
    ...(campaign ? { utm_campaign: BLACK_FRIDAY_CAMPAIGN } : {}),
  });
  url.searchParams.delete("utm_campaign");
  for (const [key, value] of attribution) url.searchParams.set(key, value);
  return url.toString();
}

/**
 * The Pricing address for a browser entry. In browser cloud mode it goes through same-origin `/auth/upgrade-handoff`
 * so the server inspects the live session when the address is opened and carries a signed-in account into Pricing;
 * `requireAuth` binds the handoff to the account the page expects. Dev and desktop modes open public Pricing directly.
 */
export function campaignPricingHref(
  locale: string,
  source: CampaignEntrySource,
  entryId: string,
  useUpgradeHandoff: boolean,
  signedInBinding?: { requireAuth: boolean; expectedAppUserId?: string | null },
): string {
  const direct = campaignPricingUrl(locale, source, entryId);
  if (!useUpgradeHandoff) return direct;
  const parsedDirect = new URL(direct);
  const params = new URLSearchParams();
  params.set("targetPath", legacyPricingPath(locale).slice(0, -1));
  if (signedInBinding?.requireAuth) {
    params.set("requireAuth", "1");
    if (signedInBinding.expectedAppUserId) {
      params.set("expectedAppUserId", signedInBinding.expectedAppUserId);
    }
  }
  for (const [key, value] of parsedDirect.searchParams.entries()) {
    params.set(key, value);
  }
  const webAttr = getWebAttribution();
  if (webAttr) {
    appendWebAttributionParams(params, { attribution: webAttr });
  }
  const relative = serviceUrl(`/auth/upgrade-handoff?${params.toString()}`);
  const baseOrigin =
    typeof window !== "undefined" && window.location?.origin ? window.location.origin : "";
  return baseOrigin ? new URL(relative, baseOrigin).href : relative;
}

/**
 * In a top-level browser tab, navigate to Pricing in the same tab so the browser Back button returns straight to
 * OpenMotion. In the Electron desktop app or an embedded iframe, open externally in a new window/tab so the app
 * shell stays intact and X-Frame-Options never blocks the Pricing page.
 */
export function pricingLinkTargetProps(): { target?: "_blank"; rel?: "noopener noreferrer" } {
  if (typeof window === "undefined") return {};
  if (isDesktopApp() || window.parent !== window) {
    return { target: "_blank", rel: "noopener noreferrer" };
  }
  return {};
}

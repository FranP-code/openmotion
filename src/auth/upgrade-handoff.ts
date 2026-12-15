import type { AppConfig } from "../infra/config.ts";
import { type AmrOneTapAttribution } from "./amr-identity.ts";
import { isSafeOpenDesignHandoffUrl } from "./desktop-handoff.ts";
import { parseCookies } from "./session.ts";
import {
  ATTRIBUTION_KEYS,
  OD_ATTRIBUTION_KEYS,
  maxAttributionLength,
  parseOdAttrCookieValue,
  sanitizeAttributionValue,
  sanitizeLandingPath,
  sanitizeReferringDomain,
} from "../../tracking/attribution.ts";

const ONETAP_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const UPGRADE_ALLOWED_TARGET_PREFIXES = [
  "/dashboard",
  "/cloud/dashboard",
  "/pricing",
  "/plans",
  "/zh/pricing",
] as const;
const PUBLIC_PRICING_TARGET_PREFIXES = ["/pricing", "/plans", "/zh/pricing"] as const;
const UPGRADE_ATTRIBUTION_QUERY_KEYS = [
  "billing",
  ...OD_ATTRIBUTION_KEYS,
  ...ATTRIBUTION_KEYS,
] as const;

const ONETAP_ATTR_FIELD_MAP: ReadonlyArray<readonly [keyof AmrOneTapAttribution, string]> = [
  ["utmSource", "utm_source"],
  ["utmMedium", "utm_medium"],
  ["utmCampaign", "utm_campaign"],
  ["utmContent", "utm_content"],
  ["utmTerm", "utm_term"],
  ["utmId", "utm_id"],
  ["gclid", "gclid"],
  ["gbraid", "gbraid"],
  ["wbraid", "wbraid"],
  ["dclid", "dclid"],
  ["gadSource", "gad_source"],
  ["gadCampaignid", "gad_campaignid"],
  ["gadsAdgroupId", "gads_adgroup_id"],
  ["gadsCreativeId", "gads_creative_id"],
  ["gadsKeyword", "gads_keyword"],
  ["msclkid", "msclkid"],
  ["fbclid", "fbclid"],
  ["ttclid", "ttclid"],
  ["twclid", "twclid"],
  ["liFatId", "li_fat_id"],
  ["_gl", "_gl"],
];

export function sanitizeOptionalShortString(raw: unknown, maxLength = 256): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLength || ONETAP_CONTROL_CHAR_RE.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export /**
 * Allowlists the landing attribution a browser may forward with a One Tap exchange. Device identifiers
 * (`odDeviceId`, `odDeviceIdConsent`) are never forwarded to AMR, whatever the client claims.
 */
function sanitizeOneTapAttribution(raw: unknown): AmrOneTapAttribution | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [camelKey, snakeKey] of ONETAP_ATTR_FIELD_MAP) {
    const val = sanitizeAttributionValue(snakeKey, obj[camelKey] ?? obj[snakeKey]);
    if (val) out[camelKey] = val;
  }
  const landingPath = sanitizeLandingPath(obj.landingPath ?? obj.landing_path);
  if (landingPath) out.landingPath = landingPath;
  const referringDomain = sanitizeReferringDomain(obj.referringDomain ?? obj.referring_domain);
  if (referringDomain) out.referringDomain = referringDomain;
  if (obj.odEntry && typeof obj.odEntry === "object" && !Array.isArray(obj.odEntry)) {
    const rawEntry = obj.odEntry as Record<string, unknown>;
    const sanitizedEntry: Record<string, string> = {};
    const sourceProduct = sanitizeOptionalShortString(rawEntry.sourceProduct, 64);
    const entryId = sanitizeOptionalShortString(rawEntry.entryId, 128);
    const sourceDetail = sanitizeOptionalShortString(rawEntry.sourceDetail, 128);
    const rawEntryOccurredAt = sanitizeOptionalShortString(rawEntry.entryOccurredAt, 64);
    const entryOccurredAt =
      rawEntryOccurredAt && !Number.isNaN(Date.parse(rawEntryOccurredAt))
        ? rawEntryOccurredAt
        : undefined;
    const campaignId = sanitizeOptionalShortString(rawEntry.campaignId, 128);
    const placementId = sanitizeOptionalShortString(rawEntry.placementId, 128);
    const conversionSource = sanitizeOptionalShortString(rawEntry.conversionSource, 128);
    if (sourceProduct) sanitizedEntry.sourceProduct = sourceProduct;
    if (entryId) sanitizedEntry.entryId = entryId;
    if (sourceDetail) sanitizedEntry.sourceDetail = sourceDetail;
    if (entryOccurredAt) sanitizedEntry.entryOccurredAt = entryOccurredAt;
    if (campaignId) sanitizedEntry.campaignId = campaignId;
    if (placementId) sanitizedEntry.placementId = placementId;
    if (conversionSource) sanitizedEntry.conversionSource = conversionSource;
    if (Object.keys(sanitizedEntry).length > 0) {
      out.odEntry = sanitizedEntry;
    }
  }
  return Object.keys(out).length > 0 ? (out as AmrOneTapAttribution) : undefined;
}

function isPublicPricingTargetPath(targetPath: string): boolean {
  try {
    const parsed = new URL(targetPath, "https://example.invalid");
    const normalized = parsed.pathname.replace(/\/+$/, "") || "/";
    return PUBLIC_PRICING_TARGET_PREFIXES.some(
      (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
    );
  } catch {
    // fail-open: an unparsable target is not a public pricing path.
    return false;
  }
}

export function resolveGuestPricingRedirectUrl(
  targetPath: string,
  config: AppConfig,
): string | null {
  if (!isPublicPricingTargetPath(targetPath)) return null;
  try {
    const parsedTarget = new URL(targetPath, "https://example.invalid");
    const baseSource = config.OPENDESIGN_PRICING_URL ?? config.OPENDESIGN_CONSOLE_URL;
    const baseUrl = new URL(baseSource);
    const pathname = parsedTarget.pathname === "/plans" ? "/pricing" : parsedTarget.pathname;
    const dest = new URL(`${pathname}${parsedTarget.search}`, baseUrl.origin);
    return isSafeOpenDesignHandoffUrl(dest.toString(), config) ? dest.toString() : null;
  } catch {
    // fail-open: an unparsable pricing URL has no guest redirect.
    return null;
  }
}

export function extractUpgradeAttributionParams(
  reqUrl: string,
  cookieHeader?: string | null,
): URLSearchParams {
  const params = new URLSearchParams();
  let ownHost: string | undefined;
  try {
    const parsed = new URL(reqUrl);
    ownHost = parsed.hostname;
    for (const key of UPGRADE_ATTRIBUTION_QUERY_KEYS) {
      const limit = key === "billing" ? 64 : maxAttributionLength(key);
      const value = sanitizeOptionalShortString(parsed.searchParams.get(key), limit);
      if (value) params.set(key, value);
    }
  } catch {
    // fail-open: ignore unparseable request URL.
  }
  if (cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    const cookieAttr = parseOdAttrCookieValue(cookies.od_attr, ownHost);
    for (const key of ATTRIBUTION_KEYS) {
      const val = cookieAttr[key];
      if (val && !params.has(key)) params.set(key, val);
    }
  }
  return params;
}

export function resolveSafeUpgradeTargetPath(
  rawTargetPath: string | undefined,
  attributionParams: URLSearchParams,
): string {
  let pathname = "/dashboard";
  const merged = new URLSearchParams();

  if (
    rawTargetPath &&
    rawTargetPath.startsWith("/") &&
    !rawTargetPath.startsWith("//") &&
    !rawTargetPath.includes("\\") &&
    !ONETAP_CONTROL_CHAR_RE.test(rawTargetPath)
  ) {
    try {
      const parsed = new URL(rawTargetPath, "https://example.invalid");
      const normalized = parsed.pathname.replace(/\/+$/, "") || "/";
      const allowed = UPGRADE_ALLOWED_TARGET_PREFIXES.some(
        (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
      );
      if (allowed) {
        pathname = parsed.pathname;
        for (const [key, value] of parsed.searchParams.entries()) {
          const limit = key === "billing" ? 64 : maxAttributionLength(key);
          if (
            (UPGRADE_ATTRIBUTION_QUERY_KEYS as readonly string[]).includes(key) &&
            sanitizeOptionalShortString(value, limit)
          ) {
            merged.set(key, value.trim());
          }
        }
      }
    } catch {
      // fail-open: fall back to /dashboard.
    }
  }

  for (const [key, value] of attributionParams.entries()) {
    merged.set(key, value);
  }
  const qs = merged.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

export function resolveFallbackUpgradeRedirectUrl(
  targetPath: string,
  config: AppConfig,
): string | null {
  try {
    const parsedTarget = new URL(targetPath, "https://example.invalid");
    const isPublicPricing = isPublicPricingTargetPath(targetPath);
    const baseSource = isPublicPricing
      ? (config.OPENDESIGN_PRICING_URL ?? config.OPENDESIGN_CONSOLE_URL)
      : config.OPENDESIGN_CONSOLE_URL;
    const baseUrl = new URL(baseSource);
    const pathname = parsedTarget.pathname === "/plans" ? "/pricing" : parsedTarget.pathname;
    const basePrefix = isPublicPricing ? "" : baseUrl.pathname.replace(/\/+$/, "");
    const resolvedPathname =
      basePrefix && !pathname.startsWith(`${basePrefix}/`) && pathname !== basePrefix
        ? `${basePrefix}${pathname}`
        : pathname;
    const dest = new URL(`${resolvedPathname}${parsedTarget.search}`, baseUrl.origin);
    return isSafeOpenDesignHandoffUrl(dest.toString(), config) ? dest.toString() : null;
  } catch {
    // fail-open: an unparsable console URL has no fallback redirect.
    return null;
  }
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Same-origin design-system entry for upgrade notice pages; its `@font-face` fonts load from the same origin. */
const UPGRADE_NOTICE_STYLESHEET_PATH = "/design-system/ui.css";

export function renderUpgradeHandoffNoticeHtml(options: {
  serviceBase?: string;
  title: string;
  heading: string;
  message: string;
  primaryHref: string;
  primaryLabel: string;
  secondaryHref?: string;
  secondaryLabel?: string;
}): string {
  const secondaryAction =
    options.secondaryHref && options.secondaryLabel
      ? `<a class="ui-button" href="${escapeHtmlText(options.secondaryHref)}">${escapeHtmlText(options.secondaryLabel)}</a>`
      : "";
  // Appearance comes from the shared design system (same-origin `/design-system/ui.css`); without a
  // data-theme attribute it follows the system light/dark preference. Local rules are layout only.
  return `<!doctype html>
<html lang="en" data-motion-ui>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtmlText(options.title)}</title>
    <link rel="stylesheet" href="${options.serviceBase ?? ""}${UPGRADE_NOTICE_STYLESHEET_PATH}" />
    <style>
      body { display: grid; place-items: center; min-height: 100vh; min-height: 100dvh; padding: var(--motion-space-24) var(--motion-space-16); background: var(--motion-shell); }
      main { width: 100%; max-width: 440px; padding: var(--motion-space-28) var(--motion-space-32); border: 1px solid var(--motion-border); border-radius: var(--motion-radius-lg); background: var(--motion-raised); box-shadow: var(--motion-shadow-md); text-align: center; }
      h1 { margin-bottom: var(--motion-space-10); color: var(--motion-strong); font-size: var(--motion-text-heading); font-weight: var(--motion-weight-semibold); }
      p { margin-bottom: var(--motion-space-20); color: var(--motion-muted); }
      .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--motion-space-8); }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtmlText(options.heading)}</h1>
      <p>${escapeHtmlText(options.message)}</p>
      <div class="actions">
        <a class="ui-button ui-button--primary" href="${escapeHtmlText(options.primaryHref)}">${escapeHtmlText(options.primaryLabel)}</a>
        ${secondaryAction}
      </div>
    </main>
  </body>
</html>`;
}

export function renderUpgradeHandoffUnavailableHtml(retryPath: string, serviceBase = ""): string {
  return renderUpgradeHandoffNoticeHtml({
    serviceBase,
    title: "OpenDesign Account Verification Required",
    heading: "Unable to verify billing handoff",
    message:
      "We could not bind your current OpenDesign account for checkout. To avoid billing the wrong account, please retry in a moment.",
    primaryHref: retryPath,
    primaryLabel: "Retry",
  });
}

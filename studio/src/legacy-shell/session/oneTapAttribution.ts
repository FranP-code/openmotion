import { safeLocalStorage } from "../../utils/safeStorage";
import { captureWebAttributionFromWindow, getWebAttribution } from "../../motion/webAttribution";

export const ONETAP_ATTRIBUTION_STORAGE_ENTRY = "om_onetap_attribution_v1" as const;

type StoredAttribution = {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  referralCode?: string;
  landingPath?: string;
  odOrigin?: string;
  odEntryId?: string;
  odEntrySource?: string;
  odEntryAt?: string;
  odCampaignId?: string;
  odPlacementId?: string;
  odConversionSource?: string;
};

function readCleanString(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 256 ? trimmed : undefined;
}

function parseStoredAttribution(raw: string | null): StoredAttribution {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return {
      utmSource: readCleanString(parsed.utmSource ?? parsed.utm_source),
      utmMedium: readCleanString(parsed.utmMedium ?? parsed.utm_medium),
      utmCampaign: readCleanString(parsed.utmCampaign ?? parsed.utm_campaign),
      utmContent: readCleanString(parsed.utmContent ?? parsed.utm_content),
      utmTerm: readCleanString(parsed.utmTerm ?? parsed.utm_term),
      referralCode: readCleanString(parsed.referralCode ?? parsed.ref),
      landingPath: readCleanString(parsed.landingPath ?? parsed.landing_path),
      odOrigin: readCleanString(parsed.odOrigin ?? parsed.od_origin ?? parsed.sourceProduct),
      odEntryId: readCleanString(parsed.odEntryId ?? parsed.od_entry_id ?? parsed.entryId),
      odEntrySource: readCleanString(
        parsed.odEntrySource ?? parsed.od_entry_source ?? parsed.sourceDetail,
      ),
      odEntryAt: readCleanString(parsed.odEntryAt ?? parsed.od_entry_at ?? parsed.entryOccurredAt),
      odCampaignId: readCleanString(
        parsed.odCampaignId ?? parsed.od_campaign_id ?? parsed.campaignId,
      ),
      odPlacementId: readCleanString(
        parsed.odPlacementId ?? parsed.od_placement_id ?? parsed.placementId,
      ),
      odConversionSource: readCleanString(
        parsed.odConversionSource ?? parsed.od_conversion_source ?? parsed.conversionSource,
      ),
    };
  } catch {
    // fail-open: a malformed attribution value is treated as empty.
    return {};
  }
}

function parseOdAttrCookie(raw: string | null): StoredAttribution {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    // od-landing writes compact keys { s, m, c, ct, tm, lp, ref } where `ref` is the
    // organic referrer hostname (NOT an invite referralCode).
    let utmSource = readCleanString(parsed.utmSource ?? parsed.utm_source ?? parsed.s);
    let utmMedium = readCleanString(parsed.utmMedium ?? parsed.utm_medium ?? parsed.m);
    const utmCampaign = readCleanString(parsed.utmCampaign ?? parsed.utm_campaign ?? parsed.c);
    const utmContent = readCleanString(parsed.utmContent ?? parsed.utm_content ?? parsed.ct);
    const utmTerm = readCleanString(parsed.utmTerm ?? parsed.utm_term ?? parsed.tm);
    const landingPath = readCleanString(parsed.landingPath ?? parsed.landing_path ?? parsed.lp);
    if (!utmSource) {
      const refHost = readCleanString(parsed.ref);
      if (refHost) {
        utmSource = refHost;
        utmMedium = "referrer";
      }
    }
    return {
      ...(utmSource ? { utmSource } : {}),
      ...(utmMedium ? { utmMedium } : {}),
      ...(utmCampaign ? { utmCampaign } : {}),
      ...(utmContent ? { utmContent } : {}),
      ...(utmTerm ? { utmTerm } : {}),
      ...(landingPath ? { landingPath } : {}),
      // Only honor explicit referralCode in cookie (never `ref`, which is organic referrer host).
      ...(readCleanString(parsed.referralCode)
        ? { referralCode: readCleanString(parsed.referralCode) }
        : {}),
      ...(readCleanString(parsed.odOrigin ?? parsed.od_origin ?? parsed.sourceProduct)
        ? { odOrigin: readCleanString(parsed.odOrigin ?? parsed.od_origin ?? parsed.sourceProduct) }
        : {}),
      ...(readCleanString(parsed.odEntryId ?? parsed.od_entry_id ?? parsed.entryId)
        ? { odEntryId: readCleanString(parsed.odEntryId ?? parsed.od_entry_id ?? parsed.entryId) }
        : {}),
      ...(readCleanString(parsed.odEntrySource ?? parsed.od_entry_source ?? parsed.sourceDetail)
        ? {
            odEntrySource: readCleanString(
              parsed.odEntrySource ?? parsed.od_entry_source ?? parsed.sourceDetail,
            ),
          }
        : {}),
      ...(readCleanString(parsed.odEntryAt ?? parsed.od_entry_at ?? parsed.entryOccurredAt)
        ? {
            odEntryAt: readCleanString(
              parsed.odEntryAt ?? parsed.od_entry_at ?? parsed.entryOccurredAt,
            ),
          }
        : {}),
      ...(readCleanString(parsed.odCampaignId ?? parsed.od_campaign_id ?? parsed.campaignId)
        ? {
            odCampaignId: readCleanString(
              parsed.odCampaignId ?? parsed.od_campaign_id ?? parsed.campaignId,
            ),
          }
        : {}),
      ...(readCleanString(parsed.odPlacementId ?? parsed.od_placement_id ?? parsed.placementId)
        ? {
            odPlacementId: readCleanString(
              parsed.odPlacementId ?? parsed.od_placement_id ?? parsed.placementId,
            ),
          }
        : {}),
      ...(readCleanString(
        parsed.odConversionSource ?? parsed.od_conversion_source ?? parsed.conversionSource,
      )
        ? {
            odConversionSource: readCleanString(
              parsed.odConversionSource ?? parsed.od_conversion_source ?? parsed.conversionSource,
            ),
          }
        : {}),
    };
  } catch {
    // fail-open: a malformed attribution value is treated as empty.
    return {};
  }
}

function readOdAttrCookie(): StoredAttribution {
  if (typeof document === "undefined" || !document.cookie) return {};
  for (const part of document.cookie.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name !== "od_attr") continue;
    const value = part.slice(idx + 1).trim();
    try {
      return parseOdAttrCookie(decodeURIComponent(value));
    } catch {
      return parseOdAttrCookie(value);
    }
  }
  return {};
}

function readUrlAttribution(): StoredAttribution {
  if (typeof window === "undefined") return {};
  const params = new URLSearchParams(window.location.search);
  const utmSource = readCleanString(params.get("utm_source"));
  const utmMedium = readCleanString(params.get("utm_medium"));
  const utmCampaign = readCleanString(params.get("utm_campaign"));
  const utmContent = readCleanString(params.get("utm_content"));
  const utmTerm = readCleanString(params.get("utm_term"));
  const referralCode = readCleanString(params.get("ref"));
  const odOrigin = readCleanString(params.get("od_origin"));
  const odEntryId = readCleanString(params.get("od_entry_id"));
  const odEntrySource = readCleanString(params.get("od_entry_source"));
  const odEntryAt = readCleanString(params.get("od_entry_at"));
  const odCampaignId = readCleanString(params.get("od_campaign_id"));
  const odPlacementId = readCleanString(params.get("od_placement_id"));
  const odConversionSource = readCleanString(params.get("od_conversion_source"));
  const hasAny = Boolean(
    utmSource ||
    utmMedium ||
    utmCampaign ||
    utmContent ||
    utmTerm ||
    referralCode ||
    odOrigin ||
    odEntryId ||
    odEntrySource ||
    odEntryAt ||
    odCampaignId ||
    odPlacementId ||
    odConversionSource,
  );
  return {
    ...(utmSource ? { utmSource } : {}),
    ...(utmMedium ? { utmMedium } : {}),
    ...(utmCampaign ? { utmCampaign } : {}),
    ...(utmContent ? { utmContent } : {}),
    ...(utmTerm ? { utmTerm } : {}),
    ...(referralCode ? { referralCode } : {}),
    ...(odOrigin ? { odOrigin } : {}),
    ...(odEntryId ? { odEntryId } : {}),
    ...(odEntrySource ? { odEntrySource } : {}),
    ...(odEntryAt ? { odEntryAt } : {}),
    ...(odCampaignId ? { odCampaignId } : {}),
    ...(odPlacementId ? { odPlacementId } : {}),
    ...(odConversionSource ? { odConversionSource } : {}),
    ...(hasAny ? { landingPath: window.location.pathname || "/" } : {}),
  };
}

/**
 * Captures UTM / `ref` / `od_*` params from the current URL into localStorage so
 * subsequent in-app navigation before One Tap fires does not lose landing attribution.
 * The OpenDesign device ID (`od_device_id`) is never read or stored.
 */
export function persistOneTapLandingAttribution(): void {
  if (typeof window === "undefined") return;
  captureWebAttributionFromWindow();
  const fromUrl = readUrlAttribution();
  if (Object.values(fromUrl).every((v) => v === undefined)) return;
  try {
    const existing = parseStoredAttribution(
      safeLocalStorage()?.getItem(ONETAP_ATTRIBUTION_STORAGE_ENTRY) ?? null,
    );
    const merged: StoredAttribution = { ...existing, ...fromUrl };
    safeLocalStorage()?.setItem(ONETAP_ATTRIBUTION_STORAGE_ENTRY, JSON.stringify(merged));
  } catch {
    // fail-open: ignore storage unavailability.
  }
}

/**
 * Resolves attribution using strict priority:
 * 1. Current URL query parameters
 * 2. Persisted localStorage (`om_onetap_attribution_v1` / `od_attr`)
 * 3. `od_attr` cookie
 * No device ID is ever included.
 */
export function collectOneTapAttribution() {
  const fromUrl = readUrlAttribution();
  let fromStorage: StoredAttribution = {};
  let fromOdAttrStorage: StoredAttribution = {};
  try {
    fromStorage = parseStoredAttribution(
      safeLocalStorage()?.getItem(ONETAP_ATTRIBUTION_STORAGE_ENTRY) ?? null,
    );
    fromOdAttrStorage = parseStoredAttribution(safeLocalStorage()?.getItem("od_attr") ?? null);
  } catch {
    // fail-open: ignore storage unavailability.
  }
  const fromOdAttrCookie = readOdAttrCookie();
  const fromWebAttr = getWebAttribution() ?? {};

  const pick = <K extends keyof StoredAttribution>(key: K): string | undefined =>
    fromUrl[key] ?? fromStorage[key] ?? fromOdAttrStorage[key] ?? fromOdAttrCookie[key];

  const utmSource = pick("utmSource") ?? fromWebAttr.utm_source ?? fromWebAttr.referring_domain;
  const utmMedium =
    pick("utmMedium") ??
    fromWebAttr.utm_medium ??
    (!pick("utmSource") && !fromWebAttr.utm_source && fromWebAttr.referring_domain
      ? "referrer"
      : undefined);
  const utmCampaign = pick("utmCampaign") ?? fromWebAttr.utm_campaign;
  const utmContent = pick("utmContent") ?? fromWebAttr.utm_content;
  const utmTerm = pick("utmTerm") ?? fromWebAttr.utm_term;
  const referralCode = pick("referralCode");
  const landingPath =
    fromUrl.landingPath ??
    fromStorage.landingPath ??
    fromOdAttrStorage.landingPath ??
    fromOdAttrCookie.landingPath ??
    fromWebAttr.landing_path ??
    (typeof window !== "undefined" ? window.location.pathname || "/" : "/");

  const sourceProduct = pick("odOrigin");
  const entryId = pick("odEntryId");
  const sourceDetail = pick("odEntrySource");
  const entryOccurredAt = pick("odEntryAt");
  const campaignId = pick("odCampaignId");
  const placementId = pick("odPlacementId");
  const conversionSource = pick("odConversionSource");

  const odEntry =
    sourceProduct ||
    entryId ||
    sourceDetail ||
    entryOccurredAt ||
    campaignId ||
    placementId ||
    conversionSource
      ? {
          ...(sourceProduct ? { sourceProduct } : {}),
          ...(entryId ? { entryId } : {}),
          ...(sourceDetail ? { sourceDetail } : {}),
          ...(entryOccurredAt ? { entryOccurredAt } : {}),
          ...(campaignId ? { campaignId } : {}),
          ...(placementId ? { placementId } : {}),
          ...(conversionSource ? { conversionSource } : {}),
        }
      : undefined;

  const attribution = {
    ...(utmSource ? { utmSource } : {}),
    ...(utmMedium ? { utmMedium } : {}),
    ...(utmCampaign ? { utmCampaign } : {}),
    ...(utmContent ? { utmContent } : {}),
    ...(utmTerm ? { utmTerm } : {}),
    ...(fromWebAttr.utm_id ? { utmId: fromWebAttr.utm_id } : {}),
    ...(fromWebAttr.gclid ? { gclid: fromWebAttr.gclid } : {}),
    ...(fromWebAttr.gbraid ? { gbraid: fromWebAttr.gbraid } : {}),
    ...(fromWebAttr.wbraid ? { wbraid: fromWebAttr.wbraid } : {}),
    ...(fromWebAttr.dclid ? { dclid: fromWebAttr.dclid } : {}),
    ...(fromWebAttr.gad_source ? { gadSource: fromWebAttr.gad_source } : {}),
    ...(fromWebAttr.gad_campaignid ? { gadCampaignid: fromWebAttr.gad_campaignid } : {}),
    ...(fromWebAttr.gads_adgroup_id ? { gadsAdgroupId: fromWebAttr.gads_adgroup_id } : {}),
    ...(fromWebAttr.gads_creative_id ? { gadsCreativeId: fromWebAttr.gads_creative_id } : {}),
    ...(fromWebAttr.gads_keyword ? { gadsKeyword: fromWebAttr.gads_keyword } : {}),
    ...(fromWebAttr.msclkid ? { msclkid: fromWebAttr.msclkid } : {}),
    ...(fromWebAttr.fbclid ? { fbclid: fromWebAttr.fbclid } : {}),
    ...(fromWebAttr.ttclid ? { ttclid: fromWebAttr.ttclid } : {}),
    ...(fromWebAttr.twclid ? { twclid: fromWebAttr.twclid } : {}),
    ...(fromWebAttr.li_fat_id ? { liFatId: fromWebAttr.li_fat_id } : {}),
    ...(fromWebAttr._gl ? { _gl: fromWebAttr._gl } : {}),
    ...(fromWebAttr.referring_domain ? { referringDomain: fromWebAttr.referring_domain } : {}),
    landingPath,
    ...(odEntry ? { odEntry } : {}),
  };

  return { attribution, referralCode, utmSource, utmMedium, utmCampaign, utmContent, utmTerm };
}

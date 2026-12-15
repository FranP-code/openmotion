import { sanitizeBrowserDeviceId, sanitizeEntryId, sanitizeHookId } from "../cloud-tracking.ts";
import {
  OD_SILENT_SIGNIN_COMPLETE_PATH,
  OD_SILENT_SIGNIN_RESULT_PARAM,
} from "../../shared/od-silent-signin.ts";
import { assertSafeReturnTo } from "./return-to.ts";
import { parseCookies } from "./session.ts";
import {
  ATTRIBUTION_KEYS,
  DEFAULT_ATTRIBUTION_SOURCE,
  OD_ATTRIBUTION_KEYS,
  extractAttributionFromSearchParams,
  parseOdAttrCookieValue,
  resolveEffectiveAttributionSource,
  sanitizeAttributionValue,
} from "../../tracking/attribution.ts";

export function extractLoginAttributionForOidc(
  reqUrl: string,
  cookieHeader: string | undefined,
  options: { silent: boolean },
): Record<string, string> {
  const out: Record<string, string> = {};
  let ownHost: string | undefined;
  try {
    const parsed = new URL(reqUrl);
    ownHost = parsed.hostname;
    const urlAttr = extractAttributionFromSearchParams(parsed.searchParams);
    for (const [k, v] of Object.entries(urlAttr)) {
      if (v) out[k] = v;
    }
    for (const key of OD_ATTRIBUTION_KEYS) {
      const val = sanitizeAttributionValue(key, parsed.searchParams.get(key));
      if (val) out[key] = val;
    }
  } catch {
    // fail-open: ignore unparseable request URL.
  }
  const cookies = parseCookies(cookieHeader);
  const cookieAttr = parseOdAttrCookieValue(cookies.od_attr, ownHost);
  for (const key of ATTRIBUTION_KEYS) {
    const val = cookieAttr[key];
    if (val && !out[key]) out[key] = val;
  }
  if (!options.silent && !out.utm_source) {
    const resolved = resolveEffectiveAttributionSource(
      { ...cookieAttr, ...out },
      DEFAULT_ATTRIBUTION_SOURCE,
    );
    if (resolved.utmSource) out.utm_source = resolved.utmSource;
    if (resolved.utmMedium && !out.utm_medium) out.utm_medium = resolved.utmMedium;
    else if (!out.utm_medium && resolved.utmSource === DEFAULT_ATTRIBUTION_SOURCE) {
      out.utm_medium = "satellite";
    }
  }
  return out;
}

/**
 * Silent sign-in: a `prompt=none` attempt started by Studio to adopt an existing OpenDesign session without
 * interaction. It runs automatically on ordinary page loads, so it must never disturb an interactive sign-in that
 * is in flight in another tab:
 *
 * - its OIDC `state` carries {@link SILENT_SIGNIN_STATE_PREFIX}, so the callback classifies the attempt from the
 *   query alone (even after its cookie expired);
 * - its transaction secret, return path and attribution live in a cookie named after that state, never in the
 *   shared `om_oidc_tx` / `om_auth_attr` cookies, and the callback clears only that cookie.
 */
export const SILENT_SIGNIN_STATE_PREFIX = "s.";

export function isSilentSignInState(state: string): boolean {
  return state.startsWith(SILENT_SIGNIN_STATE_PREFIX);
}

interface SilentSignInAttempt {
  txCookieValue: string | null;
  returnTo: string;
  attribution: ReturnType<typeof parseAuthAttributionCookie>;
}

export function readSilentSignInAttempt(
  raw: string | undefined,
  base: string,
): SilentSignInAttempt {
  const fallback: SilentSignInAttempt = {
    txCookieValue: null,
    returnTo: base + OD_SILENT_SIGNIN_COMPLETE_PATH,
    attribution: { hookId: "silent_sync" },
  };
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(decodeURIComponent(raw)) as { tx?: unknown; returnTo?: unknown };
    return {
      txCookieValue: typeof parsed.tx === "string" && parsed.tx ? parsed.tx : null,
      returnTo: base
        ? fallback.returnTo
        : assertSafeReturnTo(typeof parsed.returnTo === "string" ? parsed.returnTo : null, base),
      attribution: { ...parseAuthAttributionCookie(raw), hookId: "silent_sync" },
    };
  } catch {
    return fallback;
  }
}

export function silentSignInErrorLocation(
  returnTo: string,
  result: "login_required" | "miss",
  base: string,
): string {
  const target = new URL(assertSafeReturnTo(returnTo, base), "http://local.invalid");
  target.searchParams.set(OD_SILENT_SIGNIN_RESULT_PARAM, result);
  return `${target.pathname}${target.search}${target.hash}`;
}

export function parseAuthAttributionCookie(raw: string | undefined): {
  hookId?: string;
  entryId?: string;
  deviceId?: string;
  startedAt?: number;
} {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(decodeURIComponent(raw)) as {
      hookId?: unknown;
      entryId?: unknown;
      deviceId?: unknown;
      startedAt?: unknown;
    };
    return {
      hookId: typeof parsed.hookId === "string" ? sanitizeHookId(parsed.hookId) : undefined,
      entryId: typeof parsed.entryId === "string" ? sanitizeEntryId(parsed.entryId) : undefined,
      deviceId:
        typeof parsed.deviceId === "string" ? sanitizeBrowserDeviceId(parsed.deviceId) : undefined,
      startedAt:
        typeof parsed.startedAt === "number" && Number.isFinite(parsed.startedAt)
          ? parsed.startedAt
          : undefined,
    };
  } catch {
    // fail-open: malformed attribution is optional and supplies no tracking fields.
    return {};
  }
}

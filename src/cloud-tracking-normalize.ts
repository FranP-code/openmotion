import { exportFailureCodes, exportFailureStages } from "../tracking/tool-fields.ts";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const EXPORT_FAILURE_STAGE_SET: ReadonlySet<string> = new Set(exportFailureStages);
const EXPORT_FAILURE_CODE_SET: ReadonlySet<string> = new Set(exportFailureCodes);

export const LOCALE_HEADER_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export function parseBrowserClientHeaders(
  userAgent: string | null | undefined,
  acceptLanguage: string | null | undefined,
): { platform?: string; os?: string; locale?: string; electron?: true } {
  const ua = typeof userAgent === "string" ? userAgent : "";
  let platform: string | undefined;
  let osName: string | undefined;
  if (/iPhone|iPad|iPod/i.test(ua)) {
    platform = "ios";
    osName = "iOS";
  } else if (/Android/i.test(ua)) {
    platform = "android";
    osName = "Android";
  } else if (/Mac OS X|Macintosh/i.test(ua)) {
    platform = "darwin";
    osName = "macOS";
  } else if (/Windows NT|Win64|WOW64/i.test(ua)) {
    platform = "win32";
    osName = "Windows";
  } else if (/Linux|X11|CrOS/i.test(ua)) {
    platform = "linux";
    osName = "Linux";
  }
  let locale: string | undefined;
  if (typeof acceptLanguage === "string") {
    const first = acceptLanguage.split(",")[0]?.split(";")[0]?.trim();
    if (first && first.length <= 32 && LOCALE_HEADER_PATTERN.test(first)) {
      locale = first;
    }
  }
  return {
    ...(platform ? { platform } : {}),
    ...(osName ? { os: osName } : {}),
    ...(locale ? { locale } : {}),
    ...(/(?:^|\s)Electron\/[\d.]+(?:\s|$)/i.test(ua) ? { electron: true as const } : {}),
  };
}

export function resolveNodeTracertEndpoint(
  endpoint: string | undefined,
  env: NodeJS.ProcessEnv,
): string | undefined | null {
  if (!endpoint) return undefined;
  if (!endpoint.startsWith("/")) return endpoint;
  const rawOrigin = (env.APP_PUBLIC_ORIGIN ?? "").trim();
  if (!rawOrigin) return null;
  try {
    const origin = new URL(rawOrigin);
    const isHttps = origin.protocol === "https:";
    const isLoopbackHttp =
      origin.protocol === "http:" && LOOPBACK_HOSTS.has(origin.hostname.toLowerCase());
    if (!isHttps && !isLoopbackHttp) return null;
    return new URL(endpoint, origin.origin).toString();
  } catch {
    // fail-open: an unparsable origin has no endpoint.
    return null;
  }
}

export function normalizeExportFailureStage(
  raw: string | null | undefined,
): (typeof exportFailureStages)[number] {
  if (!raw) return "unknown";
  const normalized = raw.trim().toLowerCase();
  if (EXPORT_FAILURE_STAGE_SET.has(normalized)) {
    return normalized as (typeof exportFailureStages)[number];
  }
  if (normalized === "hydrating" || normalized === "enqueue") return "queued";
  if (normalized === "uploading") return "finalize";
  return "unknown";
}

export function normalizeExportFailureCode(
  raw: string | null | undefined,
): (typeof exportFailureCodes)[number] {
  if (!raw) return "EXPORT_FAILED";
  const normalized = raw.trim().toUpperCase();
  if (EXPORT_FAILURE_CODE_SET.has(normalized)) {
    return normalized as (typeof exportFailureCodes)[number];
  }
  if (normalized === "EXPORT_UPLOAD_FAILED") return "EXPORT_FINALIZE_FAILED";
  return "EXPORT_FAILED";
}

import { createTracker } from "./core.ts";
import type { Registry } from "./core.ts";
import type { BrowserAttribution } from "./attribution.ts";
export function createBrowserTracking<const R extends Registry>(options: {
  endpoint: string;
  registry: R;
  enabled: boolean;
  flushIntervalMs?: number;
  isEnabled?: () => boolean;
  getDeviceId?: () => string | null | undefined;
  getAttribution?: () => BrowserAttribution | null | undefined;
  getClientType?: () => "desktop" | "web";
}) {
  const endpoint = new URL(options.endpoint, window.location.href);
  if (endpoint.origin !== window.location.origin || endpoint.username || endpoint.password)
    throw new Error("SAME_ORIGIN_REQUIRED");
  const context = new URLSearchParams(window.location.search).get("tracking_context");
  if (context && /^[0-9a-f-]{36}$/i.test(context)) endpoint.searchParams.set("context", context);
  const tracking = createTracker({
    ...options,
    entrypoint: "studio",
    send: async (events, signal) => {
      if (signal.aborted) return "drop";
      try {
        const rawDeviceId = options.getDeviceId?.();
        const deviceId =
          typeof rawDeviceId === "string" && rawDeviceId.trim() ? rawDeviceId.trim() : undefined;
        const rawAttribution = options.getAttribution?.();
        const attribution =
          rawAttribution && Object.keys(rawAttribution).length > 0 ? rawAttribution : undefined;
        const bodyPayload: Record<string, unknown> = { events };
        if (deviceId) bodyPayload.device_id = deviceId;
        if (attribution) bodyPayload.attribution = attribution;
        if (options.getClientType?.() === "desktop") bodyPayload.client_type = "desktop";
        const response = await fetch(endpoint, {
          method: "POST",
          redirect: "error",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(bodyPayload),
          keepalive: true,
          signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
        });
        if (signal.aborted) return "drop";
        if (!response.ok)
          return response.status >= 500 || response.status === 429 ? "retry" : "drop";
        const receipt = (await response.json()) as { enabled?: boolean };
        if (receipt.enabled === false) tracking.setEnabled(false);
        return "accepted";
      } catch {
        return signal.aborted ? "drop" : "retry";
      }
    },
  });
  return tracking;
}

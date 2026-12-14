import { buildBrowserTrackingRuntimeConfig } from "../shared/tracking-runtime-config.ts";
import { type CloudTrackingHandle } from "./cloud-tracking.ts";

export function disabledCloudTracking(reason: "environment" | null): CloudTrackingHandle {
  const browserRuntimeConfig = buildBrowserTrackingRuntimeConfig({
    posthogEnabled: false,
    allowlistEnabled: false,
    locked: true,
    reason: reason ?? "cloud",
    tracert: null,
  });
  return {
    isEnabled: () => false,
    isPosthogEnabled: () => false,
    isTracertEnabled: () => false,
    lockReason: () => reason,
    browserConfig: () => browserRuntimeConfig,
    acceptBrowserBatch: () => 0,
    trackWebSignInResult: () => {},
    trackWorkGenerationStage: () => {},
    trackMediaGenerationRequested: () => {},
    trackMediaGenerationSubmitted: () => {},
    trackMediaGenerationRejected: () => {},
    trackMediaGenerationResult: () => {},
    trackTaskAccepted: () => {},
    trackTaskTerminal: () => {},
    trackExportResult: () => {},
    trackMcpToolStarted: () => {},
    trackMcpToolFinished: () => {},
    trackProjectCreateResult: () => {},
    flush: async () => null,
    shutdown: async () => {},
  };
}

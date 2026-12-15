import { mountedServiceSession, serviceFetch } from "./runtime/diagnosticRequests";
import type { GatewayStatus, Model, GenerationJob, GenerateInput } from "../../../shared/gateway";
import { getPrivateCacheEpoch, subscribePrivateCacheInvalidation } from "./swrCache";
import { classifyAuthFailure, reportAuthFailure } from "./sessionIntents";
export type {
  GatewayStatus,
  Model,
  GenerationJob,
  GenerateInput,
  Modality,
  GeneratedAsset,
} from "../../../shared/gateway";

export type CloudApiError = Error & {
  status?: number;
  code?: string;
  errorCode?: string;
  applied?: boolean;
};

const GATEWAY_CACHE_TTL_MS = 5_000;
const cacheEnabled =
  typeof process === "undefined" || (!process.env?.VITEST && process.env?.NODE_ENV !== "test");

export type GatewayCatalog = {
  status: GatewayStatus;
  models: Model[];
  mode?: "opendesign" | "mock";
  defaults?: GatewayStatus["routes"];
};

let cacheGeneration = 0;
let cachedGateway: { value: GatewayCatalog; expiresAt: number } | null = null;
let inflightModels: Promise<Model[]> | null = null;
let inflightGateway: Promise<GatewayCatalog> | null = null;
let inflightRefresh: Promise<GatewayCatalog> | null = null;
let gatewayConsoleUrl: string | undefined;

export const getGatewayConsoleUrl = () => gatewayConsoleUrl;

export function invalidateGatewayCache(): void {
  cacheGeneration++;
  cachedGateway = null;
  inflightModels = null;
  inflightGateway = null;
  inflightRefresh = null;
}

subscribePrivateCacheInvalidation(invalidateGatewayCache);

function requestMotionApi(path: string, method: string, body: unknown) {
  return serviceFetch("/motion-api/" + path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function requestDiagnosticArchive(errors: readonly unknown[]) {
  return requestMotionApi("diagnostics", "POST", { errors });
}

export async function gatewayRequest<T>(
  path: string,
  method = "GET",
  body?: unknown,
  options?: { suppressAuthRecovery?: boolean },
): Promise<T> {
  if (method.toUpperCase() !== "GET" && method.toUpperCase() !== "HEAD") invalidateGatewayCache();
  const response = await requestMotionApi(path, method, body);
  let data: Record<string, unknown> = {};
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    // Non-JSON response body.
  }
  if (!response.ok) {
    const message =
      typeof data.error === "string"
        ? data.error
        : data.error &&
            typeof data.error === "object" &&
            typeof (data.error as { message?: unknown }).message === "string"
          ? String((data.error as { message: string }).message)
          : `Model gateway request failed (${response.status})`;
    const code =
      typeof data.code === "string"
        ? data.code
        : data.error &&
            typeof data.error === "object" &&
            typeof (data.error as { code?: unknown }).code === "string"
          ? String((data.error as { code: string }).code)
          : undefined;
    const error = new Error(message) as CloudApiError;
    error.status = response.status;
    if (code) error.code = code;
    if (typeof data.errorCode === "string") error.errorCode = data.errorCode;
    if (data.applied === false) error.applied = false;
    const authRecovery = classifyAuthFailure(response.status, data, message, code);
    const isMutating = method.toUpperCase() !== "GET" && method.toUpperCase() !== "HEAD";
    if (
      !mountedServiceSession() &&
      authRecovery &&
      (authRecovery.kind === "auth_unavailable" || (isMutating && !options?.suppressAuthRecovery))
    ) {
      void reportAuthFailure(authRecovery);
    }
    throw error;
  }
  return data as T;
}

export async function loadModels(options?: { refresh?: boolean }): Promise<Model[]> {
  if (!options?.refresh && inflightModels) return inflightModels;
  const epoch = getPrivateCacheEpoch();
  const run = (async () => {
    const models: Model[] = [];
    let offset: number | null = 0;
    do {
      const query = new URLSearchParams({ offset: String(offset) });
      if (options?.refresh) query.set("refresh", "true");
      const page: { models?: Model[]; nextOffset?: number | null } = await gatewayRequest(
        `models?${query.toString()}`,
      );
      if (epoch !== getPrivateCacheEpoch()) throw new DOMException("Aborted", "AbortError");
      if (Array.isArray(page.models)) models.push(...page.models);
      offset = typeof page.nextOffset === "number" ? page.nextOffset : null;
    } while (offset !== null && models.length < 5000);
    return models;
  })();
  if (!options?.refresh) inflightModels = run;
  return run.finally(() => {
    if (inflightModels === run) inflightModels = null;
  });
}

function normalizeStatus(raw: Partial<GatewayStatus> | null | undefined): GatewayStatus {
  return {
    providers: Array.isArray(raw?.providers) ? raw.providers : [],
    agents: Array.isArray(raw?.agents) ? raw.agents : [],
    routes: raw?.routes && typeof raw.routes === "object" ? raw.routes : {},
    capabilities: Array.isArray(raw?.capabilities) ? raw.capabilities : [],
    ...(typeof raw?.consoleUrl === "string" && raw.consoleUrl
      ? { consoleUrl: raw.consoleUrl }
      : {}),
  };
}

export async function loadGateway(options?: { refresh?: boolean }): Promise<GatewayCatalog> {
  const refresh = Boolean(options?.refresh);
  if (inflightRefresh) return inflightRefresh;
  if (refresh) {
    invalidateGatewayCache();
  } else {
    if (cacheEnabled && cachedGateway && cachedGateway.expiresAt > Date.now()) {
      return cachedGateway.value;
    }
    if (inflightGateway) return inflightGateway;
  }
  const suffix = refresh ? "?refresh=true" : "";
  const generation = cacheGeneration;
  const epoch = getPrivateCacheEpoch();
  const current = () => {
    if (epoch !== getPrivateCacheEpoch()) throw new DOMException("Aborted", "AbortError");
  };
  const loadCapabilities = () => {
    current();
    return gatewayRequest<Partial<GatewayStatus>>("models/capabilities");
  };
  const loadFallbackModels = () => {
    current();
    return loadModels(refresh ? { refresh: true } : undefined);
  };
  const run = Promise.all([
    gatewayRequest<Partial<GatewayStatus>>(`models/status${suffix}`)
      .then((res) => (Array.isArray(res?.providers) ? res : loadCapabilities().catch(() => res)))
      .catch(loadCapabilities),
    gatewayRequest<Partial<Pick<GatewayCatalog, "models" | "mode" | "defaults">>>(
      `models/catalog${suffix}`,
    )
      .then(async (res) =>
        Array.isArray(res?.models) ? res : { ...res, models: await loadFallbackModels() },
      )
      .catch(async () => ({
        models: await loadFallbackModels(),
        mode: undefined,
        defaults: undefined,
      })),
  ]).then(([rawStatus, catalog]) => {
    current();
    const result = {
      status: normalizeStatus(rawStatus),
      models: Array.isArray(catalog.models) ? catalog.models : [],
      mode: catalog.mode,
      defaults: catalog.defaults,
    };
    if (generation === cacheGeneration && result.status.consoleUrl) {
      gatewayConsoleUrl = result.status.consoleUrl;
    }
    if (cacheEnabled && generation === cacheGeneration) {
      cachedGateway = { value: result, expiresAt: Date.now() + GATEWAY_CACHE_TTL_MS };
    }
    return result;
  });
  inflightGateway = run;
  if (refresh) inflightRefresh = run;
  return run.finally(() => {
    if (inflightGateway === run) inflightGateway = null;
    if (inflightRefresh === run) inflightRefresh = null;
  });
}
/** Shared entry point for future property panels and other editor consumers. */
export function generateAsset(input: GenerateInput) {
  return gatewayRequest<{ job: GenerationJob }>("models/generate", "POST", input);
}

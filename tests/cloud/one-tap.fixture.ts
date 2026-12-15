import { createHash } from "node:crypto";
import { parseConfig, type AppConfig } from "../../src/infra/config.ts";
export const PUBLIC_ORIGIN = "https://app.open-design.ai";
export const AMR_API_URL = "https://amr-api.open-design.ai";
export const AMR_INTERNAL_ONE_TAP_URL = "http://amr-api.internal.svc.cluster.local:8080";
export const INTERNAL_TOKEN = "test-internal-s2s-token";
export const ONE_TAP_INTERNAL_TOKEN = "test-dedicated-onetap-s2s-token";

export function makeConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return parseConfig({
    NODE_ENV: "test",
    WORKER_ROLE: "api",
    APP_PUBLIC_ORIGIN: PUBLIC_ORIGIN,
    AUTH_MODE: "oidc",
    OIDC_ISSUER: "https://amr-api.open-design.ai/oauth",
    OIDC_CLIENT_ID: "openmotion-cloud-client",
    OIDC_CLIENT_SECRET: "ephemeral-test-client-secret",
    SESSION_SECRET: "0".repeat(32),
    MODEL_GATEWAY_MODE: "mock",
    OPENDESIGN_API_URL: AMR_API_URL,
    OPENDESIGN_ONE_TAP_INTERNAL_URL: AMR_INTERNAL_ONE_TAP_URL,
    OPENDESIGN_ONE_TAP_INTERNAL_TOKEN: ONE_TAP_INTERNAL_TOKEN,
    OPENDESIGN_CONSOLE_URL: "https://open-design.ai/cloud",
    OPENDESIGN_PRICING_URL: "https://open-design.ai/pricing",
    OPENDESIGN_INTERNAL_API_TOKEN: INTERNAL_TOKEN,
    DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/openmotion",
    REDIS_URL: "redis://127.0.0.1:6379",
    ...overrides,
  });
}

export function extractCookieValue(setCookieHeaders: string[], name: string): string | null {
  for (const header of setCookieHeaders) {
    const match = new RegExp(`^${name}=([^;]*)`).exec(header.trim());
    if (match) return decodeURIComponent(match[1]);
  }
  return null;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

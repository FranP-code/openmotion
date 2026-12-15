import { serverEnv } from "./process-env.ts";

// The gateway strips this prefix before routing. Keep internal route patterns root-relative.
export function normalizePublicBasePath(value: string | undefined): string {
  const path = (value ?? "").trim().replace(/\/+$/, "");
  if (!path) return "";
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (!/^([/][A-Za-z0-9_~-][A-Za-z0-9._~-]*)+$/.test(normalized)) {
    throw new Error("INVALID_CONFIG: MOTION_PUBLIC_BASE_PATH must be a local path");
  }
  return normalized;
}

export function publicBasePath(): string {
  return normalizePublicBasePath(serverEnv.motionPublicBasePath());
}

export function withPublicBase(path: string): string {
  return publicBasePath() + path;
}

// A gateway can reserve a service subtree inside the application's navigation mount.
export function motionMountPath(base = publicBasePath()): string {
  return base.replace(/\/_svc$/, "");
}

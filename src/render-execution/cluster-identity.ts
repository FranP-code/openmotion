/** Names shared with the render cluster manifests and TLS identities; they change only together with them. */
export const RENDER_TLS_DIR = "/var/run/openmotion-render-tls";
export const RENDER_SCHEDULER_SERVICE_HOST =
  "openmotion-render-scheduler.openmotion.svc.cluster.local";
export const RENDER_SCHEDULER_TLS_NAME = "render-scheduler.openmotion.internal";
export const RENDER_BROKER_TLS_NAME = "render-broker.openmotion.internal";
export const RENDER_NODE_POOL = "openmotion";
export const RENDER_GUEST_APP_NAME = "openmotion-render-guest";
export const RENDER_ROLE_KEY = "r1.openmotion/role";
export const RENDER_ATTEMPT_KEY = "r1.openmotion/attempt";
export const RENDER_DEADLINE_KEY = "r1.openmotion/deadline";
export const RENDER_INPUT_IDENTITY_KEY = "r1.openmotion/input-identity";
export const RENDER_CLIENT_CERT_KEY = "r1.openmotion/client-cert";

export function renderServiceAccount(role: string): string {
  return `openmotion-render-${role}`;
}

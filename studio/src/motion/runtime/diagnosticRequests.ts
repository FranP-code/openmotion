import type { ShellSdk } from "@opendesignai/shell-sdk";
import {
  isMountedServicePath,
  serviceBase,
  serviceRoutePath,
  serviceUrl,
} from "../../../../shared/motion-service-url";

type ServiceSession = { client: ShellSdk["session"]; paused: boolean };
let session: ServiceSession | undefined;

export function connectServiceSession(client: ShellSdk["session"]): () => void {
  session = { client, paused: false };
  return () => {
    if (session?.client === client) session = undefined;
  };
}

export function serviceAccountChanged(client: ShellSdk["session"], state: string) {
  if (client === mountedServiceSession()) session = { client, paused: state !== "signed-in" };
}

export function mountedServiceSession() {
  return serviceBase() ? session?.client : undefined;
}

export function serviceReadsPaused() {
  return Boolean(serviceBase() && session?.paused);
}

export function serviceFailureCode(data: Record<string, unknown>) {
  const nested = data?.error as { code?: unknown } | undefined;
  const code = data?.state ?? data?.errorCode ?? data?.code ?? nested?.code;
  return typeof code === "string" && /^[a-z0-9_]{1,64}$/i.test(code) ? code : undefined;
}

function businessRequest(url: string): boolean {
  if (!globalThis.location) return false;
  const target = new URL(url, location.href);
  return (
    target.origin === location.origin &&
    isMountedServicePath(target.pathname) &&
    /^\/(?:api|motion-api|design-api|connect)(?:\/|$)/.test(serviceRoutePath(target.pathname))
  );
}

async function notifySession(current: ServiceSession, status: number, response?: Response) {
  let data: Record<string, unknown> = {};
  if (response?.headers.get("content-type")?.includes("application/json")) {
    data = await response
      .clone()
      .json()
      .catch(() => ({ code: undefined }));
  }
  if (current !== session || current.paused || !serviceBase()) return;
  if (
    (status === 403 && data?.state === "mismatch") ||
    (status === 503 && data?.state === "unavailable")
  ) {
    current.paused = true;
  }
  // Report only the bounded machine code, never service messages or request URLs.
  void current.client.reportAuthFailure({ status, code: serviceFailureCode(data) }).catch(() => {
    console.warn("Motion could not report the service status to the shell", status);
  });
}

export function observeServiceStatus(target: string, deferUnauthorized = false) {
  const current = session;
  if (!current || !serviceBase() || !businessRequest(target)) return;
  return (status: number, response?: Response) => {
    if (status === 403 || status === 503 || (status === 401 && !deferUnauthorized)) {
      return notifySession(current, status, response).catch(() => {
        console.warn("Motion could not read the service status", status);
      });
    }
  };
}

function send(input: RequestInfo | URL, init?: RequestInit) {
  return init === undefined ? globalThis.fetch(input) : globalThis.fetch(input, init);
}

export function serviceFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  deferUnauthorized = false,
): Promise<Response> {
  if (!serviceBase()) return send(input, init);
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const target = serviceUrl(url);
  let request = input;
  if (target !== url) {
    if (typeof input === "string") request = target;
    else if (input instanceof URL) request = new URL(target);
    else request = new Request(target, input);
  }
  const observe = observeServiceStatus(target, deferUnauthorized);
  const pending = send(request, init);
  if (!observe) return pending;
  return pending.then(async (response) => {
    await observe(response.status, response);
    return response;
  });
}

export function serviceEvents(url: string): EventSource {
  return new EventSource(serviceUrl(url));
}

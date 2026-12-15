import type { ShellSdk } from "@opendesignai/shell-sdk";
import {
  isMountedServicePath,
  serviceBase,
  serviceRoutePath,
  serviceUrl,
} from "../../../../shared/motion-service-url";

let session: ShellSdk["session"] | undefined;

/** Register before bootstrap reads, without importing the React session graph into the transport. */
export function connectServiceSession(client: ShellSdk["session"]): () => void {
  session = client;
  return () => {
    if (session === client) session = undefined;
  };
}

export function mountedServiceSession() {
  return serviceBase() ? session : undefined;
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

async function notifySession(client: ShellSdk["session"], status: number, response?: Response) {
  // Never forward a response body, message, request URL or external storage failure.
  let code: string | undefined;
  if (response?.headers.get("content-type")?.includes("application/json")) {
    const data = await response
      .clone()
      .json()
      .catch(() => ({ code: undefined }));
    const value = data?.errorCode ?? data?.code ?? data?.error?.code;
    if (typeof value === "string" && /^[a-z0-9_]{1,64}$/i.test(value)) code = value;
  }
  if (client === mountedServiceSession()) await client.reportAuthFailure({ status, code });
}

/** Capture the requesting mount so a late response cannot log out a subsequent account. */
export function observeServiceStatus(target: string, deferUnauthorized = false) {
  const client = mountedServiceSession();
  if (!client || !businessRequest(target)) return;
  return (status: number, response?: Response) => {
    if (status === 403 || status === 503 || (status === 401 && !deferUnauthorized)) {
      void notifySession(client, status, response).catch(() => {
        console.warn("Motion could not report the service status to the shell", status);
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
  return pending.then((response) => {
    observe(response.status, response);
    return response;
  });
}

export function serviceEvents(url: string): EventSource {
  return new EventSource(serviceUrl(url));
}

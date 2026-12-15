import { serviceReadsPaused, subscribeServiceResume } from "./runtime/diagnosticRequests";
// Workspace reads have different freshness requirements. Each read chooses its next
// interval after success and allows at most one request in flight per endpoint.
export const activeWorkspaceInterval = 1800;

// The editor already owns the project SSE connection. Unscoped views and older
// servers still reconcile through bounded reads.
type ProjectActivity = (
  projectId: string,
  event: "render-updated" | "catalog-changed" | "history-changed" | "connected" | "reconnected",
) => void;
const activityListeners = new Set<ProjectActivity>();

export const notifyProjectActivity: ProjectActivity = (projectId, event) => {
  for (const listener of activityListeners) listener(projectId, event);
};

export function subscribeProjectActivity(listener: ProjectActivity) {
  activityListeners.add(listener);
  return () => {
    activityListeners.delete(listener);
  };
}

export type WorkspaceRead = { attempt: number; error: string; outage?: boolean };
export const idleWorkspaceRead: WorkspaceRead = { attempt: 0, error: "" };

// Only a gateway without a healthy backend (502, 503) or a failed fetch means the service is down.
function isServiceOutage(error: unknown): boolean {
  const { status, name, message } = (error ?? {}) as Partial<Error & { status: number }>;
  if (typeof status === "number") return status === 502 || status === 503;
  return (
    name === "TypeError" &&
    /failed to fetch|load failed|networkerror|network error|fetch failed/i.test(message ?? "")
  );
}

export function workspaceConnection(reads: readonly WorkspaceRead[], check: number) {
  return {
    connectionError: reads.find((read) => read.error)?.error ?? "",
    checkingConnection: reads.some((read) => read.attempt < check),
    serviceUnavailable: reads.some((read) => Boolean(read.error && read.outage)),
  };
}

export function watchWorkspaceRead(
  signal: AbortSignal,
  read: () => Promise<number>,
  settled: (result: { error: string; outage: boolean }) => void,
) {
  let timer: ReturnType<typeof setTimeout>;
  let due = Infinity;
  let running = false;
  let retry = activeWorkspaceInterval;

  const canRead = () =>
    !signal.aborted && !serviceReadsPaused() && !document.hidden && navigator.onLine !== false;

  function schedule(delay: number) {
    due = Math.min(due, Date.now() + delay);
    clearTimeout(timer);
    if (!running && canRead() && Number.isFinite(due)) {
      timer = setTimeout(run, Math.max(0, due - Date.now()));
    }
  }

  async function run() {
    if (!canRead()) return;
    due = Infinity;
    running = true;
    let delay: number;
    try {
      delay = await read();
      if (!signal.aborted) settled({ error: "", outage: false });
      retry = activeWorkspaceInterval;
    } catch (error) {
      if (!signal.aborted) {
        settled({ error: (error as Error).message, outage: isServiceOutage(error) });
      }
      delay = retry;
      retry = Math.min(30_000, retry * 2);
    } finally {
      running = false;
    }
    schedule(delay);
  }

  const unsubscribe = subscribeServiceResume(() => schedule(retry));
  const resume = () => schedule(0);
  const onVisibilityChange = () => schedule(Infinity);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("online", resume);
  signal.addEventListener(
    "abort",
    () => {
      unsubscribe?.();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", resume);
    },
    { once: true },
  );
  if (canRead()) void run();
  else schedule(0);
  return schedule;
}

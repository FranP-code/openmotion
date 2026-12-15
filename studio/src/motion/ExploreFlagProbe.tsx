import { useEffect, useState } from "react";
import { useSessionClient, useStandaloneSession } from "./sessionSdk";
import { diagnosticFetch } from "./runtime/diagnosticFetch";

const nodeId = "motion.platform.flag-probe";
const intervalMs = 5_000;

function isAllowed(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const { value: enabled, reason, generation, digest } = value as Record<string, unknown>;
  return (
    enabled === true &&
    reason === "STATIC" &&
    typeof generation === "number" &&
    Number.isSafeInteger(generation) &&
    generation > 0 &&
    typeof digest === "string" &&
    digest.length === 64 &&
    /^[a-f0-9]+$/.test(digest)
  );
}

function TestFlagProbe() {
  const session = useSessionClient();
  const [allowedSession, setAllowedSession] = useState<typeof session>();
  useEffect(() => {
    if (!session) return;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    let unsupported = false;

    function cancel() {
      clearTimeout(timer);
      request?.abort();
      request = undefined;
    }

    async function poll() {
      if (disposed || unsupported || document.visibilityState !== "visible") return;
      const controller = new AbortController();
      request = controller;
      function finish(allowed: boolean, missing = false) {
        if (request !== controller || disposed) return;
        clearTimeout(timer);
        request = undefined;
        setAllowedSession(allowed ? session : undefined);
        unsupported = missing;
        if (!unsupported) timer = setTimeout(poll, intervalMs);
      }
      timer = setTimeout(() => {
        controller.abort();
        finish(false);
      }, intervalMs);
      try {
        const response = await diagnosticFetch(`/__od/features/v1/${nodeId}`, {
          method: "GET",
          credentials: "same-origin",
          mode: "same-origin",
          cache: "no-store",
          headers: { Accept: "application/json" },
          redirect: "error",
          signal: controller.signal,
        });
        finish(response.ok && isAllowed(await response.json()), response.status === 404);
      } catch {
        finish(false);
      }
    }

    // Drop decisions on session changes without reading the event payload.
    function restart() {
      cancel();
      setAllowedSession(undefined);
      void poll();
    }
    const unsubscribe = session.on("accountChanged", restart);
    document.addEventListener("visibilitychange", restart);
    restart();
    return () => {
      disposed = true;
      cancel();
      unsubscribe();
      document.removeEventListener("visibilitychange", restart);
    };
  }, [session]);

  return session && allowedSession === session ? (
    <span className="om-badge" data-testid="motion-platform-flag-probe" lang="en">
      {nodeId}
    </span>
  ) : null;
}

export function ExploreFlagProbe({ active }: { active: boolean }) {
  // Only fixed Test mounts this platform route; a 404 ends polling.
  const standalone = useStandaloneSession();
  return active && !standalone ? <TestFlagProbe /> : null;
}

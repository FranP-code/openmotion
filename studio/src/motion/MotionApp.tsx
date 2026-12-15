import { retryServiceRead, serviceReadsPaused } from "./runtime/diagnosticRequests";
import { useSessionClient } from "./sessionSdk";
import {
  isolatedPreviewOrigin,
  preparePreviewLease,
  type PreparedPreviewLease,
} from "../player/lib/previewLease";
import { afterHostRuntime, pendingHostRuntime } from "./hostRuntime";
import { useStudioHost } from "./StudioHost";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useInRouterContext, useLocation } from "react-router";
import { WorkspaceFrame } from "./navigation/WorkspaceFrame";
import { requestedProject, validWorkspaceProject, type WorkspaceRoute } from "./workspaceRouting";
import { parseProjectIdFromHash } from "../utils/projectRouting";
import { resolveWorkspaceRoute } from "./resolveWorkspaceRoute";
import { preloadMotionProjectEditor } from "./MotionProjectEditor";
import { useStudioLoadReport } from "./pageViews";
import { useWorkspaceHistory } from "./runtime/workspaceHistory";
import {
  editorProjectIdFromPath,
  isNotFoundSpaPath,
  isStandaloneSpaPath,
} from "../../../shared/spa-routes";
import { prehydrateMotionRoute } from "./storage";
import { StudioRouterProvider } from "./router/createAppRouter";
import { readWorkspacePage } from "./navigation/workspacePageRouting";
import type { MotionAuthFailure } from "./sessionIntents";

import { editorTargetMatches } from "./shell/viewProbe";
import { MotionEditorEntry, type MotionRouteError } from "./MotionEditorEntry";

const noPendingSaves = async () => {};

function classifyRouteError(err: unknown): MotionRouteError {
  const apiErr = err as Error & {
    status?: number;
    code?: string;
    gatewayPause?: boolean;
    authRecovery?: MotionAuthFailure;
  };
  const message = apiErr?.message || "Workspace connection failed";
  if (apiErr?.authRecovery?.kind === "auth_required") {
    return { kind: "auth_required", sessionExpired: Boolean(apiErr.authRecovery.sessionExpired) };
  }
  if (
    apiErr?.authRecovery?.kind === "auth_unavailable" ||
    (apiErr?.status === 503 && apiErr.gatewayPause)
  ) {
    return { kind: "auth_unavailable" };
  }
  if (apiErr?.status === 404 && /not found in this workspace/i.test(message)) {
    return { kind: "workspace_not_found" };
  }
  if (
    apiErr?.status === 403 &&
    (apiErr.code === "WORKSPACE_FORBIDDEN" ||
      apiErr.code === "INSUFFICIENT_SCOPE" ||
      apiErr.code === "PROJECT_GRANT_REQUIRED")
  ) {
    return { kind: "forbidden", message };
  }
  return { kind: "generic", message };
}

/** Resolve the native service before mounting any editor that could read or save files. */
export function MotionApp({ mounted = false }: { mounted?: boolean }) {
  const inRouter = useInRouterContext();
  if (!inRouter) {
    return (
      <StudioRouterProvider>
        <MotionAppContent mounted={mounted} />
      </StudioRouterProvider>
    );
  }
  return <MotionAppContent mounted={mounted} />;
}

function MotionAppContent({ mounted }: { mounted: boolean }) {
  const session = useSessionClient();
  const { workspaceHref, workspacePagePathname, workspacePathname, writeWorkspaceHistory } =
    useWorkspaceHistory();
  const host = useStudioHost();
  const routerLocation = useLocation();
  const pathname = workspacePagePathname(routerLocation);
  const [route, setRoute] = useState<{
    projectId: string | null;
    sessionId: string | null;
    opened?: WorkspaceRoute;
  }>(() => ({
    projectId:
      editorProjectIdFromPath(pathname) ??
      requestedProject(routerLocation.search, routerLocation.hash),
    sessionId: new URLSearchParams(routerLocation.search).get("session"),
  }));
  const { projectId, sessionId } = route;
  const notFoundPage = isNotFoundSpaPath(pathname, routerLocation.search, routerLocation.hash);
  const settingsPage =
    notFoundPage || isStandaloneSpaPath(pathname, routerLocation.search, routerLocation.hash);
  const [libraryOnly, setLibraryOnly] = useState(
    () =>
      readWorkspacePage(routerLocation.search, routerLocation.hash, pathname).templates &&
      projectId === null &&
      !sessionId,
  );
  const [ready, setReady] = useState<
    (WorkspaceRoute & { previewLease?: PreparedPreviewLease }) | null
  >(null);
  const previewScope = useMemo(() => {
    if (ready?.previewLease) return ready.previewLease;
    const id = ready?.artifact?.projectId;
    const origin = isolatedPreviewOrigin();
    return id && origin ? preparePreviewLease(id, origin) : undefined;
  }, [ready]);
  const [routeError, setRouteError] = useState<MotionRouteError | null>(null);
  const [sessionPaused, setSessionPaused] = useState(false);
  const [attempt, retry] = useState(0);
  const onNavigate = useCallback(
    (targetHref?: string, opened?: WorkspaceRoute) => {
      const target = new URL(
        targetHref ? workspaceHref(targetHref) : location.href,
        location.origin,
      );
      const path = workspacePathname(target.pathname);
      const nextPage = readWorkspacePage(target.search, target.hash, path);
      setReady(null);
      setRouteError(null);
      setLibraryOnly(nextPage.templates);
      setRoute({
        projectId: editorProjectIdFromPath(path) ?? requestedProject(target.search, target.hash),
        sessionId: target.searchParams.get("session"),
        opened,
      });
    },
    [workspaceHref, workspacePathname],
  );
  useStudioLoadReport({
    ready: Boolean(ready),
    libraryOnly,
    hasProject: Boolean(ready?.artifact),
    routeError,
  });
  useEffect(() => {
    const onAccountChanged = () => {
      setRoute((previous) => (previous.opened ? { ...previous, opened: undefined } : previous));
      setReady(null);
      setRouteError(null);
      const paused = serviceReadsPaused();
      setSessionPaused(paused);
      if (!paused) retry((value) => value + 1);
    };
    return session?.on("accountChanged", onAccountChanged);
  }, [session]);
  useEffect(() => {
    if (ready || settingsPage || sessionPaused) return;
    const controller = new AbortController();
    let previewLease: PreparedPreviewLease | undefined;
    setRouteError(null);
    async function resolve() {
      const resolved =
        route.opened ??
        (await resolveWorkspaceRoute(projectId, sessionId, libraryOnly, controller.signal));
      if (!resolved || controller.signal.aborted) return;
      const resolvedProjectId = resolved.artifact?.projectId ?? projectId;
      const resolvedSessionId = resolved.sessionId ?? sessionId;
      const runtime = resolvedProjectId || resolvedSessionId ? pendingHostRuntime() : undefined;
      if (runtime) await runtime;
      await prehydrateMotionRoute(resolvedProjectId, resolvedSessionId);
      if (controller.signal.aborted) return;
      if (resolved.artifact && !route.opened) {
        const url = new URL(location.href);
        const encodedProject = encodeURIComponent(resolved.artifact.projectId);
        url.pathname = workspaceHref(`/editor/${encodedProject}`);
        url.searchParams.delete("page");
        url.searchParams.delete("project");
        url.searchParams.set("session", resolved.sessionId);
        if (!url.hash.startsWith(`#project/${encodedProject}`))
          url.hash = `project/${encodedProject}`;
        writeWorkspaceHistory(url, true);
      }
      setReady({ ...resolved, previewLease });
    }
    void resolve().catch((err) => {
      if (controller.signal.aborted) return;
      controller.abort();
      setRouteError(classifyRouteError(err));
    });
    if (
      !route.opened &&
      projectId &&
      validWorkspaceProject(projectId) &&
      (sessionId === null || validWorkspaceProject(sessionId)) &&
      new URLSearchParams(location.search).get("templates") !== "1"
    ) {
      // Start the small route and grant requests before the editor chunks fill the connection.
      afterHostRuntime(() => {
        const origin = isolatedPreviewOrigin();
        if (origin && !controller.signal.aborted)
          previewLease = preparePreviewLease(projectId, origin, controller.signal);
      });
      preloadMotionProjectEditor();
      void host?.preloadEditorHost?.().catch(() => {}); // The mounted host retries the import.
    }
    return () => controller.abort();
  }, [
    workspaceHref,
    writeWorkspaceHistory,
    route,
    attempt,
    libraryOnly,
    settingsPage,
    host,
    sessionPaused,
  ]);
  const closeLibrary = () => {
    setLibraryOnly(false);
  };
  const onInvalidProject = useCallback(
    (staleId: string) => {
      setRoute((previous) =>
        previous.projectId === staleId
          ? { ...previous, projectId: null, opened: undefined }
          : previous,
      );
      setReady((previous) => (previous?.artifact?.projectId === staleId ? null : previous));
      if (typeof window === "undefined") return;
      const url = new URL(location.href);
      if (
        !isStandaloneSpaPath(workspacePathname(url.pathname), url.search, url.hash) &&
        !isNotFoundSpaPath(workspacePathname(url.pathname), url.search, url.hash)
      ) {
        return;
      }
      let changed = false;
      if (url.searchParams.get("project") === staleId) {
        url.searchParams.delete("project");
        changed = true;
      }
      if (parseProjectIdFromHash(url.hash) === staleId) {
        url.hash = "";
        changed = true;
      }
      if (changed) {
        writeWorkspaceHistory(url, true);
      }
    },
    [workspacePathname, writeWorkspaceHistory],
  );
  const shellLoading = !ready && !routeError && !libraryOnly && !settingsPage;
  const committedProject = requestedProject(routerLocation.search, routerLocation.hash, pathname);
  const committedSession = new URLSearchParams(routerLocation.search).get("session");
  const editorCurrent = editorTargetMatches(
    { projectId: committedProject, sessionId: committedSession },
    route,
    ready,
  );
  return (
    <WorkspaceFrame
      mounted={mounted}
      waitForSaves={noPendingSaves}
      openedProject={ready?.artifact}
      projectId={ready?.artifact?.projectId ?? (routeError ? undefined : (projectId ?? undefined))}
      sessionId={libraryOnly ? undefined : (ready?.sessionId ?? sessionId ?? undefined)}
      onNavigate={onNavigate}
      onInvalidProject={onInvalidProject}
      blocked={shellLoading}
      onLibraryClose={libraryOnly ? closeLibrary : undefined}
    >
      <MotionEditorEntry
        requestedProjectId={projectId}
        current={editorCurrent}
        onOpenActiveProject={() => onNavigate("/editor")}
        ready={ready}
        previewScope={previewScope}
        routeError={routeError}
        shellLoading={shellLoading}
        libraryOnly={libraryOnly}
        settingsPage={settingsPage}
        retry={() =>
          retryServiceRead(() => {
            setSessionPaused(false);
            retry((value) => value + 1);
          })
        }
      />
    </WorkspaceFrame>
  );
}

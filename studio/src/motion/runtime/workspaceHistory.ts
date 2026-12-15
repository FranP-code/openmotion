import { isMountedServicePath, serviceBase, serviceUrl } from "../../../../shared/motion-service-url";
import { createContext, useContext } from "react";
import { editorProjectIdFromPath } from '../../../../shared/spa-routes';

const entryKey = 'openmotionHistoryIndex';
const sessionKey = 'openmotionHistorySession';
const sourceKey = 'openmotionHistorySource';
const settingsSourceKey = 'openmotionSettingsSource';

export type WorkspaceSource = { href: string; index: number };
export type WorkspaceLocationState = {
  [sourceKey]?: WorkspaceSource | null;
  [settingsSourceKey]?: WorkspaceSource | null;
  [key: string]: unknown;
};

type RouterHistoryBridge = {
  chrome?: import("@opendesignai/shell-sdk").ShellSdk["chrome"];
  basename?: string;
  product?: boolean;
  nativeHistoryFallback?: boolean;
  locationEvents?: EventTarget;
  navigate: (to: string | number, options?: { replace?: boolean; state?: WorkspaceLocationState }) => Promise<void> | void;
  isLegacyRootEntry?: () => boolean;
  getLocationState: () => unknown;
  getIndex: () => number | null;
};

export function createWorkspaceHistory() {
  const workspaceLocation = new EventTarget();

  function subscribeWorkspaceLocation(listener: () => void): () => void {
    const events = activeBridge?.locationEvents ?? workspaceLocation;
    events.addEventListener('change', listener);
    return () => events.removeEventListener('change', listener);
  }
  let activeBridge: RouterHistoryBridge | null = null;
  let nativeHistoryEnabled = true;
  let fallbackSessionCounter = 0;

  function workspacePathname(pathname = location.pathname, basename = activeBridge?.basename): string {
    if (!basename || basename === '/') return pathname;
    if (pathname === basename) return '/';
    return pathname.startsWith(basename + '/') ? pathname.slice(basename.length) : pathname;
  }

  function workspaceEditorProjectId(pathname?: string): string | null {
    return editorProjectIdFromPath(workspacePathname(pathname));
  }

  function workspacePagePathname({ pathname } = { pathname: workspacePathname() }): string {
    if (pathname !== '/' || !activeBridge?.basename || activeBridge.basename === '/') return pathname;
    return activeBridge.isLegacyRootEntry?.() ? '/' : '/motion';
  }

  function isGatewayPath(pathname: string): boolean {
    return isMountedServicePath(pathname) || /^\/(?:auth|mcp|motion-api)(?:\/|$)/.test(pathname);
  }

  // Keep mounted aliases intact so the shell's motionExit can map them and attach returnTo.
  function isShellExit(pathname: string): boolean {
    return Boolean(activeBridge?.product && serviceBase() &&
      /^\/(?:explore|community|settings|studios\/game|game|design|agent|super-agent|pricing|billing)(?:\/|$)/.test(pathname));
  }

  function workspaceHref(href: string): string {
    const resolved = serviceUrl(href);
    if (resolved !== href) return resolved;
    const basename = activeBridge?.basename;
    if (!basename || basename === '/' || !href.startsWith('/') || href.startsWith('//')) return href;
    const url = new URL(href, location.origin);
    const { pathname, search, hash } = url;
    if (isGatewayPath(pathname)) return href;
    if (pathname === '/motion' || pathname === '/motion/') return basename + search + hash;
    if (pathname === basename || pathname.startsWith(basename + '/')) return href;
    return basename + href;
  }

  function workspaceLocationState(): WorkspaceLocationState {
    return (activeBridge ? activeBridge.getLocationState() : history.state?.usr ?? history.state) as WorkspaceLocationState | null ?? {};
  }

  function replaceWorkspaceLocationState(patch: WorkspaceLocationState): Promise<void> {
    const state = { ...workspaceLocationState(), ...patch };
    if (activeBridge) {
      return Promise.resolve(activeBridge.navigate(
        workspacePathname() + location.search + location.hash,
        { replace: true, state },
      ));
    }
    if (nativeHistoryEnabled) history.replaceState(state, '', location.href);
    return Promise.resolve();
  }

  function moveWorkspaceHistory(delta: number): void {
    if (activeBridge) void activeBridge.navigate(delta);
    else if (nativeHistoryEnabled) history.go(delta);
  }

  function generateSessionToken(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    fallbackSessionCounter += 1;
    return `om-${Date.now().toString(36)}-${fallbackSessionCounter.toString(36)}`;
  }

  /**
   * Connect the active React Router Data Router instance so history mutations
   * flow through the Data Router (`location.state` + `idx`) instead of raw
   * `history.pushState`.
   */
  function registerWorkspaceHistoryBridge(bridge: RouterHistoryBridge | null): () => void {
    activeBridge = bridge;
    if (bridge) nativeHistoryEnabled = bridge.nativeHistoryFallback ?? !bridge.product;
    return () => {
      if (activeBridge === bridge) activeBridge = null;
    };
  }

  function workspaceHistoryIndex(): number | null {
    const fromBridge = activeBridge?.getIndex();
    if (typeof fromBridge === 'number' && Number.isSafeInteger(fromBridge) && fromBridge >= 0) {
      return fromBridge;
    }
    const legacy = history.state?.[entryKey];
    if (Number.isSafeInteger(legacy) && legacy >= 0) return legacy;
    const rrIdx = history.state?.idx;
    if (Number.isSafeInteger(rrIdx) && rrIdx >= 0) return rrIdx;
    return null;
  }

  function workspaceHistorySession(): string | null {
    const value = history.state?.[sessionKey];
    return typeof value === 'string' && value ? value : null;
  }

  function initializeWorkspaceHistory() {
    if (activeBridge || !nativeHistoryEnabled) return;
    if (workspaceHistoryIndex() === null || workspaceHistorySession() === null) {
      const session = generateSessionToken();
      history.replaceState(
        { ...history.state, [entryKey]: 0, [sessionKey]: session, [sourceKey]: null, [settingsSourceKey]: null },
        '',
        location.href,
      );
    }
  }

  function readSourceFromRecord(record: Record<string, unknown> | null | undefined, key: string): WorkspaceSource | null {
    const source = record?.[key] as WorkspaceSource | null | undefined;
    const index = workspaceHistoryIndex();
    if (!source || index === null || !Number.isSafeInteger(source.index) || source.index < 0 || source.index >= index) return null;
    if (typeof source.href !== 'string' || !source.href.startsWith(location.origin + '/')) return null;
    return source;
  }

  function readLocationWorkspaceSource(locationState: unknown): WorkspaceSource | null {
    const fromLocation = readSourceFromRecord(locationState as Record<string, unknown> | null | undefined, sourceKey);
    if (fromLocation) return fromLocation;
    return workspaceHistorySource();
  }

  function readWorkspaceSource(key: string): WorkspaceSource | null {
    const fromBridge = readSourceFromRecord(activeBridge?.getLocationState() as Record<string, unknown> | null | undefined, key);
    if (fromBridge) return fromBridge;
    const fromUsr = readSourceFromRecord(history.state?.usr as Record<string, unknown> | null | undefined, key);
    if (fromUsr) return fromUsr;
    return readSourceFromRecord(history.state as Record<string, unknown> | null | undefined, key);
  }

  function workspaceHistorySource(): WorkspaceSource | null {
    return readWorkspaceSource(sourceKey);
  }

  function workspaceSettingsSource(): WorkspaceSource | null {
    return readWorkspaceSource(settingsSourceKey);
  }

  function restoreWorkspaceSource(source: WorkspaceSource): boolean {
    const index = workspaceHistoryIndex();
    if (index === null || index <= source.index) return false;
    if (serviceBase() && isShellExit(workspacePathname(new URL(source.href).pathname))) {
      void navigateWorkspaceHistory(source.href);
      return true;
    }
    const delta = source.index - index;
    moveWorkspaceHistory(delta);
    return true;
  }

  /**
   * Navigate through the active Data Router (or legacy History fallback) and
   * resolve once the router navigation has committed.
   */
  function navigateWorkspaceHistory(
    target: string | URL,
    replace = false,
    sources?: { page: WorkspaceSource | null; settings: WorkspaceSource | null },
  ): Promise<void> {
    if (!activeBridge && !nativeHistoryEnabled) return Promise.resolve();
    const url = new URL(typeof target === 'string' ? workspaceHref(target) : serviceUrl(target.href), location.href);
    if (url.origin !== location.origin) throw new Error('Workspace navigation must stay on this origin');
    const pathname = workspacePathname(url.pathname);
    if (
      isGatewayPath(url.pathname) || isShellExit(pathname) ||
      (activeBridge?.product && activeBridge.basename !== '/' &&
        pathname === url.pathname && url.pathname !== activeBridge.basename)
    ) {
      return Promise.resolve(
        activeBridge?.chrome?.navigate({ to: url.pathname + url.search + url.hash, replace }),
      ).then(() => {});
    }
    const relativeTarget = `${pathname}${url.search}${url.hash}`;

    if (activeBridge) {
      const bridge = activeBridge;
      const events = bridge.locationEvents ?? workspaceLocation;
      const existing = (bridge.getLocationState() as WorkspaceLocationState | null | undefined) ?? {};
      const nextState: WorkspaceLocationState = sources
        ? { ...existing, [sourceKey]: sources.page, [settingsSourceKey]: sources.settings }
        : existing;
      const shouldReplace = replace || url.href === location.href;
      const stateChanged = Boolean(
        sources && (existing[sourceKey] !== sources.page || existing[settingsSourceKey] !== sources.settings),
      );
      if (url.href !== location.href || stateChanged) {
        const landing = bridge.product && bridge.basename !== '/' &&
          pathname === '/' && workspacePathname() !== '/' && url.hash.startsWith('#project/');
        return Promise.resolve(
          bridge.navigate(relativeTarget, {
            replace: shouldReplace,
            state: landing ? { ...nextState, motionLanding: true } : nextState,
          }),
        ).then(() => {
          if (activeBridge === bridge) events.dispatchEvent(new Event('change'));
        });
      }
      events.dispatchEvent(new Event('change'));
      return Promise.resolve();
    }

    initializeWorkspaceHistory();
    const index = workspaceHistoryIndex()!;
    const session = workspaceHistorySession()!;
    const sourceState = sources ? { [sourceKey]: sources.page, [settingsSourceKey]: sources.settings } : {};
    if (url.href === location.href || replace) {
      if (url.href !== location.href || Object.entries(sourceState).some(([key, value]) => history.state?.[key] !== value)) {
        history.replaceState({ ...history.state, ...sourceState }, '', url);
      }
    } else {
      history.pushState({ [entryKey]: index + 1, [sessionKey]: session, ...sourceState }, '', url);
    }
    workspaceLocation.dispatchEvent(new Event('change'));
    return Promise.resolve();
  }

  /** Keep history identity when the editor updates its hash or the shell resolves a project. */
  function writeWorkspaceHistory(
    target: string | URL,
    replace = false,
    sources?: { page: WorkspaceSource | null; settings: WorkspaceSource | null },
  ): void {
    void navigateWorkspaceHistory(target, replace, sources);
  }
  return {
    locationEvents: workspaceLocation,
    subscribeWorkspaceLocation,
    workspacePathname,
    workspaceEditorProjectId,
    workspacePagePathname,
    workspaceHref,
    workspaceLocationState,
    replaceWorkspaceLocationState,
    moveWorkspaceHistory,
    registerWorkspaceHistoryBridge,
    workspaceHistoryIndex,
    workspaceHistorySession,
    initializeWorkspaceHistory,
    readLocationWorkspaceSource,
    workspaceHistorySource,
    workspaceSettingsSource,
    restoreWorkspaceSource,
    navigateWorkspaceHistory,
    writeWorkspaceHistory,
  };
}

export type WorkspaceHistory = ReturnType<typeof createWorkspaceHistory>;
export const defaultWorkspaceHistory = createWorkspaceHistory();
export const WorkspaceHistoryContext = createContext(defaultWorkspaceHistory);
export const useWorkspaceHistory = () => useContext(WorkspaceHistoryContext);

export const {
  subscribeWorkspaceLocation,
  workspacePathname,
  workspaceEditorProjectId,
  workspacePagePathname,
  workspaceHref,
  workspaceLocationState,
  replaceWorkspaceLocationState,
  moveWorkspaceHistory,
  registerWorkspaceHistoryBridge,
  workspaceHistoryIndex,
  workspaceHistorySession,
  initializeWorkspaceHistory,
  readLocationWorkspaceSource,
  workspaceHistorySource,
  workspaceSettingsSource,
  restoreWorkspaceSource,
  navigateWorkspaceHistory,
  writeWorkspaceHistory,
} = defaultWorkspaceHistory;

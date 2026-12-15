import { serviceUrl } from "../../../../shared/motion-service-url";
import { notifyLegacyAccountChanged } from "../../legacy-host/accountChanges";
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { setObservabilityContext } from '@openmotion/observability/browser';
import {
  HOST_CAPABILITIES,
  hostErr,
  type DesktopPickDownloadDirResult,
  type DesktopPreferenceKey,
  type DesktopPreferenceSetResult,
  type DesktopPreferencesSnapshot,
  type DesktopPreferenceValues,
  type DesktopWritablePreferenceKey,
  type HostCapabilityDescriptor,
  type HostInvokeResult,
  type HostKind,
  type HostRuntimeInfo,
  type UniversalHostBridge,
} from '../../../../shared/desktop-contract';
import type {
  DesktopChromeInsets,
  DesktopUpdateState,
} from '../../../../shared/platform-host';
import {
  getLocalConnectBridge,
  getLocalConnectBridgeRevision,
  subscribeLocalConnectBridge,
} from './localConnectBridge';

import {
  applyDesktopDocumentAttributes,
  getDesktopHostBridge,
  hasCapabilityInList,
  isChromeInsets,
  invalidateHostCapabilities as invalidateBridgeCapabilities,
  loadHostCapabilities as loadBridgeCapabilities,
  loadHostRuntimeInfo as loadBridgeRuntimeInfo,
  openExternalUrl,
} from "../../utils/desktopHost";

export {
  applyDesktopDocumentAttributes,
  compareSemver,
  exportDesktopDiagnosticBundle,
  getDesktopHostBridge,
  hasCapabilityInList,
  isDesktopApp,
  isShellVersionSupported,
  openExternalUrl,
  subscribeDesktopMenuActions,
  syncDesktopTheme,
  useDesktopChrome,
} from "../../utils/desktopHost";

export type HostAtomCapability =
  | typeof HOST_CAPABILITIES.ATOM_DETECT
  | typeof HOST_CAPABILITIES.ATOM_EXEC
  | typeof HOST_CAPABILITIES.ATOM_INSTALL_COMPONENT
  | typeof HOST_CAPABILITIES.ATOM_CREDENTIAL
  | typeof HOST_CAPABILITIES.ATOM_CONFIG;

export type HostCapabilitiesState = {
  bridge: UniversalHostBridge | null;
  hostKind: HostKind | null;
  info: HostRuntimeInfo | null;
  capabilities: HostCapabilityDescriptor[];
  loading: boolean;
  has: (name: string, minVersion?: string) => boolean;
  refresh: () => Promise<void>;
};

export type DesktopBrowserLoginOptions = {
  loginUrl?: string;
  returnTo?: string;
  navigate?: (url: string) => void | Promise<void>;
};

export type DesktopBrowserLoginResult = {
  ok: boolean;
  mode: 'desktop-account' | 'external-browser' | 'web-redirect';
  url?: string;
  error?: string;
};

export type BillingReturnHandle = {
  opened: boolean;
  cancel: () => void;
};

function isUpdateState(value: unknown): value is DesktopUpdateState {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.status === 'string' && typeof record.currentVersion === 'string';
}

/**
 * Returns the Electron desktop universal bridge when present, otherwise falls back
 * to an active in-memory Web Connect Script bridge when connected.
 */
export function getActiveHostBridge(): UniversalHostBridge | undefined {
  return getDesktopHostBridge() ?? getLocalConnectBridge();
}

export function invalidateHostCapabilities(bridge?: UniversalHostBridge): void {
  const target = bridge ?? getActiveHostBridge();
  if (!target) return;
  invalidateBridgeCapabilities(target);
}

export async function loadHostCapabilities(
  bridge = getActiveHostBridge(),
  options?: { force?: boolean },
): Promise<HostCapabilityDescriptor[]> {
  return bridge ? loadBridgeCapabilities(bridge, options) : [];
}

export async function loadHostRuntimeInfo(
  bridge = getActiveHostBridge(),
  options?: { force?: boolean },
): Promise<HostRuntimeInfo | null> {
  return bridge ? loadBridgeRuntimeInfo(bridge, options) : null;
}

export function hasCapabilityMethodInList(
  capabilities: readonly HostCapabilityDescriptor[],
  capabilityName: string,
  method: string,
  minVersion?: string,
): boolean {
  if (!hasCapabilityInList(capabilities, capabilityName, minVersion)) {
    return false;
  }
  const descriptor = capabilities.find(item => item.name === capabilityName);
  return Array.isArray(descriptor?.methods) && descriptor.methods.includes(method);
}

export function hasCapabilityEventInList(
  capabilities: readonly HostCapabilityDescriptor[],
  capabilityName: string,
  event: string,
  minVersion?: string,
): boolean {
  if (!hasCapabilityInList(capabilities, capabilityName, minVersion)) {
    return false;
  }
  const descriptor = capabilities.find(item => item.name === capabilityName);
  return Array.isArray(descriptor?.events) && descriptor.events.includes(event);
}

export function resolveCapabilityMethod(
  capabilities: readonly HostCapabilityDescriptor[],
  capabilityName: string,
  preferredMethods: readonly string[],
): string {
  const descriptor = capabilities.find(item => item.name === capabilityName);
  const advertised = descriptor?.methods;
  if (advertised && advertised.length > 0) {
    for (const candidate of preferredMethods) {
      if (advertised.includes(candidate)) return candidate;
    }
    return advertised[0];
  }
  return preferredMethods[0];
}

/**
 * Capability-based feature detection against the active host bridge (or an explicit bridge).
 * Never throws; returns false when no bridge is active, the capability is unavailable,
 * its major version differs from `minVersion`, or its version is lower than `minVersion`.
 */
export async function hasHostCapability(
  name: string,
  minVersion?: string,
  bridge?: UniversalHostBridge,
): Promise<boolean> {
  const target = bridge ?? getActiveHostBridge();
  if (!target) return false;
  const capabilities = await loadHostCapabilities(target);
  return hasCapabilityInList(capabilities, name, minVersion);
}

export async function hasHostCapabilityMethod(
  capabilityName: string,
  method: string,
  minVersion?: string,
  bridge?: UniversalHostBridge,
): Promise<boolean> {
  const target = bridge ?? getActiveHostBridge();
  if (!target) return false;
  const capabilities = await loadHostCapabilities(target);
  return hasCapabilityMethodInList(capabilities, capabilityName, method, minVersion);
}

export async function hasHostCapabilityEvent(
  capabilityName: string,
  event: string,
  minVersion?: string,
  bridge?: UniversalHostBridge,
): Promise<boolean> {
  const target = bridge ?? getActiveHostBridge();
  if (!target) return false;
  const capabilities = await loadHostCapabilities(target);
  return hasCapabilityEventInList(capabilities, capabilityName, event, minVersion);
}

/**
 * React hook exposing the active host bridge (desktop shell or Web Connect Script),
 * its runtime info, and reactive capability checks.
 */
export function useHostCapabilities(): HostCapabilitiesState {
  const connectRevision = useSyncExternalStore(
    subscribeLocalConnectBridge,
    getLocalConnectBridgeRevision,
    getLocalConnectBridgeRevision,
  );
  const desktopBridge = getDesktopHostBridge();
  const activeBridge = desktopBridge ?? getLocalConnectBridge() ?? null;

  const [info, setInfo] = useState<HostRuntimeInfo | null>(null);
  const [capabilities, setCapabilities] = useState<HostCapabilityDescriptor[]>([]);
  const [loading, setLoading] = useState<boolean>(Boolean(activeBridge));
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    if (!activeBridge) {
      setInfo(null);
      setCapabilities([]);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    const force = refreshTick > 0;
    void Promise.all([
      loadHostRuntimeInfo(activeBridge, { force }),
      loadHostCapabilities(activeBridge, { force }),
    ])
      .then(([nextInfo, nextCapabilities]) => {
        if (!active) return;
        setInfo(nextInfo);
        setCapabilities(nextCapabilities);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeBridge, connectRevision, refreshTick]);

  const has = useCallback(
    (name: string, minVersion?: string) => hasCapabilityInList(capabilities, name, minVersion),
    [capabilities],
  );

  const refresh = useCallback(async () => {
    if (activeBridge) {
      invalidateHostCapabilities(activeBridge);
    }
    setRefreshTick(value => value + 1);
  }, [activeBridge]);

  const hostKind: HostKind | null =
    info?.hostKind ??
    (activeBridge ? (activeBridge === desktopBridge ? 'desktop' : 'connect-script') : null);

  return {
    bridge: activeBridge,
    hostKind,
    info,
    capabilities,
    loading,
    has,
    refresh,
  };
}

export function syncDesktopLocale(locale: string | null): void {
  const bridge = getDesktopHostBridge();
  if (!bridge) return;
  void hasHostCapability(HOST_CAPABILITIES.PREFERENCES, '1.0.0', bridge)
    .then(supported => {
      if (!supported) return;
      return bridge.invoke(HOST_CAPABILITIES.PREFERENCES, 'set', { key: 'locale', value: locale });
    })
    .catch(() => {});
}

let desktopReadyGeneration = 0;
let notifiedReadyGeneration = 0;
let notifiedReadyBridge: UniversalHostBridge | null = null;

/**
 * Signal once per desktop host binding that the initial React tree has painted.
 * Safe to invoke from both animation-frame and timeout fallback callbacks.
 */
export function notifyDesktopRendererReady(): void {
  const bridge = getDesktopHostBridge();
  if (!bridge) return;
  if (desktopReadyGeneration === 0) desktopReadyGeneration = 1;
  if (notifiedReadyGeneration === desktopReadyGeneration && notifiedReadyBridge === bridge) return;
  notifiedReadyGeneration = desktopReadyGeneration;
  notifiedReadyBridge = bridge;
  void hasHostCapability(HOST_CAPABILITIES.WINDOW, '1.0.0', bridge)
    .then(supported => {
      if (!supported) return;
      return bridge.invoke(HOST_CAPABILITIES.WINDOW, 'rendererReady');
    })
    .catch(() => {});
}

function syncHostObservabilityContext(info: HostRuntimeInfo | null): void {
  if (!info) {
    setObservabilityContext({
      hostKind: 'web',
      shellVersion: null,
      hostPlatform: null,
      releaseChannel: null,
    });
    return;
  }
  setObservabilityContext({
    hostKind: info.hostKind,
    shellVersion: info.shellVersion,
    hostPlatform: info.platform,
    releaseChannel: info.releaseChannel,
  });
}

export function bindDesktopHost(options?: { deferReady?: boolean }): () => void {
  const bridge = getDesktopHostBridge();
  if (!bridge) {
    const syncConnectScriptContext = () => {
      const localBridge = getLocalConnectBridge();
      if (!localBridge) {
        syncHostObservabilityContext(null);
        return;
      }
      void localBridge
        .info()
        .then(info => syncHostObservabilityContext(info))
        .catch(() => {});
    };
    syncConnectScriptContext();
    return subscribeLocalConnectBridge(syncConnectScriptContext);
  }
  let active = true;
  let unsubscribe = () => {};
  desktopReadyGeneration += 1;
  const generation = desktopReadyGeneration;

  void bridge
    .info()
    .then(info => {
      if (active) {
        syncHostObservabilityContext(info);
      }
    })
    .catch(() => {});

  void hasHostCapability(HOST_CAPABILITIES.WINDOW, '1.0.0', bridge)
    .then(supported => {
      if (!active || !supported) return;

      void bridge
        .invoke<DesktopChromeInsets>(HOST_CAPABILITIES.WINDOW, 'getChromeState')
        .then(result => {
          if (active && result.ok && isChromeInsets(result.data)) {
            applyDesktopDocumentAttributes(result.data);
          }
        })
        .catch(() => {});

      unsubscribe = bridge.subscribe(HOST_CAPABILITIES.WINDOW, 'chromeState', payload => {
        if (active && isChromeInsets(payload)) {
          applyDesktopDocumentAttributes(payload);
        }
      });

      if (!options?.deferReady && generation === desktopReadyGeneration) {
        notifyDesktopRendererReady();
      }
    })
    .catch(() => {});

  return () => {
    active = false;
    unsubscribe();
  };
}

export function useDesktopUpdateState() {
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const bridge = getDesktopHostBridge();
    if (!bridge) return;
    let active = true;
    let unsubscribe = () => {};

    void hasHostCapability(HOST_CAPABILITIES.UPDATER, '1.0.0', bridge)
      .then(supported => {
        if (!active || !supported) return;
        void bridge
          .invoke<DesktopUpdateState>(HOST_CAPABILITIES.UPDATER, 'getState')
          .then(result => {
            if (active && result.ok && isUpdateState(result.data)) {
              setState(result.data);
            }
          })
          .catch(() => {});

        unsubscribe = bridge.subscribe(HOST_CAPABILITIES.UPDATER, 'state', payload => {
          if (active && isUpdateState(payload)) {
            setState(payload);
          }
        });
      })
      .catch(() => {});

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const checkForUpdates = useCallback(async (): Promise<DesktopUpdateState | null> => {
    const bridge = getDesktopHostBridge();
    if (!bridge || !(await hasHostCapability(HOST_CAPABILITIES.UPDATER, '1.0.0', bridge))) {
      return null;
    }
    setBusy(true);
    try {
      const result = await bridge.invoke<DesktopUpdateState>(
        HOST_CAPABILITIES.UPDATER,
        'checkForUpdates',
      );
      if (result.ok && isUpdateState(result.data)) {
        setState(result.data);
        return result.data;
      }
      return null;
    } catch {
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const downloadUpdate = useCallback(async (): Promise<DesktopUpdateState | null> => {
    const bridge = getDesktopHostBridge();
    if (!bridge || !(await hasHostCapability(HOST_CAPABILITIES.UPDATER, '1.0.0', bridge))) {
      return null;
    }
    setBusy(true);
    try {
      const result = await bridge.invoke<DesktopUpdateState>(
        HOST_CAPABILITIES.UPDATER,
        'downloadUpdate',
      );
      if (result.ok && isUpdateState(result.data)) {
        setState(result.data);
        return result.data;
      }
      return null;
    } catch {
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const installUpdateNow = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    const bridge = getDesktopHostBridge();
    if (!bridge || !(await hasHostCapability(HOST_CAPABILITIES.UPDATER, '1.0.0', bridge))) {
      return { ok: false, error: 'Desktop updater unavailable' };
    }
    setBusy(true);
    try {
      const result = await bridge.invoke<{ ok?: boolean; error?: string }>(
        HOST_CAPABILITIES.UPDATER,
        'installNow',
      );
      if (result.ok) {
        return { ok: result.data?.ok ?? true, error: result.data?.error };
      }
      return { ok: false, error: result.error.message };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Install update failed' };
    } finally {
      setBusy(false);
    }
  }, []);

  return {
    state,
    busy,
    checkForUpdates,
    downloadUpdate,
    installUpdateNow,
  };
}

function resolveAbsoluteUrl(rawUrl: string): string {
  if (typeof window === 'undefined') return rawUrl;
  try {
    return new URL(rawUrl, window.location.origin).href;
  } catch {
    return rawUrl;
  }
}

/**
 * Start desktop system-browser login via the `account` capability when running inside
 * the Electron thin shell, with external browser and optional web navigation fallbacks.
 */
export async function startDesktopBrowserLogin(
  options?: DesktopBrowserLoginOptions,
): Promise<DesktopBrowserLoginResult> {
  const fallbackReturnTo =
    options?.returnTo ??
    (typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}${window.location.hash}` || '/'
      : '/');
  const targetUrl =
    serviceUrl(options?.loginUrl ?? `/auth/login?returnTo=${encodeURIComponent(fallbackReturnTo)}`);

  const bridge = getDesktopHostBridge();
  if (bridge && (await hasHostCapability(HOST_CAPABILITIES.ACCOUNT, '1.0.0', bridge))) {
    try {
      let switchAccount = false;
      try {
        switchAccount = new URL(targetUrl, 'https://example.invalid').searchParams.get('switch') === '1';
      } catch {
        // Ignore unparseable loginUrl.
      }
      const result = await bridge.invoke<{ url?: string; startUrl?: string }>(
        HOST_CAPABILITIES.ACCOUNT,
        'startBrowserLogin',
        {
          ...(options?.loginUrl ? { loginUrl: options.loginUrl } : {}),
          returnTo: fallbackReturnTo,
          ...(switchAccount ? { switchAccount: true } : {}),
        },
      );
      if (result.ok) {
        return {
          ok: true,
          mode: 'desktop-account',
          url: result.data?.url ?? result.data?.startUrl ?? targetUrl,
        };
      }
      if (result.error.code !== 'UNSUPPORTED') {
        return {
          ok: false,
          mode: 'desktop-account',
          error: result.error.message,
        };
      }
    } catch {
      // Fall through to browser fallback.
    }
  }

  if (bridge && (await hasHostCapability(HOST_CAPABILITIES.WINDOW, '1.0.0', bridge))) {
    const absoluteUrl = resolveAbsoluteUrl(targetUrl);
    try {
      const opened = await bridge.invoke(HOST_CAPABILITIES.WINDOW, 'openExternal', {
        url: absoluteUrl,
      });
      if (opened.ok) {
        return { ok: true, mode: 'external-browser', url: absoluteUrl };
      }
    } catch {
      // Fall through to web redirect.
    }
  }

  if (options?.navigate) {
    try {
      await options.navigate(targetUrl);
      return { ok: true, mode: 'web-redirect', url: targetUrl };
    } catch (error) {
      return {
        ok: false,
        mode: 'web-redirect',
        error: error instanceof Error ? error.message : 'Could not start sign-in',
      };
    }
  }

  return { ok: false, mode: 'web-redirect', error: 'Browser navigation unavailable' };
}

/**
 * Open a billing / subscription management URL in the system browser (or a new web tab)
 * and trigger a one-shot entitlement refresh when the user returns focus to Studio.
 */
export async function openBillingAndRefreshOnFocus(
  url: string,
  onRefresh?: () => void | Promise<void>,
  options?: {
    ttlMs?: number;
    dispatchAccountChanged?: boolean;
  },
): Promise<BillingReturnHandle> {
  await openExternalUrl(url);

  if (typeof window === 'undefined') {
    return { opened: true, cancel: () => {} };
  }

  let finished = false;
  let unsubHostFocus = () => {};
  const ttlMs = options?.ttlMs ?? 15 * 60 * 1000;

  const cancel = () => {
    if (finished) return;
    finished = true;
    clearTimeout(ttlTimer);
    window.removeEventListener('focus', trigger);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    unsubHostFocus();
  };

  const trigger = () => {
    if (finished) return;
    cancel();
    if (options?.dispatchAccountChanged !== false) {
      notifyLegacyAccountChanged();
    }
    if (onRefresh) {
      void Promise.resolve()
        .then(() => onRefresh())
        .catch(() => {});
    }
  };

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      trigger();
    }
  };

  const ttlTimer = setTimeout(cancel, ttlMs);
  window.addEventListener('focus', trigger);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const desktopBridge = getDesktopHostBridge();
  if (desktopBridge && (await hasHostCapability(HOST_CAPABILITIES.WINDOW, '1.0.0', desktopBridge))) {
    if (!finished) {
      try {
        unsubHostFocus = desktopBridge.subscribe(HOST_CAPABILITIES.WINDOW, 'focus', () => {
          trigger();
        });
      } catch {
        // Browser focus / visibility listeners still remain active.
      }
    }
  }

  return { opened: true, cancel };
}

/**
 * Invoke one of the 5 frozen K7 atomic local capabilities (`atom.*`) through whichever
 * host bridge is currently active (Electron desktop shell or Web Connect Script).
 * Never throws; returns a typed `HostInvokeResult`.
 */
export async function invokeHostAtom<T = unknown>(
  capability: HostAtomCapability,
  method: string,
  params?: Record<string, unknown>,
  options?: {
    minVersion?: string;
    bridge?: UniversalHostBridge;
  },
): Promise<HostInvokeResult<T>> {
  const bridge = options?.bridge ?? getActiveHostBridge();
  if (!bridge) {
    return hostErr('UNSUPPORTED', 'No local host bridge is connected.');
  }
  const minVersion = options?.minVersion ?? '1.0.0';
  const supported = await hasHostCapability(capability, minVersion, bridge);
  if (!supported) {
    return hostErr(
      'UNSUPPORTED',
      `Host capability "${capability}" (>= ${minVersion}) is unavailable.`,
    );
  }
  try {
    return await bridge.invoke<T>(capability, method, params);
  } catch (error) {
    return hostErr(
      'INTERNAL_ERROR',
      error instanceof Error ? error.message : 'Local host invocation failed.',
    );
  }
}

function isDesktopPreferencesSnapshot(value: unknown): value is DesktopPreferencesSnapshot {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.values === 'object' &&
    record.values !== null &&
    Array.isArray(record.descriptors) &&
    Array.isArray(record.pendingRestartKeys) &&
    (record.platform === 'darwin' || record.platform === 'win32' || record.platform === 'linux')
  );
}

export type DesktopPreferencesHookState = {
  supported: boolean;
  loading: boolean;
  snapshot: DesktopPreferencesSnapshot | null;
  busyKey: string | null;
  setPreference: <K extends DesktopWritablePreferenceKey>(
    key: K,
    value: DesktopPreferenceValues[K],
  ) => Promise<HostInvokeResult<DesktopPreferenceSetResult>>;
  resetPreference: (
    key?: DesktopPreferenceKey,
  ) => Promise<HostInvokeResult<DesktopPreferencesSnapshot>>;
  pickDownloadDir: () => Promise<HostInvokeResult<DesktopPickDownloadDirResult>>;
  relaunchApp: () => Promise<HostInvokeResult<{ relaunching: boolean }>>;
  refresh: () => Promise<void>;
};

/**
 * Capability-gated React hook for Electron desktop-only preferences.
 * Strictly binds to the Electron desktop shell (`getDesktopHostBridge`) and
 * stays inactive (`supported: false`) on regular Web, Web Connect Script, and
 * older desktop shells that do not advertise `preferences >= 1.0.0`.
 */
export function useDesktopPreferences(): DesktopPreferencesHookState {
  const [supported, setSupported] = useState(false);
  const [loading, setLoading] = useState(() => Boolean(getDesktopHostBridge()));
  const [snapshot, setSnapshot] = useState<DesktopPreferencesSnapshot | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    const bridge = getDesktopHostBridge();
    if (!bridge) {
      setSupported(false);
      setSnapshot(null);
      setLoading(false);
      return;
    }
    const available = await hasHostCapability(HOST_CAPABILITIES.PREFERENCES, '1.0.0', bridge);
    if (!available) {
      setSupported(false);
      setSnapshot(null);
      setLoading(false);
      return;
    }
    setSupported(true);
    try {
      const result = await bridge.invoke<DesktopPreferencesSnapshot>(
        HOST_CAPABILITIES.PREFERENCES,
        'getAll',
      );
      if (result.ok && isDesktopPreferencesSnapshot(result.data)) {
        setSnapshot(result.data);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const bridge = getDesktopHostBridge();
    if (!bridge) {
      setSupported(false);
      setSnapshot(null);
      setLoading(false);
      return;
    }
    let active = true;
    let unsubscribe = () => {};

    void hasHostCapability(HOST_CAPABILITIES.PREFERENCES, '1.0.0', bridge)
      .then(async available => {
        if (!active) return;
        if (!available) {
          setSupported(false);
          setSnapshot(null);
          setLoading(false);
          return;
        }
        setSupported(true);
        unsubscribe = bridge.subscribe(HOST_CAPABILITIES.PREFERENCES, 'changed', payload => {
          if (active && isDesktopPreferencesSnapshot(payload)) {
            setSnapshot(payload);
          }
        });
        const result = await bridge.invoke<DesktopPreferencesSnapshot>(
          HOST_CAPABILITIES.PREFERENCES,
          'getAll',
        );
        if (active && result.ok && isDesktopPreferencesSnapshot(result.data)) {
          setSnapshot(result.data);
        }
      })
      .catch(() => {
        if (active) setSupported(false);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const setPreference = useCallback(
    async <K extends DesktopWritablePreferenceKey>(
      key: K,
      value: DesktopPreferenceValues[K],
    ): Promise<HostInvokeResult<DesktopPreferenceSetResult>> => {
      const bridge = getDesktopHostBridge();
      if (!bridge) {
        return hostErr('UNSUPPORTED', 'Desktop preferences are only available in the desktop app.');
      }
      setBusyKey(key);
      try {
        const result = await bridge.invoke<DesktopPreferenceSetResult>(
          HOST_CAPABILITIES.PREFERENCES,
          'set',
          { key, value },
        );
        if (result.ok && isDesktopPreferencesSnapshot(result.data?.snapshot)) {
          setSnapshot(result.data.snapshot);
        }
        return result;
      } catch (error) {
        return hostErr(
          'INTERNAL_ERROR',
          error instanceof Error ? error.message : 'Could not update desktop preference.',
        );
      } finally {
        setBusyKey(current => (current === key ? null : current));
      }
    },
    [],
  );

  const resetPreference = useCallback(
    async (key?: DesktopPreferenceKey): Promise<HostInvokeResult<DesktopPreferencesSnapshot>> => {
      const bridge = getDesktopHostBridge();
      if (!bridge) {
        return hostErr('UNSUPPORTED', 'Desktop preferences are only available in the desktop app.');
      }
      const marker = key ?? '__all__';
      setBusyKey(marker);
      try {
        const result = await bridge.invoke<DesktopPreferencesSnapshot>(
          HOST_CAPABILITIES.PREFERENCES,
          'reset',
          key ? { key } : {},
        );
        if (result.ok && isDesktopPreferencesSnapshot(result.data)) {
          setSnapshot(result.data);
        }
        return result;
      } catch (error) {
        return hostErr(
          'INTERNAL_ERROR',
          error instanceof Error ? error.message : 'Could not reset desktop preference.',
        );
      } finally {
        setBusyKey(current => (current === marker ? null : current));
      }
    },
    [],
  );

  const pickDownloadDir = useCallback(async (): Promise<
    HostInvokeResult<DesktopPickDownloadDirResult>
  > => {
    const bridge = getDesktopHostBridge();
    if (!bridge) {
      return hostErr('UNSUPPORTED', 'Desktop preferences are only available in the desktop app.');
    }
    setBusyKey('lastDownloadDir');
    try {
      const result = await bridge.invoke<DesktopPickDownloadDirResult>(
        HOST_CAPABILITIES.PREFERENCES,
        'pickDownloadDir',
      );
      if (result.ok && isDesktopPreferencesSnapshot(result.data?.snapshot)) {
        setSnapshot(result.data.snapshot);
      }
      return result;
    } catch (error) {
      return hostErr(
        'INTERNAL_ERROR',
        error instanceof Error ? error.message : 'Could not choose download folder.',
      );
    } finally {
      setBusyKey(current => (current === 'lastDownloadDir' ? null : current));
    }
  }, []);

  const relaunchApp = useCallback(async (): Promise<HostInvokeResult<{ relaunching: boolean }>> => {
    const bridge = getDesktopHostBridge();
    if (!bridge) {
      return hostErr('UNSUPPORTED', 'App relaunch is only available in the desktop app.');
    }
    setBusyKey('__relaunch__');
    try {
      return await bridge.invoke<{ relaunching: boolean }>(
        HOST_CAPABILITIES.PREFERENCES,
        'relaunch',
      );
    } catch (error) {
      return hostErr(
        'INTERNAL_ERROR',
        error instanceof Error ? error.message : 'Could not restart the desktop app.',
      );
    } finally {
      setBusyKey(current => (current === '__relaunch__' ? null : current));
    }
  }, []);

  return {
    supported,
    loading,
    snapshot,
    busyKey,
    setPreference,
    resetPreference,
    pickDownloadDir,
    relaunchApp,
    refresh: loadSnapshot,
  };
}

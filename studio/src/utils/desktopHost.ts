import { useEffect, useState } from "react";
import {
  HOST_CAPABILITIES,
  type HostCapabilityDescriptor,
  type HostRuntimeInfo,
  type UniversalHostBridge,
} from "../../../shared/desktop-contract";
import type {
  DesktopChromeInsets,
  DesktopDiagnosticExportResult,
  DesktopMenuAction,
} from "../../../shared/platform-host";

declare global {
  interface Window {
    __OPENMOTION_HOST__?: UniversalHostBridge;
  }
}

type SemverParts = {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
};

function parseSemver(raw: string): SemverParts | null {
  const trimmed = raw.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(trimmed);
  if (!match) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease: match[4] ?? null,
  };
}

/**
 * Compare two semantic version strings. Returns negative if a < b, 0 if equal,
 * positive if a > b. Unparseable versions compare lower than valid semver strings.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === null) return 1;
  if (pb.prerelease === null) return -1;
  return pa.prerelease.localeCompare(pb.prerelease);
}

/**
 * Checks whether the active shell version satisfies a required minimum semver.
 * Returns `true` when `minVersion` is omitted/blank; fails closed (`false`)
 * when `minVersion` is set and either version is missing or unparseable.
 */
export function isShellVersionSupported(
  currentVersion: string | undefined,
  minVersion: string | undefined,
): boolean {
  if (!minVersion || !minVersion.trim()) return true;
  if (!currentVersion || !currentVersion.trim()) return false;
  if (!parseSemver(currentVersion) || !parseSemver(minVersion)) return false;
  return compareSemver(currentVersion, minVersion) >= 0;
}

function isUniversalHostBridge(value: unknown): value is UniversalHostBridge {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.info === 'function' &&
    typeof candidate.capabilities === 'function' &&
    typeof candidate.invoke === 'function' &&
    typeof candidate.subscribe === 'function'
  );
}

export function isChromeInsets(value: unknown): value is DesktopChromeInsets {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    (record.platform === 'darwin' || record.platform === 'win32' || record.platform === 'linux') &&
    typeof record.titleBarStyle === 'string' &&
    typeof record.insetLeft === 'number' &&
    typeof record.insetRight === 'number'
  );
}

export function getDesktopHostBridge(): UniversalHostBridge | undefined {
  try {
    if (typeof window === 'undefined') return undefined;
    const candidate = window.__OPENMOTION_HOST__;
    return isUniversalHostBridge(candidate) ? candidate : undefined;
  } catch {
    // fail-open: restricted global access is not evidence of a desktop host.
    return undefined;
  }
}

export function isDesktopApp(): boolean {
  return Boolean(getDesktopHostBridge());
}

type BridgeCacheEntry = {
  capabilities?: HostCapabilityDescriptor[];
  capabilitiesPending?: Promise<HostCapabilityDescriptor[]>;
  info?: HostRuntimeInfo | null;
  infoPending?: Promise<HostRuntimeInfo | null>;
};

const bridgeCache = new WeakMap<UniversalHostBridge, BridgeCacheEntry>();

function getOrCreateCache(bridge: UniversalHostBridge): BridgeCacheEntry {
  let entry = bridgeCache.get(bridge);
  if (!entry) {
    entry = {};
    bridgeCache.set(bridge, entry);
  }
  return entry;
}

export function invalidateHostCapabilities(bridge: UniversalHostBridge): void {
  bridgeCache.delete(bridge);
}

export async function loadHostCapabilities(
  target: UniversalHostBridge,
  options?: { force?: boolean },
): Promise<HostCapabilityDescriptor[]> {
  const entry = getOrCreateCache(target);
  if (!options?.force && entry.capabilities) {
    return entry.capabilities;
  }
  if (!options?.force && entry.capabilitiesPending) {
    return entry.capabilitiesPending;
  }
  const pending = Promise.resolve()
    .then(() => target.capabilities())
    .then(list => {
      const normalized = Array.isArray(list) ? list : [];
      entry.capabilities = normalized;
      return normalized;
    })
    .catch(() => {
      // fail-open: An unreachable bridge advertises no usable capabilities.
      return [];
    })
    .finally(() => {
      if (entry.capabilitiesPending === pending) {
        entry.capabilitiesPending = undefined;
      }
    });
  entry.capabilitiesPending = pending;
  return pending;
}

export async function loadHostRuntimeInfo(
  target: UniversalHostBridge,
  options?: { force?: boolean },
): Promise<HostRuntimeInfo | null> {
  const entry = getOrCreateCache(target);
  if (!options?.force && entry.info !== undefined) {
    return entry.info;
  }
  if (!options?.force && entry.infoPending) {
    return entry.infoPending;
  }
  const pending = Promise.resolve()
    .then(() => target.info())
    .then(info => {
      const normalized = info && typeof info === 'object' ? info : null;
      entry.info = normalized;
      return normalized;
    })
    .catch(() => {
      // fail-open: Runtime information is optional when the bridge disconnects.
      return null;
    })
    .finally(() => {
      if (entry.infoPending === pending) {
        entry.infoPending = undefined;
      }
    });
  entry.infoPending = pending;
  return pending;
}

export function hasCapabilityInList(
  capabilities: readonly HostCapabilityDescriptor[],
  name: string,
  minVersion?: string,
): boolean {
  const descriptor = capabilities.find(item => item.name === name);
  if (!descriptor || descriptor.status === 'unavailable') {
    return false;
  }
  if (!minVersion || !minVersion.trim()) return true;
  const actual = parseSemver(descriptor.version);
  const required = parseSemver(minVersion);
  if (!actual || !required) return false;
  // Require the same major version so future breaking capability bumps (e.g. 2.0.0)
  // are never treated as drop-in compatible with callers expecting 1.x.
  if (actual.major !== required.major) return false;
  return compareSemver(descriptor.version, minVersion) >= 0;
}

async function hasHostCapability(
  name: string,
  minVersion: string,
  bridge: UniversalHostBridge,
): Promise<boolean> {
  return hasCapabilityInList(await loadHostCapabilities(bridge), name, minVersion);
}

export function applyDesktopDocumentAttributes(chrome: DesktopChromeInsets | null): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!chrome) {
    delete root.dataset.desktop;
    delete root.dataset.desktopPlatform;
    delete root.dataset.desktopTitlebar;
    delete root.dataset.desktopFullscreen;
    root.style.removeProperty('--om-desktop-inset-left');
    root.style.removeProperty('--om-desktop-inset-right');
    root.style.removeProperty('--om-desktop-safe-top');
    root.style.removeProperty('--om-desktop-titlebar-height');
    return;
  }
  const titleBarHeight = Math.max(0, Math.round(chrome.titleBarHeight || 46));
  const safeTop = Math.max(
    0,
    Math.round(
      typeof chrome.safeTop === 'number'
        ? chrome.safeTop
        : !chrome.fullscreen && chrome.titleBarStyle !== 'native'
          ? titleBarHeight
          : 0,
    ),
  );
  root.dataset.desktop = 'true';
  root.dataset.desktopPlatform = chrome.platform;
  root.dataset.desktopTitlebar = chrome.titleBarStyle;
  root.dataset.desktopFullscreen = chrome.fullscreen ? 'true' : 'false';
  root.style.setProperty('--om-desktop-inset-left', `${chrome.insetLeft}px`);
  root.style.setProperty('--om-desktop-inset-right', `${chrome.insetRight}px`);
  root.style.setProperty('--om-desktop-titlebar-height', `${titleBarHeight}px`);
  root.style.setProperty('--om-desktop-safe-top', `${safeTop}px`);
}

export function syncDesktopTheme(theme: 'light' | 'dark'): void {
  const bridge = getDesktopHostBridge();
  if (!bridge) return;
  void hasHostCapability(HOST_CAPABILITIES.WINDOW, '1.0.0', bridge)
    .then(supported => {
      if (!supported) return;
      return bridge.invoke(HOST_CAPABILITIES.WINDOW, 'setTheme', { theme });
    })
    .catch(() => {
      // fail-open: The browser theme is already applied when the desktop window is unavailable.
    });
}

export function subscribeDesktopMenuActions(
  callback: (action: DesktopMenuAction) => void,
): () => void {
  const bridge = getDesktopHostBridge();
  if (!bridge) return () => {};
  let active = true;
  let unsubscribe = () => {};

  void hasHostCapability(HOST_CAPABILITIES.WINDOW, '1.0.0', bridge)
    .then(supported => {
      if (!active || !supported) return;
      unsubscribe = bridge.subscribe(HOST_CAPABILITIES.WINDOW, 'menuAction', payload => {
        if (active && typeof payload === 'string') {
          callback(payload as DesktopMenuAction);
        }
      });
    })
    .catch(() => {
      // fail-open: There are no native menu events when the desktop bridge disconnects.
    });

  return () => {
    active = false;
    unsubscribe();
  };
}

export function useDesktopChrome(enabled = true): DesktopChromeInsets | null {
  const [chrome, setChrome] = useState<DesktopChromeInsets | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const bridge = getDesktopHostBridge();
    if (!bridge) return;
    let active = true;
    let unsubscribe = () => {};

    void hasHostCapability(HOST_CAPABILITIES.WINDOW, '1.0.0', bridge)
      .then(supported => {
        if (!active || !supported) return;
        void bridge
          .invoke<DesktopChromeInsets>(HOST_CAPABILITIES.WINDOW, 'getChromeState')
          .then(result => {
            if (active && result.ok && isChromeInsets(result.data)) {
              setChrome(result.data);
              applyDesktopDocumentAttributes(result.data);
            }
          })
          .catch(() => {
      // fail-open: The header keeps its default insets until native chrome state arrives.
    });

        unsubscribe = bridge.subscribe(HOST_CAPABILITIES.WINDOW, 'chromeState', payload => {
          if (active && isChromeInsets(payload)) {
            setChrome(payload);
            applyDesktopDocumentAttributes(payload);
          }
        });
      })
      .catch(() => {
      // fail-open: The header can render without native window chrome.
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [enabled]);

  return enabled ? chrome : null;
}

export async function openExternalUrl(url: string): Promise<void> {
  const bridge = getDesktopHostBridge();
  if (bridge && (await hasHostCapability(HOST_CAPABILITIES.WINDOW, '1.0.0', bridge))) {
    try {
      const result = await bridge.invoke(HOST_CAPABILITIES.WINDOW, 'openExternal', { url });
      if (result.ok) return;
    } catch {
      // fail-open: The browser can open the URL when the native call fails.
    }
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export async function exportDesktopDiagnosticBundle(): Promise<DesktopDiagnosticExportResult> {
  const bridge = getDesktopHostBridge();
  if (!bridge || !(await hasHostCapability(HOST_CAPABILITIES.DIAGNOSTICS, '1.0.0', bridge))) {
    return { ok: false, error: 'Desktop diagnostics unavailable' };
  }
  try {
    const result = await bridge.invoke<DesktopDiagnosticExportResult>(
      HOST_CAPABILITIES.DIAGNOSTICS,
      'exportBundle',
    );
    if (result.ok) {
      return result.data;
    }
    return { ok: false, error: result.error.message };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Could not export desktop diagnostics',
    };
  }
}

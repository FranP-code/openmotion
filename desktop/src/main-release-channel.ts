import { desktopEnv } from "./process-env.ts";
import { app } from "electron";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { HostReleaseChannel } from "../../shared/desktop-contract.ts";
import { resolvePackagedReleaseChannel } from "./updater.ts";

const PACKAGE_CHANNEL_FIELD = "openmotionChannel";

function readBundledPackageChannel(distDir: string): string | undefined {
  const candidates = [
    path.join(app.getAppPath(), "package.json"),
    path.resolve(distDir, "..", "package.json"),
  ];
  for (const candidate of candidates) {
    try {
      if (!existsSync(candidate)) continue;
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as Record<string, unknown>;
      const channel = parsed[PACKAGE_CHANNEL_FIELD];
      if (typeof channel === "string" && channel.trim()) return channel.trim();
    } catch {
      // fail-open: ignore unreadable package metadata and continue fallback chain.
    }
  }
  return undefined;
}

function readBundledAppUpdateYml(): string | undefined {
  if (!app.isPackaged || !process.resourcesPath) return undefined;
  const candidate = path.join(process.resourcesPath, "app-update.yml");
  try {
    if (!existsSync(candidate)) return undefined;
    return readFileSync(candidate, "utf8");
  } catch {
    // fail-open: an unreadable candidate falls through to the next channel source.
    return undefined;
  }
}

export function resolveDesktopReleaseChannel(distDir: string): HostReleaseChannel {
  return resolvePackagedReleaseChannel({
    isPackaged: app.isPackaged,
    version: app.getVersion(),
    envChannel: desktopEnv.releaseChannel(),
    packageChannel: readBundledPackageChannel(distDir),
    appUpdateYmlContent: readBundledAppUpdateYml(),
  });
}

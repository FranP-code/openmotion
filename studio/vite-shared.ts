import type { Plugin, UserConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openmotionI18nPlugin } from "./vite-i18n-plugin.ts";
import { studioPreviewAssets } from "../scripts/studio-preview-assets.ts";
import { mediaOrigin, mediaPrefix } from "../shared/repository-media.ts";
import { scopeMotionCss } from "./motion-css-scope.mjs";
import { motionCssNamespace } from "./motion-css-namespace.mjs";

const local = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const serviceAssets = local("./src/utils/serviceAssets.ts");
const designSystem = local("../packages/design-system/index.js");

function studioAssetUrls(): Plugin {
  return {
    name: "motion:service-assets",
    enforce: "pre",
    resolveId(source, importer) {
      if (!importer || importer === serviceAssets || !source.endsWith("/index.js")) return;
      if (resolve(dirname(importer), source) === designSystem) return serviceAssets;
    },
  };
}

const previewAssets = [...studioPreviewAssets(local(".."))];
const skillPreviewHashes = Object.fromEntries(
  previewAssets
    .filter(([name]) => !name.startsWith("hub-"))
    .map(([name, { lock }]) => [name, lock.sha256]),
);
const modelHubPreviewHashes = Object.fromEntries(
  previewAssets
    .filter(([name]) => name.startsWith("hub-"))
    .map(([name, { lock }]) => [name, lock.sha256]),
);

export function createStudioViteConfig(disableHyperframesTelemetry = true) {
  const cssNamespace = motionCssNamespace();
  return {
    root: local("./"),
    plugins: [studioAssetUrls(), react(), tailwindcss(), cssNamespace.vite, openmotionI18nPlugin()],
    define: {
      __STUDIO_VERSION__: JSON.stringify("0.9.7"),
      __STUDIO_PREVIEW_BASE__: JSON.stringify(`${mediaOrigin}/${mediaPrefix}`),
      __STUDIO_PREVIEW_HASHES__: JSON.stringify(skillPreviewHashes),
      __MODEL_HUB_PREVIEW_HASHES__: JSON.stringify(modelHubPreviewHashes),
      ...(disableHyperframesTelemetry
        ? { "import.meta.env.VITE_HYPERFRAMES_NO_TELEMETRY": JSON.stringify("1") }
        : {}),
    },
    resolve: {
      alias: [
        { find: "@/shell", replacement: local("./src/motion/shell") },
        { find: "open-design-ui", replacement: local("../packages/open-design-ui") },
        {
          find: /^@openmotion\/observability\/(.+)$/,
          replacement: local("../packages/observability/$1.ts"),
        },
        {
          find: "@openmotion/observability",
          replacement: local("../packages/observability/index.ts"),
        },
        { find: /^\/design-system\//, replacement: local("../packages/design-system/") },
      ],
    },
    css: {
      postcss: { plugins: [scopeMotionCss, cssNamespace.postcss] },
    },
  } satisfies UserConfig;
}

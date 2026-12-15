import { serviceBase } from "../../../../shared/motion-service-url";
import "../sceneDiscovery.css";
import "../../styles/studio.css";
import "../styles/theme.css";
import "../styles/workspace.css";
import "../../../../packages/design-system/studio-shell.css";
import "../styles/application.css";
import "../navigation/hostedHeader.css";
import { lazy, useEffect, type ReactNode } from "react";
import { StudioErrorBoundary } from "../../components/StudioErrorBoundary";
import { readStudioUiPreferences } from "../../utils/studioUiPreferences";
import { resolvePendingCloudDisklessMode } from "./cloudRuntime";
import { getNativeModelContext } from "../../webmcp/types";
import { preloadIconGlyphs } from "../../../../packages/design-system/react/IconGlyph";
import { installEditorTracking } from "../editorTracking";
import { useCloudWebMode } from "./entitlementModalBus";
import { useI18n } from "../shell/i18n";
import { StudioHostContext, type StudioHost } from "../StudioHost";
import { trackMotion } from "../shell/tracking";

installEditorTracking(trackMotion);

let editorHostPreload:
  | Promise<{ default: typeof import("../MotionStudioHost").MotionEditorHost }>
  | undefined;
const loadMotionEditorHost = () => {
  void preloadIconGlyphs().catch(() => {
    // fail-open: Optional glyph data renders independently of the editor host.
  });
  editorHostPreload ??= import("../MotionStudioHost")
    .then(({ MotionEditorHost }) => ({ default: MotionEditorHost }))
    .catch((error) => {
      editorHostPreload = undefined;
      throw error;
    });
  return editorHostPreload;
};
const LazyMotionEditorHost = lazy(loadMotionEditorHost);

const shellHost: StudioHost = {
  feedback: false,
  EditorHost: LazyMotionEditorHost,
  preloadEditorHost: loadMotionEditorHost,
};

/**
 * Registers OpenMotion WebMCP tools once for the app lifetime when the browser
 * natively exposes `document.modelContext`, avoiding the 340 KB `@mcp-b/global`
 * polyfill download on `/explore` and other shell routes. `MotionEditorHost`
 * passes `polyfillOnly` to `OpenMotionAgentTools` so native browsers never
 * double-register when entering the editor.
 */
function NativeWebMcpRegistrar() {
  const cloudMode = useCloudWebMode();
  useEffect(() => {
    if (readStudioUiPreferences().agentToolsEnabled === false) return;
    const context = getNativeModelContext();
    if (!context) return;
    const controller = new AbortController();
    const register = () =>
      void Promise.all([
        import("../../../../shared/webmcp-tools"),
        import("../../webmcp/registrar"),
        import("../../utils/studioApiFetch"),
        cloudMode ? Promise.resolve(true) : resolvePendingCloudDisklessMode(),
      ])
        .then(
          ([
            { buildOpenMotionWebMcpTools },
            { registerStudioTools },
            { studioApiFetch },
            resolvedCloudMode,
          ]) => {
            if (controller.signal.aborted) return;
            return registerStudioTools(
              context,
              buildOpenMotionWebMcpTools(studioApiFetch, {
                cloud: resolvedCloudMode,
                publicOrigin:
                  typeof window !== "undefined"
                    ? window.location.origin + serviceBase()
                    : undefined,
              }),
              controller.signal,
            );
          },
        )
        .catch(() => {});
    const idle = typeof window.requestIdleCallback === "function";
    const scheduled = idle
      ? window.requestIdleCallback(register, { timeout: 1500 })
      : window.setTimeout(register, 100);
    return () => {
      controller.abort();
      if (idle) window.cancelIdleCallback(scheduled);
      else window.clearTimeout(scheduled);
    };
  }, [cloudMode]);
  return null;
}

export function MotionAppShell({
  children,
  languageRoot,
}: {
  children: ReactNode;
  languageRoot?: HTMLElement;
}) {
  const { locale } = useI18n();
  useEffect(() => {
    if (languageRoot) languageRoot.lang = locale;
  }, [languageRoot, locale]);
  return (
    <StudioHostContext.Provider value={shellHost}>
      <StudioErrorBoundary>
        <NativeWebMcpRegistrar />
        {children}
      </StudioErrorBoundary>
    </StudioHostContext.Provider>
  );
}

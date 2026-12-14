import { useWorkspaceTop } from "../useWorkspaceTop";
import { projectHref, type WorkspaceRoute } from "../workspaceRouting";
import isMobile from "ismobilejs";
import { IconButton } from "open-design-ui/icon-button";
import type { SkillCategory } from "../skillCategories";
import { useProjectArchives } from "../ProjectArchives";
import type { GalleryTemplate } from "../../../../shared/catalog";
import type { McpClient } from "../mcpClients";
import {
  creativeStudios,
  type CreativeStudio,
  type TechniqueStudio,
} from "../../../../shared/studio-catalog";
import type { Modality } from "../../../../shared/gateway";
import {
  hasStudioHome,
  mediaEditorDestination,
  scenesForStudio,
  studioDestination,
  studioDraftKey,
  type StudioDestination,
} from "../creativeStudios";
import type { AssetDraft } from "../AssetComposer";
import type { SkillParameters } from "../skillInstructions";
import { findCinemaTemplate, type CinemaTemplate } from "../cinemaTemplates";
import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useContext,
  useLayoutEffect,
  useTransition,
  type ReactNode,
} from "react";
import { useInRouterContext, useLocation } from "react-router";
import { useI18n } from "@/shell/i18n";
import { MotionIcon } from "../icons";
import { navigateWorkspace, useWorkspace } from "../useWorkspace";
import { Tooltip } from "../../components/ui/Tooltip";
import { Dialog } from "../../components/ui/Dialog";
import { ErrorNotice } from "../../components/ui/ErrorNotice";
import { WorkspaceConnectionNotice, workspaceReconnecting } from "./WorkspaceConnectionNotice";
import { preservePresentation, workspacePresentation } from "../../../../shared/workspace-url";
import type { DesktopMenuAction } from "../../../../shared/platform-host";
import { HOST_CAPABILITIES } from "../../../../shared/desktop-contract";
import {
  exportDesktopDiagnosticBundle,
  getDesktopHostBridge,
  openExternalUrl,
  subscribeDesktopMenuActions,
} from "@/shell/host";
import { discord, feishu } from "../runtime/CommunityLink";
import { GITHUB_REPOSITORY } from "../runtime/githubRepository";
import { setObservabilityContext } from "@openmotion/observability/browser";
import { ApplicationHeader } from "./ApplicationHeader";
import * as campaign from "../campaign";
import type { McpEntry } from "../pageTracking";
import { WorkspaceProjectNavigationContext, WorkspaceSidebar } from "./WorkspaceProjectNavigation";
import { MobileEditorDesktopGuide } from "../MobileEditorDesktopGuide";
import {
  readMotionDraft,
  readPendingIntent,
  clearPendingDraft,
  savePendingDraft,
  type ResumableDraft,
} from "../sessionIntents";
import { useAccountSummary, useStandaloneSession } from "../sessionSdk";
import { StandaloneSlotsContext } from "../StandaloneSlotsContext";
import {
  changesWorkspaceDestination,
  currentWorkspacePageHref,
  defaultDesignScene,
  isLegacyWorkspaceHref,
  readWorkspacePage,
  settingsSections,
  type SettingsSection,
  type WorkspacePage,
} from "./workspacePageRouting";
import type { SoundTabId } from "../soundTabs";
import { useMotionEvents } from "../motionEvents";
import { useWorkspaceHistory } from "../runtime/workspaceHistory";
import { useToast } from "../../hooks/useToast";
import { StudioToastViewport } from "../../components/StudioToastViewport";
import { clickMethod, trackStudioClick } from "../editorTracking";
import { reportCreativeClick } from "../exploreTracking";
import { CreativeRouteArrival } from "./CreativeRouteArrival";
import type { ScenarioId } from "../../../../shared/scenarios";
import { isWorkspacePageOpen, resolveNavTrackingPage } from "../router/routeRegistry";
import { resolveCreativeNavPage } from "../router/routeRegistry";
import { StudioRouterProvider } from "../router/createAppRouter";
import { useWorkspaceBlocker } from "../router/useWorkspaceBlocker";
import { OverlayLayer } from "../router/OverlayLayer";
import { RouteViewport } from "../router/RouteViewport";
import { isNotFoundSpaPath } from "../../../../shared/spa-routes";
import { isCloudFeatureEnabled, useCloudFeatureEnabled } from "../runtime/cloudFeatures";
import { parseProjectIdFromHash } from "../../utils/projectRouting";
import { useHostedMotion } from "../../utils/motionDom";
import { WorkspaceChromeContext, useWorkspaceChrome, type WorkspaceChrome } from "@/shell/chrome";
import { useGuestSignIn, useShellChrome } from "../shell/chromeActions";
import { LegacySettingsBinding } from "../shell/legacySettings";
import {
  WorkspaceEditsContext,
  useShellActiveProject,
  useShellLeaveGuard,
  useWorkspaceSaveBarrier,
} from "../shell/workspaceEdits";
export { useWorkspaceChrome, useOptionalWorkspaceChrome } from "@/shell/chrome";

const AUTO_RESUME_RETRY_DELAYS_MS = [1_000, 3_000, 6_000] as const;

type WorkspaceFrameProps = {
  children: ReactNode;
  mounted?: boolean;
  waitForSaves: () => Promise<void>;
  projectId?: string;
  openedProject?: { projectId: string; title?: string };
  sessionId?: string;
  blocked?: boolean;
  dirty?: boolean;
  message?: string;
  saveState?: string;
  onLibraryClose?: () => void;
  onNavigate?: (targetHref?: string, opened?: WorkspaceRoute) => void;
  onInvalidProject?: (projectId: string) => void;
};

export function WorkspaceFrame(props: WorkspaceFrameProps) {
  const inRouter = useInRouterContext();
  if (!inRouter) {
    return (
      <StudioRouterProvider>
        <WorkspaceFrameInner {...props} />
      </StudioRouterProvider>
    );
  }
  return <WorkspaceFrameInner {...props} />;
}

function WorkspaceFrameInner({
  children,
  mounted = false,
  waitForSaves,
  projectId,
  openedProject,
  sessionId,
  blocked = false,
  dirty = false,
  message = "",
  saveState = "",
  onLibraryClose,
  onNavigate,
  onInvalidProject,
}: WorkspaceFrameProps) {
  const nav = useWorkspaceHistory();
  const {
    authNotice: AuthNotice,
    entitlementHost: EntitlementHost,
    frameOverlays: FrameOverlays,
    googleOneTap: GoogleOneTap,
    magi2Modal: Magi2Modal = mounted ? campaign.Magi2LaunchModal : undefined,
  } = useContext(StandaloneSlotsContext);

  const currentPageHref = useCallback(
    (patch: Partial<WorkspacePage>) => currentWorkspacePageHref(patch, nav.workspacePagePathname()),
    [nav],
  );

  const { t, locale } = useI18n();
  const localAgentsEnabled = useCloudFeatureEnabled("localAgents");
  const modelProvidersEnabled = useCloudFeatureEnabled("modelProviders");
  const workflowsEnabled = useCloudFeatureEnabled("workflows");
  const designStudioEnabled = useCloudFeatureEnabled("designStudio");
  const brandKitEnabled = useCloudFeatureEnabled("brandKit");
  const soundEffectsEnabled = useCloudFeatureEnabled("soundEffects");
  const routerLocation = useLocation();
  const pathname = nav.workspacePagePathname(routerLocation);
  const [page, setPage] = useState(() =>
    readWorkspacePage(routerLocation.search, routerLocation.hash, pathname),
  );
  const [source, setSource] = useState(() => nav.readLocationWorkspaceSource(routerLocation.state));
  const [isRoutePending, startRouteTransition] = useTransition();
  const sourceUrl = source ? new URL(source.href) : null;
  const sourcePage =
    sourceUrl &&
    readWorkspacePage(sourceUrl.search, sourceUrl.hash, nav.workspacePathname(sourceUrl.pathname));
  const fromExplore = sourcePage?.explore && !sourcePage.templates && !sourcePage.template;
  const { settings, assets: assetsOpen, skills: skillsOpen, templates: libraryRequested } = page;
  const standaloneMcp = settings === "mcp" && !page.mcpInSettings;
  const selectedCinemaTemplate = findCinemaTemplate(page.cinemaTemplate);
  const detailOnly = Boolean(page.template) && !libraryRequested;
  const connectionsOpen = libraryRequested || detailOnly;
  const hostChrome =
    window.parent !== window &&
    new URLSearchParams(routerLocation.search).get("hostChrome") === "1";
  const templatesPage = libraryRequested && !hostChrome;
  const pageOpen = isWorkspacePageOpen(page, templatesPage);
  const editorRoute = !settings && !pageOpen;
  const lastExplore = useRef({ community: page.community, medium: page.medium });
  if (page.explore) lastExplore.current = { community: page.community, medium: page.medium };
  const skillBriefs = useRef(new Map<string, SkillParameters>());
  const studioDrafts = useRef(new Map<string, AssetDraft>());
  const [studioVisit, setStudioVisit] = useState(0);
  const libraryOpen = useRef(libraryRequested);
  const libraryClosed = useRef(onLibraryClose);
  libraryClosed.current = onLibraryClose;
  useEffect(() => {
    const sync = (search: string, hash: string, pathname: string, locationState?: unknown) => {
      const next = readWorkspacePage(search, hash, pathname);
      if (libraryOpen.current && !next.templates) libraryClosed.current?.();
      libraryOpen.current = next.templates;
      const nextSource =
        locationState !== undefined
          ? nav.readLocationWorkspaceSource(locationState)
          : nav.workspaceHistorySource();
      startRouteTransition(() => {
        setPage((previous) =>
          JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
        );
        setSource((previous) =>
          previous?.index === nextSource?.index && previous?.href === nextSource?.href
            ? previous
            : nextSource,
        );
      });
    };
    sync(routerLocation.search, routerLocation.hash, pathname, routerLocation.state);
    const onLocationChanged = () =>
      sync(location.search, location.hash, nav.workspacePagePathname());
    return nav.subscribeWorkspaceLocation(onLocationChanged);
  }, [nav, routerLocation, pathname]);
  useEffect(() => {
    if (isLegacyWorkspaceHref(location.search, page, nav.workspacePathname())) {
      nav.writeWorkspaceHistory(currentPageHref({ studio: page.studio }), true);
    }
  }, [nav, currentPageHref, page]);
  const navigatePage = useCallback(
    (patch: Partial<WorkspacePage>, replace = false, mode?: "from-page" | "keep") => {
      const current = new URL(location.href);
      const target = new URL(nav.workspaceHref(currentPageHref(patch)), current);
      nav.initializeWorkspaceHistory();
      const index = nav.workspaceHistoryIndex();
      const origin =
        !replace && index !== null && target.href !== current.href
          ? { href: current.href, index }
          : null;
      let nextSource = nav.workspaceHistorySource();
      if (mode === "from-page") {
        if (origin) nextSource = origin;
      } else if (mode !== "keep" && changesWorkspaceDestination(patch)) {
        nextSource = null;
      }
      const isSettingsCenter = (url: URL) => {
        const parsed = readWorkspacePage(url.search, url.hash, nav.workspacePathname(url.pathname));
        return (
          Boolean(parsed.settings) &&
          parsed.settings !== "brand-kit" &&
          (parsed.settings !== "mcp" || parsed.mcpInSettings)
        );
      };
      let settingsSource = null;
      if (isSettingsCenter(target)) {
        settingsSource = isSettingsCenter(current) ? nav.workspaceSettingsSource() : origin;
      }
      nav.writeWorkspaceHistory(target, replace, {
        page: nextSource,
        settings: settingsSource,
      });
    },
    [nav, currentPageHref],
  );
  useEffect(() => {
    if (isNotFoundSpaPath(pathname, routerLocation.search, routerLocation.hash)) {
      if (pathname !== "/404") {
        navigatePage({ notFound: true, templates: false }, true);
      }
      return;
    }
    if (
      (page.settings === "providers" && !modelProvidersEnabled) ||
      (page.settings === "local" && !localAgentsEnabled)
    ) {
      const fallbackSection: SettingsSection = modelProvidersEnabled ? "providers" : "models";
      navigatePage(
        {
          settings: fallbackSection,
          provider: null,
          mcpInSettings: false,
          assets: false,
          skills: false,
          templates: false,
        },
        true,
      );
      return;
    }
    if (page.studio?.studio.id === "sound" && page.soundTab === "sfx" && !soundEffectsEnabled) {
      navigatePage({ soundTab: null }, true);
      return;
    }
    if (
      (page.settings === "brand-kit" && !brandKitEnabled) ||
      (page.designScene && !designStudioEnabled) ||
      ((page.scenarioHub || page.scenario) && !workflowsEnabled)
    ) {
      navigatePage({ explore: true, templates: false, ...lastExplore.current }, true);
    }
  }, [
    pathname,
    routerLocation.search,
    routerLocation.hash,
    page.settings,
    page.designScene,
    page.scenarioHub,
    page.scenario,
    page.studio?.studio.id,
    page.soundTab,
    localAgentsEnabled,
    modelProvidersEnabled,
    brandKitEnabled,
    designStudioEnabled,
    workflowsEnabled,
    soundEffectsEnabled,
    navigatePage,
  ]);
  const presentation = workspacePresentation(location.search);
  const suppressWelcome = (useHostedMotion() && editorRoute) || hostChrome || presentation.embedded;
  const { editor: editorState, controls: edits } = useWorkspaceSaveBarrier(
    waitForSaves,
    t("Working…"),
  );
  const { flush: flushEdits } = edits;
  useShellLeaveGuard(
    editorState?.dirty || editorState?.blocked || (!onNavigate && (blocked || dirty))
      ? editorState?.message || message || t("Leave this page? Some changes may be lost.")
      : null,
    flushEdits,
  );
  const navigate = useCallback(
    (url: string, replace = false, opened?: WorkspaceRoute) => {
      if (!onNavigate) {
        navigateWorkspace(nav, url, replace);
        return;
      }
      const target = preservePresentation(url, location.search);
      void nav.navigateWorkspaceHistory(target, replace).then(() => {
        onNavigate(target, opened);
      });
    },
    [nav, onNavigate],
  );
  const workspace = useWorkspace(flushEdits, projectId, sessionId, navigate, {
    externalHistoryGuard: Boolean(onNavigate),
    allowUnscopedStatusFallback: !editorRoute,
    onStaleProjectId: onInvalidProject,
  });
  const activeId = openedProject?.projectId ?? (!onNavigate ? projectId : undefined);
  useShellActiveProject(
    activeId,
    workspace.projects.find((project) => project.id === activeId)?.title ?? openedProject?.title,
    activeId ? nav.workspaceHref(projectHref(activeId)) : undefined,
  );
  const fallbackActingRef = useRef(false);
  const [blockerError, setBlockerError] = useState<{ message: string } | null>(null);
  useEffect(() => {
    setBlockerError(null);
  }, [projectId, sessionId]);
  const handleBlockedError = useCallback((errorMessage: string | null) => {
    setBlockerError(errorMessage ? { message: errorMessage } : null);
  }, []);
  useWorkspaceBlocker({
    enabled: Boolean(onNavigate),
    actingRef: workspace.actingRef ?? fallbackActingRef,
    waitForSaves: flushEdits,
    onBlockedError: handleBlockedError,
    onProjectChangeProceed: onNavigate,
  });
  const navigationError = blockerError ?? workspace.navigationError;
  const navigationToast = useToast();
  useEffect(() => {
    if (!navigationError) return;
    const id = navigationToast.showToast(navigationError.message, "error", "feedback");
    return () => navigationToast.dismissToast(id);
  }, [navigationError, navigationToast.showToast, navigationToast.dismissToast]);
  const connectionEntry = useRef<McpEntry>("direct_link");
  // A later visit through history or a pasted link has no control behind it.
  useEffect(() => {
    if (settings !== "mcp") connectionEntry.current = "direct_link";
  }, [settings]);
  const libraryTrigger = useRef<HTMLElement | null>(null);
  const skillsTrigger = useRef<HTMLElement | null>(null);
  const skillsReturnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (skillsOpen) return;
    const trigger = skillsReturnFocus.current;
    skillsReturnFocus.current = null;
    skillsTrigger.current = null;
    if (page.explore && !page.templates) trigger?.focus({ preventScroll: true });
  }, [skillsOpen, page.explore, page.templates]);
  const cardPreview = useRef<{ template: GalleryTemplate; locale: string } | null>(null);
  const closeStandalonePreview = () => {
    // A card pushes one preview entry. Copied links start a new history session at index zero.
    if (onNavigate && (nav.workspaceHistoryIndex() ?? 0) > 0) nav.moveWorkspaceHistory(-1);
    else nav.writeWorkspaceHistory(currentPageHref({ template: null }), true);
  };
  const collectionSkillTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (page.skill) return;
    if (page.templateCollection === "black-friday")
      collectionSkillTrigger.current?.focus({ preventScroll: true });
    collectionSkillTrigger.current = null;
  }, [page.templateCollection, page.skill]);
  const [narrow, setNarrow] = useState(() => window.innerWidth < 768);
  const [mobileViewport, setMobileViewport] = useState(() => window.innerWidth < 640);
  const [phone] = useState(() => isMobile(window.navigator).phone);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 768);
  const banner = campaign.useBlackFridayBanner();
  const exploreCampaign = campaign.useExploreCampaign(lastExplore.current);
  const exploreShowsHero = exploreCampaign.showHero && page.explore && !templatesPage && !settings;
  const bfBannerVisible = !hostChrome && banner.shown && !exploreShowsHero;
  const [projectQuery, setProjectQuery] = useState("");
  useEffect(() => {
    const activePage = settings
      ? `settings:${settings}`
      : assetsOpen
        ? "assets"
        : skillsOpen
          ? "skills"
          : templatesPage
            ? "templates"
            : page.notFound
              ? "not_found"
              : page.motion
                ? "motion"
                : page.explore
                  ? "explore"
                  : page.modelOverview
                    ? "model_overview"
                    : page.modelHub
                      ? "model_hub"
                      : page.designScene
                        ? "design_scene"
                        : page.studio
                          ? "creative_studio"
                          : "editor";
    setObservabilityContext({
      projectId: projectId ?? null,
      sessionId: sessionId ?? null,
      page: activePage,
    });
  }, [
    projectId,
    sessionId,
    settings,
    assetsOpen,
    skillsOpen,
    templatesPage,
    page.notFound,
    page.motion,
    page.explore,
    page.modelOverview,
    page.modelHub,
    page.designScene,
    page.studio,
  ]);
  const editorActive = editorRoute && !connectionsOpen;
  const mobileEditorGate = phone && mobileViewport && editorRoute && !hostChrome;
  const desktopEditorVisible = editorRoute && !mobileEditorGate;
  const motionTemplatesOpen = page.motion && !templatesPage && !settings;
  const previousOperationError = useRef("");
  useEffect(() => {
    const currentError = workspace.errorSource === "operation" ? workspace.error : "";
    const previousError = previousOperationError.current;
    previousOperationError.current = currentError;
    if (!currentError || currentError === previousError || !motionTemplatesOpen) return;
    navigationToast.showToast(currentError, "error", "feedback");
    workspace.clearError();
  }, [
    motionTemplatesOpen,
    workspace.errorSource,
    workspace.error,
    workspace.clearError,
    navigationToast.showToast,
  ]);
  useEffect(() => setSidebarOpen(editorRoute && !narrow), [editorRoute, narrow]);
  const navigationCollapsed = !editorActive;
  const toggleSidebar = useCallback(() => setSidebarOpen((open) => !open), []);
  const openEditor = useCallback(() => {
    navigatePage({ motion: false, templates: false });
    if (narrow) setSidebarOpen(false);
  }, [navigatePage, narrow]);
  const openAssets = useCallback(() => {
    navigatePage({ assets: true, assetId: null, assetVersion: null, templates: false });
  }, [navigatePage]);
  const openSkills = useCallback(
    (skillCategory: SkillCategory | null = null, trigger?: HTMLElement) => {
      skillsTrigger.current = trigger ?? null;
      navigatePage({ skills: true, skill: null, skillCategory, templates: false });
    },
    [navigatePage],
  );
  const openSettings = useCallback(
    (section: SettingsSection, entry?: McpEntry) => {
      if (entry) connectionEntry.current = entry;
      const localEnabled = isCloudFeatureEnabled("localAgents");
      const providersEnabled = isCloudFeatureEnabled("modelProviders");
      const resolvedSection: SettingsSection =
        section === "providers" && !providersEnabled
          ? "models"
          : section === "local" && !localEnabled
            ? providersEnabled
              ? "providers"
              : "models"
            : section;
      navigatePage(
        {
          settings: resolvedSection,
          mcpInSettings: resolvedSection === "mcp",
          assets: false,
          skills: false,
          templates: false,
        },
        false,
        entry ? "from-page" : undefined,
      );
    },
    [navigatePage],
  );
  const chrome = useShellChrome();
  const bindSettings = useContext(LegacySettingsBinding);
  useLayoutEffect(
    () =>
      bindSettings?.(({ section, provider }) => {
        const target = settingsSections.find((candidate) => candidate === section) ?? "general";
        if (target === "providers" && provider && isCloudFeatureEnabled("modelProviders")) {
          navigatePage({
            settings: "providers",
            provider,
            assets: false,
            skills: false,
            templates: false,
          });
        } else {
          openSettings(target);
        }
      }),
    [bindSettings, navigatePage, openSettings],
  );
  const openShellSettings = useCallback(
    (section: SettingsSection) => void chrome?.openSettings({ section }),
    [chrome],
  );
  const applicationRef = useRef<HTMLDivElement>(null);
  const openHome = useCallback(() => {
    navigatePage({ explore: true, community: null, medium: null, templates: false });
    requestAnimationFrame(() =>
      applicationRef.current?.querySelector<HTMLButtonElement>(".om-app-brand")?.focus(),
    );
  }, [navigatePage]);
  const closeSettings = () => {
    const settingsSource = nav.workspaceSettingsSource();
    if (!settingsSource || !nav.restoreWorkspaceSource(settingsSource)) openHome();
  };
  const events = useMotionEvents();
  useEffect(() => {
    const open = () =>
      openShellSettings(
        localAgentsEnabled ? "local" : modelProvidersEnabled ? "providers" : "models",
      );
    return events.on("motion:agents-open", open);
  }, [events, openShellSettings, localAgentsEnabled, modelProvidersEnabled]);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const mobileQuery = window.matchMedia("(max-width: 639px)");
    const update = () => {
      // Close the desktop list in the same render that enables the modal drawer.
      if (query.matches) setSidebarOpen(false);
      setNarrow(query.matches);
      setMobileViewport(mobileQuery.matches);
    };
    query.addEventListener("change", update);
    mobileQuery.addEventListener("change", update);
    return () => {
      query.removeEventListener("change", update);
      mobileQuery.removeEventListener("change", update);
    };
  }, []);
  useWorkspaceTop(applicationRef, bfBannerVisible, hostChrome);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === ",") {
        event.preventDefault();
        void chrome?.openSettings({ section: "general" });
      }
      if (editorActive && event.altKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [editorActive, chrome, toggleSidebar]);
  const standaloneSession = useStandaloneSession();
  const { account: sessionAccount } = useAccountSummary({ eager: !standaloneSession });
  const hostedSignedIn = !standaloneSession && sessionAccount?.state === "signed-in";
  const guestMode = standaloneSession
    ? Boolean(workspace.authRequired)
    : sessionAccount?.state === "signed-out" && sessionAccount.guestMode === true;

  useEffect(() => {
    if (!guestMode || typeof window === "undefined") return;
    if (!window.location.hash.startsWith("#project/")) return;
    if (!page.explore && !page.motion && !page.settings && !page.assets && !page.studio) return;
    const hashProject = parseProjectIdFromHash(window.location.hash);
    if (hashProject && onInvalidProject) {
      onInvalidProject(hashProject);
      return;
    }
    const url = new URL(window.location.href);
    url.hash = "";
    nav.writeWorkspaceHistory(url, true);
  }, [
    nav,
    guestMode,
    onInvalidProject,
    page.explore,
    page.motion,
    page.settings,
    page.assets,
    page.studio,
  ]);
  const signInAsGuest = useGuestSignIn();
  const resumePendingDraft = useCallback(
    async (draft: ResumableDraft): Promise<boolean> => {
      if (draft.action === "open_template_project") {
        return draft.projectId ? workspace.open("projects", draft.projectId) : false;
      }
      if (draft.action === "use_template" && draft.templateId) {
        return sessionId
          ? workspace.createArtifact(sessionId, draft.templateId, draft.idempotencyKey)
          : workspace.startSession(
              draft.instruction,
              draft.templateId,
              "motion",
              draft.idempotencyKey,
            );
      }
      if (draft.action === "create_project") {
        return workspace.create(draft.instruction, draft.idempotencyKey);
      }
      if (draft.action === "open_editor") {
        const target = workspace.projects[0];
        if (target) {
          if (target.id === projectId) {
            openEditor();
            return true;
          }
          return workspace.open("projects", target.id);
        }
        return workspace.create(undefined, draft.idempotencyKey);
      }
      if (draft.templateId) {
        return sessionId
          ? workspace.createArtifact(sessionId, draft.templateId, draft.idempotencyKey)
          : workspace.startSession(
              draft.instruction,
              draft.templateId,
              "motion",
              draft.idempotencyKey,
            );
      }
      if (draft.instruction) {
        return workspace.startSession(draft.instruction, undefined, "motion", draft.idempotencyKey);
      }
      return true;
    },
    [
      sessionId,
      workspace.createArtifact,
      workspace.startSession,
      workspace.create,
      workspace.open,
      workspace.projects,
      projectId,
      openEditor,
    ],
  );
  const autoResumeRef = useRef<{ key: string; failures: number; waiting: boolean } | null>(null);
  const autoResumeTimer = useRef<number | undefined>(undefined);
  const [autoResumeRetry, setAutoResumeRetry] = useState(0);
  useEffect(() => () => window.clearTimeout(autoResumeTimer.current), []);
  const canResume =
    Boolean(workspace.status) && !guestMode && (standaloneSession || hostedSignedIn);
  const { busy, catalogLoaded } = workspace;
  useEffect(() => {
    if (!canResume || busy) return;
    let cancelled = false;
    void readPendingIntent().then(async (pending) => {
      const draft = readMotionDraft(pending);
      if (cancelled || !draft?.autoResume) return;
      if (draft.action === "open_editor" && !catalogLoaded) return;
      const previous =
        autoResumeRef.current?.key === draft.idempotencyKey ? autoResumeRef.current : null;
      if (previous?.waiting) return;
      const attempt = {
        key: draft.idempotencyKey,
        failures: previous?.failures ?? 0,
        waiting: true,
      };
      autoResumeRef.current = attempt;
      const release = () => {
        if (autoResumeRef.current === attempt) autoResumeRef.current = null;
      };
      const ok = await resumePendingDraft(draft);
      const latest = readMotionDraft(await readPendingIntent());
      if (!latest || latest.idempotencyKey !== draft.idempotencyKey) {
        release();
      } else if (ok) {
        release();
        await clearPendingDraft();
      } else if (latest.autoResume && attempt.failures < AUTO_RESUME_RETRY_DELAYS_MS.length) {
        autoResumeTimer.current = window.setTimeout(() => {
          attempt.failures += 1;
          attempt.waiting = false;
          setAutoResumeRetry((value) => value + 1);
        }, AUTO_RESUME_RETRY_DELAYS_MS[attempt.failures]);
      } else {
        release();
        await savePendingDraft({ ...latest, autoResume: false });
        setAutoResumeRetry((value) => value + 1);
        if (readWorkspacePage(location.search, location.hash, nav.workspacePathname()).template) {
          nav.writeWorkspaceHistory(currentPageHref({ template: null }), true);
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [nav, currentPageHref, canResume, catalogLoaded, busy, resumePendingDraft, autoResumeRetry]);
  const libraryBusy = workspace.busy || blocked || Boolean(editorState?.blocked);
  const workspaceUnavailable = !workspace.status && !guestMode;
  const switchingDisabled = libraryBusy || workspaceUnavailable;
  const canReturnToBlockedEditor = Boolean(
    editorState?.blocked && projectId && !workspace.busy && !blocked,
  );
  const motionEditorBusy =
    workspace.busy || blocked || (Boolean(editorState?.blocked) && !canReturnToBlockedEditor);
  const motionEditorDisabled =
    motionEditorBusy ||
    (!guestMode &&
      (!workspace.status || (!workspace.catalogLoaded && workspace.projects.length === 0)));
  const openMotionEditor = async (selection: "first" | "last") => {
    if (motionEditorDisabled) return;
    if (guestMode) {
      void signInAsGuest({ action: "open_editor" });
      return;
    }
    if (canReturnToBlockedEditor) {
      openEditor();
      return;
    }
    const current = projectId ?? workspace.activeProjectId;
    const previous =
      selection === "last"
        ? workspace.projects.find((project) => project.id === current)
        : undefined;
    const target = previous ?? workspace.projects[0];
    if (!target) {
      if (!(await workspace.create()) && !motionTemplatesOpen) {
        navigationToast.showToast(t("Could not open project"), "error", "feedback");
      }
      return;
    }
    if (target.id === projectId) openEditor();
    else if (!(await workspace.open("projects", target.id)) && !motionTemplatesOpen) {
      navigationToast.showToast(t("Could not open project"), "error", "feedback");
    }
  };
  const hostedArchiveCatalogAvailable =
    hostedSignedIn && workspace.authRequired && workspace.catalogLoaded;
  const archivesDisabled = libraryBusy || (workspaceUnavailable && !hostedArchiveCatalogAvailable);
  const archives = useProjectArchives(workspace, flushEdits, archivesDisabled, () => {
    if (narrow) setSidebarOpen(false);
  });
  const reconnecting = workspaceReconnecting(workspace);
  const workspaceNotice =
    workspace.errorSource === "connection" && reconnecting ? "" : workspace.error;
  const notice = workspaceNotice || message || editorState?.message || "";
  const [dismissedNotice, setDismissedNotice] = useState<string | null>(null);
  const noticeKey = `${workspaceNotice ? workspace.errorSource : "editor"}:${notice || ""}`;
  // Hiding a notice never clears an editor's write guard. New errors reset the dismissal.
  const visibleNotice = notice && dismissedNotice !== noticeKey;
  if (!notice && dismissedNotice !== null) setDismissedNotice(null);
  const openLibrary: WorkspaceChrome["openLibrary"] = (trigger, template, collection, industry) => {
    if (
      templatesPage &&
      !page.creators &&
      page.templateCollection === (collection ?? null) &&
      page.templateIndustry === industry &&
      !template
    )
      return;
    libraryTrigger.current = trigger ?? null;
    workspace.clearError();
    const openCollection = Boolean(collection) || !template;
    cardPreview.current = !openCollection && template ? { template, locale } : null;
    navigatePage(
      {
        templates: openCollection,
        template: template?.id ?? null,
        templateCollection: openCollection ? (collection ?? null) : null,
        templateIndustry: industry,
        creators: false,
        creator: null,
        ...(page.templateCollection === "black-friday" && { skill: null }),
      },
      false,
      collection === "black-friday" && page.explore && !connectionsOpen ? "from-page" : undefined,
    );
  };
  const openMotionTemplates = (trigger?: HTMLElement) => {
    openLibrary(trigger);
    if (narrow) setSidebarOpen(false);
  };
  const value: WorkspaceChrome = {
    workspace,
    switchingDisabled,
    guestMode,
    saveState: editorState?.saveState || saveState,
    openLibrary,
    openConnections: (entry) => {
      connectionEntry.current = entry;
      navigatePage({ settings: "mcp", templates: false }, false, "from-page");
    },
    openHome,
    openAssets,
    assetsOpen: assetsOpen && !settings && !templatesPage,
    openSkills,
    skillsOpen: skillsOpen && !settings,
    toggleSidebar,
    sidebarOpen,
    navigationCollapsed,
    settingsOpen: Boolean(settings) || pageOpen || mobileEditorGate,
  };
  const openSkill = (skill: string) => {
    const specialty = creativeStudios.find(
      (entry): entry is TechniqueStudio =>
        entry.surface === "techniques" && entry.techniques.some((id) => id === skill),
    );
    navigatePage({
      ...(specialty ? { specialty } : { skills: true }),
      skill,
      templates: false,
      ...lastExplore.current,
    });
  };
  const selectAssetRoute = useCallback(
    (assetId: string | null, assetVersion: string | null) => {
      if (readWorkspacePage(location.search, location.hash, nav.workspacePathname()).assets)
        navigatePage({ assetId, assetVersion });
    },
    [nav, navigatePage],
  );
  const openStudio = (
    studio: StudioDestination | null,
    seed?: string | AssetDraft,
    fromPage = false,
  ) => {
    // A brief started from a technique studio keeps its Skill so its draft stays separate from other studios' briefs.
    const skill =
      typeof seed === "object" &&
      (studio?.studio.surface === "techniques" || (studio?.landing && page.specialty))
        ? page.skill
        : null;
    if (studio && seed) {
      const key = studioDraftKey(studio, skill);
      const existing = studioDrafts.current.get(key);
      const nextDraft: AssetDraft =
        typeof seed === "string"
          ? { modality: studio.scene.modality, prompt: seed, references: [] }
          : !seed.prompt && !seed.guideExample && !seed.references.length && existing?.prompt
            ? {
                ...existing,
                model: undefined,
                source: undefined,
                preferredModel: seed.preferredModel ?? existing.preferredModel,
              }
            : seed;
      studioDrafts.current.set(key, nextDraft);
      setStudioVisit((number) => number + 1);
    }
    navigatePage(
      {
        studio,
        skill,
        settings: null,
        assets: false,
        skills: false,
        templates: false,
        ...lastExplore.current,
      },
      false,
      fromPage ? "from-page" : undefined,
    );
  };
  const openStudioFromPage = (studio: StudioDestination, seed?: string | AssetDraft) =>
    openStudio(studio, seed, true);
  const chooseStudio = (entry: CreativeStudio, kind?: Modality, fromPage = false) => {
    if (entry.surface === "techniques")
      navigatePage({ specialty: entry, skill: null, templates: false, ...lastExplore.current });
    else if (entry.surface === "editor")
      navigatePage(
        { motion: true, templates: false, ...lastExplore.current },
        false,
        fromPage ? "from-page" : undefined,
      );
    else if (entry.id === "design" && !kind) {
      if (designStudioEnabled)
        navigatePage(
          { designScene: defaultDesignScene, templates: false, ...lastExplore.current },
          false,
          fromPage ? "from-page" : undefined,
        );
      else openStudio(studioDestination(entry, "text-to-image"), undefined, fromPage);
    } else if (entry.id === "cinema" && !kind)
      navigatePage(
        { cinemaLanding: true, templates: false, ...lastExplore.current },
        false,
        fromPage ? "from-page" : undefined,
      );
    else if (!kind && hasStudioHome(entry))
      openStudio(
        {
          ...studioDestination(
            entry,
            page.studio?.studio.id === entry.id ? page.studio.scene.id : null,
          ),
          home: true,
        },
        undefined,
        fromPage,
      );
    else if (kind === "audio") {
      const keepCurrent =
        page.studio?.studio.id === entry.id && page.studio.scene.modality === "audio";
      const target = {
        ...studioDestination(
          entry,
          keepCurrent
            ? page.studio!.scene.id
            : scenesForStudio(entry).find((scene) => scene.modality === "audio")?.id,
          keepCurrent ? page.studio!.model : null,
        ),
        mediaTab: true as const,
      };
      navigatePage(
        {
          studio: target,
          soundTab: keepCurrent ? (page.soundTab ?? null) : null,
          skill: null,
          settings: null,
          assets: false,
          skills: false,
          templates: false,
          ...lastExplore.current,
        },
        false,
        fromPage ? "from-page" : undefined,
      );
    } else if (
      page.studio?.studio.id === entry.id &&
      (!kind || page.studio.scene.modality === kind)
    ) {
      openStudio(
        studioDestination(entry, page.studio.scene.id, page.studio.model),
        undefined,
        fromPage,
      );
    } else
      openStudio(
        studioDestination(
          entry,
          scenesForStudio(entry).find((scene) => scene.modality === kind)?.id,
        ),
        undefined,
        fromPage,
      );
  };
  const openAudioNav = (studio: StudioDestination, soundTab?: SoundTabId | null) => {
    navigatePage({
      studio,
      soundTab: soundTab ?? null,
      skill: null,
      settings: null,
      assets: false,
      skills: false,
      templates: false,
      ...lastExplore.current,
    });
  };
  const openModel = (modelOverview: string, fromPage = false) =>
    navigatePage(
      { modelOverview, templates: false, ...lastExplore.current },
      false,
      fromPage ? "from-page" : undefined,
    );
  const openModelFromPage = (id: string) => openModel(id, true);
  const openModelHub = (modelHub: string) =>
    navigatePage({ modelHub, templates: false, ...lastExplore.current }, false, "from-page");
  const openScenarioHub = useCallback(
    (fromPage = false) => {
      navigatePage(
        { scenarioHub: true, scenarioCategory: null, templates: false, ...lastExplore.current },
        false,
        fromPage ? "from-page" : undefined,
      );
    },
    [navigatePage],
  );
  const openScenario = useCallback(
    (scenario: ScenarioId, runId?: string, fromPage = false) => {
      navigatePage(
        {
          scenario,
          scenarioRun: runId ?? null,
          scenarioStep: null,
          templates: false,
          ...lastExplore.current,
        },
        false,
        fromPage ? "from-page" : undefined,
      );
    },
    [navigatePage],
  );
  const currentPage = resolveCreativeNavPage(page, templatesPage, standaloneMcp);
  const openCinemaTemplate = (template: CinemaTemplate, position: number) => {
    reportCreativeClick("creative_studio", "studio_bar", "try_prompt", {
      studio: "cinema",
      scene: template.scene,
      template: template.id,
      position,
    });
    navigatePage(
      {
        studio: mediaEditorDestination(template.scene),
        cinemaTemplate: template.id,
        templates: false,
        ...lastExplore.current,
      },
      false,
      "from-page",
    );
  };
  // Where the top navigation is shown, so its clicks segment by the page the user was on.
  const navTrackingPage = resolveNavTrackingPage(page, { templatesPage, standaloneMcp });
  const returnToExplore = () => {
    if (source && fromExplore && nav.restoreWorkspaceSource(source)) return;
    const filters =
      page.motion ||
      page.cinemaLanding ||
      page.modelOverview ||
      page.modelHub ||
      page.specialty ||
      page.scenarioHub ||
      page.scenario ||
      page.studio ||
      page.skills
        ? { community: page.community, medium: page.medium }
        : lastExplore.current;
    navigatePage({ explore: true, templates: false, ...filters });
  };
  const closeSkills = () => {
    skillsReturnFocus.current = skillsTrigger.current;
    returnToExplore();
  };
  const openMcp = (client?: McpClient, example?: string, fromPage = false) => {
    connectionEntry.current = "app_header";
    navigatePage(
      {
        settings: "mcp",
        templates: false,
        mcpExample: example ?? null,
        ...(client && { client, setup: "agent" }),
      },
      false,
      fromPage ? "from-page" : undefined,
    );
  };
  const openPage = (target: "explore" | "mcp" | "agent", client?: McpClient, example?: string) => {
    if (target === "explore") openHome();
    else if (target === "agent") navigatePage({ superAgent: true, templates: false });
    else openMcp(client, example);
  };
  const desktopMenuHandlerRef = useRef<(action: DesktopMenuAction) => void>(() => {});
  desktopMenuHandlerRef.current = (action) => {
    if (action === "open-settings") openShellSettings("general");
    else if (action === "open-about") openShellSettings("about");
    else if (action === "open-help") openShellSettings("help");
    else if (action === "open-agent-runtimes") openShellSettings("local");
    else if (action === "open-mcp-connect") openMcp();
    else if (action === "new-project") navigatePage({ explore: true, templates: false });
    else if (action === "check-updates") {
      void getDesktopHostBridge()?.invoke(HOST_CAPABILITIES.UPDATER, "checkForUpdates");
      openShellSettings("about");
    } else if (action === "export-logs") {
      void exportDesktopDiagnosticBundle().then((result) => {
        if (result.ok) {
          navigationToast.showToast(t("Diagnostic logs exported"), "info", "feedback");
        } else if (!result.canceled) {
          navigationToast.showToast(
            result.error ||
              t("Could not export diagnostics. Use the command line if Studio cannot connect."),
            "error",
            "feedback",
          );
        }
      });
    } else if (action === "report-issue") {
      void openExternalUrl(`${GITHUB_REPOSITORY}/issues`);
    } else if (action === "join-community-feishu") {
      void openExternalUrl(feishu.href);
    } else if (action === "join-community-discord") {
      void openExternalUrl(discord.href);
    } else if (action === "reload-app") {
      navigationToast.showToast(t("Refresh this page in your browser."), "info", "feedback");
    }
  };
  useEffect(() => {
    if (FrameOverlays)
      return subscribeDesktopMenuActions((action) => desktopMenuHandlerRef.current(action));
  }, [FrameOverlays]);
  const visibleSettings = templatesPage || standaloneMcp ? null : settings;
  const showStudioBackToExplore =
    page.studio?.scene.modality === "image" &&
    fromExplore &&
    !sourcePage.community &&
    !sourcePage.medium;
  const openTemplateFromOverlay = (id: string) => {
    if (switchingDisabled) return;
    if (guestMode) {
      void signInAsGuest({ action: "use_template", templateId: id });
      return;
    }
    void (sessionId
      ? workspace.createArtifact(sessionId, id)
      : workspace.startSession(undefined, id));
  };
  const overlaySharedProps = {
    page,
    projectId,
    sessionId,
    locale,
    connectionsOpen,
    templatesPage,
    detailOnly,
    libraryBusy,
    switchingDisabled,
    guestMode,
    onGuestTemplateSignIn: (templateId: string, requestId: string, projectId?: string) =>
      void signInAsGuest({
        action: projectId ? "open_template_project" : "use_template",
        templateId,
        projectId,
        idempotencyKey: requestId,
      }),
    workspaceError: guestMode && workspace.errorSource === "connection" ? "" : workspace.error,
    cardPreview,
    libraryTrigger,
    collectionSkillTrigger,
    navigatePage,
    flushEdits,
    closeStandalonePreview,
    returnToExplore,
    openSkill,
    openScenario: workflowsEnabled ? openScenario : undefined,
    openProject: (id: string) => workspace.open("projects", id),
    openTemplate: openTemplateFromOverlay,
  };
  const sidebar = {
    archives,
    currentId: projectId,
    query: projectQuery,
    setQuery: setProjectQuery,
    openSettings: openShellSettings,
    openTemplates: openMotionTemplates,
    portalContainer: mounted ? applicationRef : undefined,
  };
  const projectNavigation =
    !hostChrome && editorActive && !mobileEditorGate ? { applicationRef, narrow, sidebar } : null;
  const frame = (
    <WorkspaceChromeContext.Provider value={value}>
      <CreativeRouteArrival
        page={page}
        templatesPage={templatesPage}
        hasProject={Boolean(projectId)}
      />
      {standaloneSession && GoogleOneTap && (
        <GoogleOneTap
          bfBannerVisible={bfBannerVisible}
          hostChrome={hostChrome}
          showToast={navigationToast.showToast}
          dismissToast={navigationToast.dismissToast}
        />
      )}
      <StudioToastViewport {...navigationToast} />
      <WorkspaceConnectionNotice workspace={workspace} overlays={FrameOverlays} />
      {archives.manager}
      <Dialog.Root
        open={sidebarOpen && narrow && editorActive && !mobileEditorGate}
        onOpenChange={setSidebarOpen}
      >
        <div
          ref={applicationRef}
          className="om-application"
          data-embedded={presentation.embedded}
          data-host-chrome={hostChrome}
          data-has-bf-banner={bfBannerVisible || undefined}
          data-navigation-collapsed={navigationCollapsed}
        >
          {bfBannerVisible && (
            <campaign.BlackFridayTopBanner
              trackingPage={navTrackingPage}
              onClose={banner.close}
              onExpire={banner.expire}
            />
          )}
          <ApplicationHeader
            shellSlots={mounted && !hostChrome}
            portalContainer={mounted ? applicationRef : undefined}
            atExploreHome={page.explore && !page.community && !page.medium && !connectionsOpen}
            specialty={page.specialty}
            onChooseStudio={chooseStudio}
            openSettings={openShellSettings}
            onBrandKit={brandKitEnabled ? () => openSettings("brand-kit") : undefined}
            openAsset={(assetId, assetVersion) =>
              navigatePage({ assets: true, assetId, assetVersion, templates: false })
            }
            onCommunity={(feed) =>
              navigatePage({ explore: true, community: feed.id, medium: null, templates: false })
            }
            onSkill={openSkill}
            currentPage={currentPage}
            trackingPage={navTrackingPage}
            onOpenPage={openPage}
            settings={visibleSettings}
            destination={templatesPage ? null : page.studio}
            soundTab={templatesPage ? null : (page.soundTab ?? null)}
            motionActive={!templatesPage && (page.motion || editorActive)}
            designActive={designStudioEnabled && !templatesPage && Boolean(page.designScene)}
            cinemaActive={!templatesPage && page.cinemaLanding}
            scenarioActive={
              workflowsEnabled && !templatesPage && !settings
                ? (page.scenario ?? (page.scenarioHub ? "hub" : null))
                : null
            }
            onOpenScenario={workflowsEnabled ? (id, runId) => openScenario(id, runId) : undefined}
            onOpenScenarioHub={workflowsEnabled ? () => openScenarioHub() : undefined}
            onNavigate={openStudio}
            onNavigateSound={openAudioNav}
          />
          {AuthNotice && (
            <AuthNotice
              signedIn={canResume}
              onRetry={workspace.retryConnection}
              onResumePendingDraft={resumePendingDraft}
              pendingRevision={autoResumeRetry}
            />
          )}
          <section className="motion-workspace" data-od-content="" tabIndex={-1}>
            {isRoutePending && (
              <div className="motion-route-progress" role="progressbar" aria-hidden="true" />
            )}
            <Dialog.Portal container={mounted ? applicationRef : undefined}>
              <Dialog.Backdrop className="hf-overlay-backdrop motion-sidebar-backdrop" />
              <Dialog.Popup
                id="om-project-navigation"
                className="motion-sidebar-drawer"
                aria-label={t("Project list")}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <WorkspaceSidebar {...sidebar} close={() => setSidebarOpen(false)} />
              </Dialog.Popup>
            </Dialog.Portal>
            {!narrow && editorRoute && (
              <div
                id="om-project-navigation"
                className="om-project-navigation om-collapsible"
                data-collapsed={!sidebarOpen || navigationCollapsed}
                aria-hidden={!sidebarOpen || navigationCollapsed}
                inert={!sidebarOpen || navigationCollapsed}
              >
                <WorkspaceSidebar {...sidebar} close={() => setSidebarOpen(false)} />
              </div>
            )}
            <div
              className="motion-workspace-content"
              hidden={!desktopEditorVisible}
              aria-hidden={!desktopEditorVisible}
              inert={!desktopEditorVisible}
            >
              {visibleNotice && (
                <ErrorNotice
                  key={noticeKey}
                  message={notice}
                  onDismiss={() => {
                    setDismissedNotice(noticeKey);
                    if (workspaceNotice) workspace.clearError();
                  }}
                />
              )}
              <WorkspaceProjectNavigationContext.Provider value={projectNavigation}>
                {children}
              </WorkspaceProjectNavigationContext.Provider>
            </div>
            {mobileEditorGate && (
              <div className="om-explore-host">
                <MobileEditorDesktopGuide
                  href={location.href}
                  onExplore={openHome}
                  onCopyFeedback={(feedbackMessage, tone) =>
                    navigationToast.showToast(feedbackMessage, tone, "feedback")
                  }
                />
              </div>
            )}
            <RouteViewport
              page={page}
              projectId={projectId}
              source={source}
              fromExplore={Boolean(fromExplore)}
              hostChrome={hostChrome}
              templatesPage={templatesPage}
              connectionsOpen={connectionsOpen}
              lastExplore={lastExplore.current}
              exploreCampaign={exploreCampaign}
              motionEditorDisabled={motionEditorDisabled}
              motionTemplatesOpen={motionTemplatesOpen}
              standaloneMcp={standaloneMcp}
              visibleSettings={visibleSettings}
              showStudioBackToExplore={Boolean(showStudioBackToExplore)}
              selectedCinemaTemplate={selectedCinemaTemplate}
              connectionEntry={connectionEntry.current}
              studioVisit={studioVisit}
              studioDrafts={studioDrafts}
              skillBriefs={skillBriefs}
              libraryTrigger={libraryTrigger}
              openLibrary={value.openLibrary}
              navigatePage={navigatePage}
              openHome={openHome}
              openSettings={openSettings}
              closeSettings={closeSettings}
              openMcp={openMcp}
              openSkill={openSkill}
              closeSkills={closeSkills}
              openStudio={openStudio}
              openStudioFromPage={openStudioFromPage}
              openCinemaTemplate={openCinemaTemplate}
              chooseStudio={chooseStudio}
              openModelFromPage={openModelFromPage}
              openModelHub={openModelHub}
              openScenarioHub={openScenarioHub}
              openScenario={openScenario}
              openMotionEditor={openMotionEditor}
              openMotionProject={(id) => workspace.open("projects", id)}
              returnToExplore={returnToExplore}
              selectAssetRoute={selectAssetRoute}
            />
            <OverlayLayer {...overlaySharedProps} placement="in-workspace" />
          </section>
        </div>
      </Dialog.Root>
      <OverlayLayer {...overlaySharedProps} placement="portal" />
      {standaloneSession && EntitlementHost && <EntitlementHost />}
      {Magi2Modal && (
        <Magi2Modal
          trackingPage={navTrackingPage}
          suppressed={suppressWelcome || page.specialty?.id === "game" || page.superAgent}
        />
      )}
    </WorkspaceChromeContext.Provider>
  );
  return <WorkspaceEditsContext.Provider value={edits}>{frame}</WorkspaceEditsContext.Provider>;
}

export function WorkspaceMenuButton() {
  const { t } = useI18n();
  const { toggleSidebar, sidebarOpen, navigationCollapsed, workspace } = useWorkspaceChrome();
  const visible = sidebarOpen && !navigationCollapsed;
  // Collapsing the docked navigation is a toggle, not a dismiss, so the icon-only
  // control keeps its tooltip in both states like the app-sidebar toggle.
  return (
    <Tooltip label={t(visible ? "Collapse project list" : "Open project list")} wrap>
      <IconButton
        variant="plain"
        className="motion-icon-button motion-workspace-menu"
        onClick={(event) => {
          if (!visible)
            trackStudioClick(
              "header",
              "open_project_drawer",
              workspace.status?.projectId,
              clickMethod(event),
            );
          toggleSidebar();
        }}
        aria-expanded={visible}
        aria-label={t(visible ? "Collapse project list" : "Open project list")}
        icon={<MotionIcon name="sidebar" size={16} />}
      />
    </Tooltip>
  );
}

// @vitest-environment happy-dom
import { cloudProjectArchiveImportInstructions } from "../../../../shared/project-archive";
import { connectServiceBase } from "../../../../shared/motion-service-url";
import { act, useContext } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { declareCloudDisklessMode } from "./cloudRuntime";
import { MotionAppShell } from "./MotionAppShell";
import { StudioHostContext, type StudioHost } from "../StudioHost";

const { glyphs, editor } = vi.hoisted(() => ({
  glyphs: vi.fn<() => Promise<void>>(),
  editor: vi.fn(() => null),
}));
vi.mock("../../../../packages/design-system/react/IconGlyph", () => ({
  preloadIconGlyphs: glyphs,
}));
vi.mock("../MotionStudioHost", () => ({ MotionEditorHost: editor }));

it("defers native WebMCP registration and cancels it when the shell unmounts", async () => {
  const registerTool = vi.fn();
  Object.defineProperty(document, "modelContext", {
    value: { registerTool },
    configurable: true,
  });
  const requestIdle = vi.fn(() => 17);
  const cancelIdle = vi.fn();
  vi.stubGlobal("requestIdleCallback", requestIdle);
  vi.stubGlobal("cancelIdleCallback", cancelIdle);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MotionAppShell>Workspace</MotionAppShell>));
    expect(container.textContent).toBe("Workspace");
    expect(requestIdle).toHaveBeenCalledOnce();
    expect(registerTool).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    Reflect.deleteProperty(document, "modelContext");
    vi.unstubAllGlobals();
  }
  expect(cancelIdle).toHaveBeenCalledWith(17);
});

it("uses and cancels the timer fallback when idle callbacks are unavailable", async () => {
  Object.defineProperty(document, "modelContext", {
    value: { registerTool: vi.fn() },
    configurable: true,
  });
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.useFakeTimers();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MotionAppShell>Workspace</MotionAppShell>));
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    Reflect.deleteProperty(document, "modelContext");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("allows editor warm open without waiting for deferred glyphs that stall or reject", async () => {
  let rejectGlyphs!: (error: Error) => void;
  glyphs.mockReturnValueOnce(
    new Promise<void>((_resolve, reject) => {
      rejectGlyphs = reject;
    }),
  );
  let loader: StudioHost["preloadEditorHost"];
  function Probe() {
    loader = useContext(StudioHostContext)?.preloadEditorHost;
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <MotionAppShell>
          <Probe />
        </MotionAppShell>,
      ),
    );
    expect(loader).toBeDefined();
    await expect(loader?.()).resolves.toEqual({ default: editor });
    expect(glyphs).toHaveBeenCalledOnce();
    rejectGlyphs(new Error("missing optional glyph chunk"));
    await Promise.resolve();
  } finally {
    await act(async () => root.unmount());
  }
});

it.for(["", "/motion/_svc"])(
  "provides the archive import URL to native WebMCP (%s)",
  async (base, { onTestFinished }) => {
    onTestFinished(connectServiceBase(base));
    onTestFinished(declareCloudDisklessMode(true));
    const registerTool = vi.fn();
    Object.defineProperty(document, "modelContext", {
      value: { registerTool },
      configurable: true,
    });
    vi.stubGlobal("requestIdleCallback", undefined);
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(<MotionAppShell>Workspace</MotionAppShell>));
      await vi.waitFor(() => {
        const archive = registerTool.mock.calls.find(
          ([tool]) => tool.name === "openmotion_project_archive",
        );
        expect(archive?.[0].description).toContain(
          cloudProjectArchiveImportInstructions(location.origin + base),
        );
      });
    } finally {
      await act(async () => root.unmount());
      Reflect.deleteProperty(document, "modelContext");
      vi.unstubAllGlobals();
    }
  },
);

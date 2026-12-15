// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { setCachedCloudDisklessMode } from "./runtime/cloudRuntime";
import { resolveWorkspaceRoute } from "./resolveWorkspaceRoute";
import { connectHostRuntime, type PreviewHost } from "./hostRuntime";

const projectId = "11111111-1111-1111-1111-111111111111";
const sessionId = "22222222-2222-2222-2222-222222222222";
const artifactId = "33333333-3333-3333-3333-333333333333";
const artifact = { kind: "motion-project", projectId, id: artifactId, title: "Film" };
const opened = { sessionId, projectId, artifact };
const catalog = {
  activeId: projectId,
  projects: [{ id: projectId }],
  sessions: [{ id: sessionId, activeArtifactId: artifactId, artifacts: [artifact] }],
};
const path = "/motion-api/preview/open?projectId=" + projectId;
const signal = new AbortController().signal;
const fetcher = vi.fn<(path: string, options?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  setCachedCloudDisklessMode(true);
  vi.stubGlobal("fetch", fetcher.mockReset());
});
afterEach(() => {
  vi.unstubAllGlobals();
  setCachedCloudDisklessMode(null);
});

it.each([null, sessionId])(
  "opens an explicit cloud project in one scoped request (session %s)",
  async (session) => {
    fetcher.mockResolvedValue(Response.json(opened));
    await expect(resolveWorkspaceRoute(projectId, session, false, signal)).resolves.toEqual({
      sessionId,
      artifact,
    });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(path, {
      method: "POST",
      signal,
      priority: "high",
    });
  },
);

it.each(["r1", "", null, 17])(
  "supplies only a nonempty string revision from the validated scoped open (%s)",
  async (revision) => {
    fetcher.mockResolvedValue(Response.json({ ...opened, revision }));
    const route = await resolveWorkspaceRoute(projectId, sessionId, false, signal);
    expect(route?.openingHead).toEqual(revision === "r1" ? { projectId, revision } : undefined);
  },
);

it.each([401, 403, 404, 409])(
  "propagates scoped open HTTP %s without retrying through other endpoints",
  async (status) => {
    fetcher.mockResolvedValue(Response.json({ error: "Could not open this project" }, { status }));
    await expect(resolveWorkspaceRoute(projectId, sessionId, false, signal)).rejects.toMatchObject({
      status,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);

it.each([
  { ...opened, sessionId: artifactId },
  { ...opened, projectId: artifactId },
  { ...opened, artifact: { ...artifact, projectId: artifactId } },
  { ...opened, artifact: null },
  {},
])("rejects an inconsistent response from the scoped open", async (receipt) => {
  fetcher.mockResolvedValue(Response.json(receipt));
  await expect(resolveWorkspaceRoute(projectId, sessionId, false, signal)).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("reads identities from an older cloud catalog without opening the preview twice", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ projectId, sessionId }))
    .mockResolvedValueOnce(Response.json(catalog));
  await expect(resolveWorkspaceRoute(projectId, sessionId, false, signal)).resolves.toEqual({
    sessionId,
    artifact,
  });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([path, "/motion-api/projects"]);
});

it("uses the catalog active artifact on a cloud session-only bookmark", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json(catalog))
    .mockResolvedValueOnce(Response.json(opened));
  await expect(resolveWorkspaceRoute(null, sessionId, false, signal)).resolves.toEqual({
    sessionId,
    artifact,
  });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/motion-api/projects", path]);
});

it("discards a late successful scoped response after navigation is superseded", async () => {
  const controller = new AbortController();
  const response = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(response.promise);
  const resolving = resolveWorkspaceRoute(projectId, sessionId, false, controller.signal);
  controller.abort();
  response.resolve(Response.json(opened));
  await expect(resolving).rejects.toMatchObject({ name: "AbortError" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("refuses a project removed from an older cloud catalog during navigation", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ projectId, sessionId }))
    .mockResolvedValueOnce(Response.json({ ...catalog, projects: [] }));
  await expect(resolveWorkspaceRoute(projectId, sessionId, false, signal)).rejects.toThrow(
    "项目不存在",
  );
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([path, "/motion-api/projects"]);
});

const scope = { generation: "login-1", accountId: "user", workspaceId: "workspace" };
const body = { ok: true, ...opened, revision: "r2" };

function mountEditor(overrides = {}, product = true) {
  history.replaceState(null, "", `/motion/editor/${projectId}`);
  const host = {
    getPreviewScope: vi.fn<() => typeof scope | undefined>(() => scope),
    takeVerifiedPreview: vi.fn<NonNullable<PreviewHost["takeVerifiedPreview"]>>(() => ({
      ...scope,
      projectId,
      verifiedAt: Date.now(),
      body,
      ...overrides,
    })),
  };
  fetcher.mockImplementation(async () => Response.json(opened));
  const disconnect = connectHostRuntime(
    { mode: "web", features: { diskless: true } },
    product,
    "/motion",
    host,
  );
  onTestFinished(() => {
    disconnect();
    history.replaceState(null, "", "/");
  });
  fetcher.mockClear();
  return { host, disconnect };
}

it("uses a mounted editor verification once and preserves its opening revision", async () => {
  const { host } = mountEditor();
  await expect(resolveWorkspaceRoute(projectId, null, false, signal)).resolves.toEqual({
    sessionId,
    artifact,
    openingHead: { projectId, revision: "r2" },
  });
  expect(fetcher).not.toHaveBeenCalled();
  await resolveWorkspaceRoute(projectId, null, false, signal);
  expect(host.takeVerifiedPreview).toHaveBeenCalledExactlyOnceWith(projectId);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    path,
    expect.objectContaining({ method: "POST" }),
  );
});

it.each([
  ["project", { projectId: artifactId }],
  ["response project", { body: { ...body, projectId: artifactId } }],
  ["artifact", { body: { ...body, artifact: { ...artifact, projectId: artifactId } } }],
  ["session", { body: { ...body, sessionId: artifactId } }],
  ["unconfirmed open", { body: { ...body, ok: false } }],
  ["generation", { generation: "login-2" }],
  ["account", { accountId: "other" }],
  ["workspace", { workspaceId: "other" }],
  ["expired timestamp", { verifiedAt: Date.now() - 5000 }],
  ["future timestamp", { verifiedAt: Date.now() + 60000 }],
  ["invalid timestamp", { verifiedAt: NaN }],
] as const)("requests a new preview on a mismatched %s", async (_, overrides) => {
  mountEditor(overrides);
  await expect(resolveWorkspaceRoute(projectId, sessionId, false, signal)).resolves.toEqual({
    sessionId,
    artifact,
  });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    path,
    expect.objectContaining({ method: "POST" }),
  );
});

it.each(["signed out", "unmounted", "standalone", "host error", "miss", "legacy host"])(
  "opens normally when the host verification is unavailable (%s)",
  async (reason) => {
    const { host, disconnect } = mountEditor({}, reason !== "standalone");
    if (reason === "signed out") host.getPreviewScope.mockReturnValue(undefined);
    if (reason === "unmounted") disconnect();
    if (reason === "host error")
      host.takeVerifiedPreview.mockImplementation(() => {
        throw new Error("disconnected");
      });
    if (reason === "miss") host.takeVerifiedPreview.mockReturnValue(undefined);
    if (reason === "legacy host") Reflect.deleteProperty(host, "takeVerifiedPreview");
    await resolveWorkspaceRoute(projectId, null, false, signal);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      path,
      expect.objectContaining({ method: "POST" }),
    );
    if (reason === "standalone" || reason === "unmounted")
      expect(host.takeVerifiedPreview).not.toHaveBeenCalled();
  },
);

it("discards the initial verification when another project opens first", async () => {
  const { host } = mountEditor();
  fetcher.mockResolvedValueOnce(Response.json({}, { status: 403 }));
  await expect(resolveWorkspaceRoute(artifactId, null, false, signal)).rejects.toMatchObject({
    status: 403,
  });
  await resolveWorkspaceRoute(projectId, null, false, signal);
  expect(host.takeVerifiedPreview).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    path.replace(projectId, artifactId),
    path,
  ]);
});

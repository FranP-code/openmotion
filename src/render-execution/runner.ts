import { serverEnv } from "../infra/process-env.ts";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { cp, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  pluginRoot,
  resolveTemplateDefaultFps,
  runHyperframesIsolated,
  snapshotExportExpectationIsolated,
} from "../../hyperframes.ts";
import { isTextProjectPath, projectPath } from "../../shared/project-validation.ts";
import {
  applyRenderSettingsToExpectation,
  buildRenderExportArgs,
  defaultRenderCompositionThumbnail,
  extractValidFpsSetting,
  resolveRenderCaptureTuning,
} from "../workers/render-operations.ts";
import {
  buildRenderSubprocessEnv,
  injectStudioRenderParityIntoHydratedDir,
} from "../workers/render-env.ts";
import { bakeVirtualCompositionsWithChromium } from "../workers/filmstrip-renderer.ts";
import type { ExecutionManifest } from "./contract.ts";
import type { ExecutionCompletion } from "./results.ts";
import { ISOLATED_BROWSER_PATH } from "./browser-preflight.ts";

export interface LocalOperationResult {
  files: ReadonlyMap<number, string>;
  yielded: boolean;
  log?: string;
  expectation?: ExecutionCompletion["expectation"];
  verifications?: ExecutionCompletion["verifications"];
}

export interface LocalOperationInput {
  manifest: ExecutionManifest;
  inputRoot: string;
  workRoot: string;
  outputRoot: string;
  signal: AbortSignal;
  onLine: (line: string) => void;
  shouldYield: () => boolean;
}

async function writableCopy(source: string, target: string): Promise<void> {
  await cp(source, target, { recursive: true, force: false, errorOnExist: true, mode: 0 });
  // The incoming tree is sealed and has no symlinks. Keep it immutable; only modify this separate copy.
  const { chmod } = await import("node:fs/promises");
  for (const entry of await readdir(target, { recursive: true, withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isFile())
      throw new Error("Render snapshot copy contains non-regular entry");
    await chmod(path.join(entry.parentPath, entry.name), entry.isDirectory() ? 0o700 : 0o600);
  }
  await chmod(target, 0o700);
}

async function withLocalGsap<T>(workRoot: string, run: (base: string) => Promise<T>): Promise<T> {
  const gsapDir = path.join(pluginRoot, "node_modules/gsap/dist");
  const names = new Set(await readdir(gsapDir));
  const version = JSON.parse(
    await readFile(path.join(pluginRoot, "node_modules/gsap/package.json"), "utf8"),
  ).version;
  const prefix = `/gsap@${version}/dist/`;
  const server = createServer(async (req, res) => {
    try {
      const route = req.url ?? "";
      const name = route.startsWith(prefix) ? route.slice(prefix.length) : "";
      if (
        req.method !== "GET" ||
        !names.has(name) ||
        path.basename(name) !== name ||
        !name.endsWith(".js")
      ) {
        res.writeHead(404);
        res.end();
        return;
      }
      const bytes = await readFile(path.join(gsapDir, name));
      res.writeHead(200, {
        "Content-Type": "text/javascript",
        "Access-Control-Allow-Origin": "*",
        "Content-Length": bytes.length,
      });
      res.end(bytes);
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    // Only the pinned bundled GSAP version is localized; other URLs are never fetched by the broker.
    for (const entry of await readdir(workRoot, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !isTextProjectPath(entry.name)) continue;
      const file = path.join(entry.parentPath, entry.name);
      if ((await stat(file)).size > 16 * 1024 * 1024) continue;
      const before = await readFile(file, "utf8");
      const after = before.replaceAll(`https://cdn.jsdelivr.net/npm${prefix}`, base + prefix);
      if (after !== before) await writeFile(file, after);
    }
    return await run(base);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function renderFilmstrip(input: LocalOperationInput): Promise<LocalOperationResult> {
  const op = input.manifest.operation;
  if (op.kind !== "filmstrip") throw new Error("Unexpected filmstrip operation");
  const text = new Map<string, string>();
  const files = input.manifest.files.map((file) => ({
    path: file.path,
    sizeBytes: file.bytes,
    sha256: file.sha256,
    mimeType: file.mimeType,
    blobScope: "catalog" as const,
    isText: isTextProjectPath(file.path),
    updatedAt: new Date(0),
    metadata: null,
  }));
  const byPath = new Map(files.map((file) => [file.path, file]));
  for (const file of files) {
    if (file.isText)
      text.set(file.path, await readFile(path.join(input.inputRoot, file.path), "utf8"));
  }
  const result = await bakeVirtualCompositionsWithChromium({
    server: {
      projectId: "isolated-catalog",
      revision: input.manifest.inputIdentity,
      files,
      textContents: text,
      async resolveAsset(rel) {
        const file = byPath.get(projectPath(rel, true));
        return file
          ? {
              bytes: await readFile(path.join(input.inputRoot, file.path)),
              mimeType: file.mimeType,
            }
          : null;
      },
      repoRoot: pluginRoot,
    },
    targetCompositions: op.compositionPaths,
    secureBrowser: true,
    executablePath: ISOLATED_BROWSER_PATH,
    tmpBaseDir: input.workRoot,
    shouldYield: () => input.signal.aborted || input.shouldYield(),
  });
  const outputs = new Map<number, string>();
  for (let slot = 0; slot < op.compositionPaths.length; slot++) {
    const outcome = result.results.get(op.compositionPaths[slot]!);
    if (!outcome?.ok) continue;
    const file = path.join(input.outputRoot, `slot-${slot}.jpeg`);
    await writeFile(file, outcome.sprite.jpeg, { flag: "wx", mode: 0o600 });
    outputs.set(slot, file);
  }
  return { files: outputs, yielded: result.yielded };
}

export async function executeRunnerOperation(
  input: LocalOperationInput,
): Promise<LocalOperationResult> {
  const { manifest, signal } = input;
  const op = manifest.operation;
  signal.throwIfAborted();
  await mkdir(input.workRoot, { recursive: true, mode: 0o700 });
  if (op.kind === "filmstrip") return renderFilmstrip(input);
  if (op.kind === "verify") throw new Error("Verifier operation sent to runner");
  const projectDir = path.join(input.workRoot, "project");
  await writableCopy(input.inputRoot, projectDir);
  await injectStudioRenderParityIntoHydratedDir(projectDir, op.compositionPath);
  const home = path.join(input.workRoot, "home");
  const tmp = path.join(input.workRoot, "tmp");
  await Promise.all([mkdir(home, { mode: 0o700 }), mkdir(tmp, { mode: 0o700 })]);
  const env = buildRenderSubprocessEnv({
    ephemeralHomeDir: home,
    ephemeralTmpDir: tmp,
    sourceEnv:
      op.kind === "expectation"
        ? { PATH: serverEnv.path() }
        : {
            ...serverEnv.all(),
            HYPERFRAMES_BROWSER_PATH: ISOLATED_BROWSER_PATH,
            PRODUCER_HEADLESS_SHELL_PATH: ISOLATED_BROWSER_PATH,
          },
  });
  if (op.kind === "expectation") {
    const base = await snapshotExportExpectationIsolated(
      pluginRoot,
      projectDir,
      op.compositionPath,
      {
        env,
        timeoutMs: 60_000,
        signal,
      },
    );
    return {
      files: new Map(),
      yielded: false,
      expectation: applyRenderSettingsToExpectation(base, op.settings),
    };
  }

  return withLocalGsap(projectDir, async (gsapBase) => {
    env.HYPERFRAMES_GSAP_BASE_URL = gsapBase;
    if (op.kind === "thumbnail") {
      const outputPngPath = path.join(input.outputRoot, "slot-0.png");
      await defaultRenderCompositionThumbnail({
        runtimeRoot: pluginRoot,
        projectDir,
        compositionPath: op.compositionPath,
        outputPngPath,
        timeSec: op.timeSec,
        width: op.width,
        height: op.height,
        env,
        signal,
      });
      return { files: new Map([[0, outputPngPath]]), yielded: false };
    }
    let settings = { ...op.settings };
    if (op.compositionPath !== "index.html" && !extractValidFpsSetting(settings)) {
      // fail-open: a template without a readable default keeps the requested settings.
      const fps = await resolveTemplateDefaultFps(pluginRoot, projectDir, op.compositionPath).catch(
        () => undefined,
      );
      if (fps) settings = { ...settings, fps };
    }
    const output = path.join(input.outputRoot, `slot-0.${op.format}`);
    const tuning = resolveRenderCaptureTuning({ concurrency: 1 });
    const args = buildRenderExportArgs({
      compositionPath: op.compositionPath,
      outputFilePath: output,
      format: op.format,
      settings,
      workers: tuning.workers,
      disableLowMemoryMode: tuning.disableLowMemoryMode,
      disableBrowserGpu: true,
    });
    const result = await runHyperframesIsolated(pluginRoot, projectDir, args, {
      env,
      timeoutMs: Math.min(25 * 60_000, Math.max(1, manifest.deadlineMs - Date.now())),
      signal,
      onStdoutLine: input.onLine,
    });
    if (result.code !== 0) throw new Error("Isolated Hyperframes render failed");
    return {
      files: new Map([[0, output]]),
      yielded: false,
      log: result.stdout + "\n" + result.stderr,
    };
  });
}

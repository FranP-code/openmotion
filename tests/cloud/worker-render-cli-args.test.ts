import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildRenderExportArgs,
  buildThumbnailSnapshotArgs,
  parseCgroupCpuLimit,
  parseCgroupMemoryLimitMb,
  parseRenderProgressLine,
  resolveRenderCaptureTuning,
} from "../../src/workers/render-export.ts";

describe("worker-render: CLI Argument Builders (hyperframes@0.9.7 snapshot & render settings)", () => {
  it("builds valid hyperframes@0.9.7 snapshot args for composition thumbnails (never --format png or --start/--end)", () => {
    const rootArgs = buildThumbnailSnapshotArgs({ framesDir: "/tmp/frames", timeSec: 2.5 });
    assert.deepEqual(rootArgs, [
      "snapshot",
      ".",
      "--output",
      "/tmp/frames",
      "--at",
      "2.5",
      "--no-end",
      "--json",
    ]);
    assert.equal(rootArgs.includes("--format"), false);
    assert.equal(rootArgs.includes("--start"), false);
    assert.equal(rootArgs.includes("--end"), false);

    const subCompArgs = buildThumbnailSnapshotArgs({
      framesDir: "/tmp/frames",
      timeSec: 0,
      compositionId: "intro-scene",
    });
    assert.deepEqual(subCompArgs, [
      "snapshot",
      ".",
      "--output",
      "/tmp/frames",
      "--composition",
      "intro-scene",
      "--frames",
      "1",
      "--no-end",
      "--json",
    ]);
  });

  it("forwards allowlisted payload.settings and capture tuning flags onto hyperframes render CLI args without --json", () => {
    const mp4Args = buildRenderExportArgs({
      compositionPath: "compositions/hero.html",
      outputFilePath: "/tmp/out/final.mp4",
      format: "mp4",
      settings: {
        fps: 60,
        quality: "delivery",
        resolution: "1080p",
        crf: 18,
        variables: { title: "Hello" },
        ignoredUnsafeFlag: "--evil",
      },
      workers: 2,
      disableLowMemoryMode: true,
      disableBrowserGpu: true,
    });
    assert.deepEqual(mp4Args, [
      "render",
      ".",
      "--composition",
      "compositions/hero.html",
      "--output",
      "/tmp/out/final.mp4",
      "--format",
      "mp4",
      "--fps",
      "60",
      "--quality",
      "delivery",
      "--resolution",
      "1080p",
      "--crf",
      "18",
      "--variables",
      '{"title":"Hello"}',
      "--workers",
      "2",
      "--no-low-memory-mode",
      "--no-browser-gpu",
    ]);
    assert.equal(mp4Args.includes("--json"), false);

    const gifArgs = buildRenderExportArgs({
      compositionPath: "index.html",
      outputFilePath: "/tmp/out/loop.gif",
      format: "gif",
      settings: { fps: "24000/1001", gifLoop: 0, videoBitrate: "8M" },
    });
    assert.deepEqual(gifArgs, [
      "render",
      ".",
      "--output",
      "/tmp/out/loop.gif",
      "--format",
      "gif",
      "--fps",
      "24000/1001",
      "--video-bitrate",
      "8M",
      "--gif-loop",
      "0",
    ]);
    assert.equal(gifArgs.includes("--json"), false);
  });

  it("parses hyperframes @hf-progress lines, ANSI progress bars, and legacy JSON progress lines cleanly", () => {
    assert.deepEqual(
      parseRenderProgressLine('@hf-progress {"code":"start_browsers","done":1,"total":3,"pct":1}'),
      { progress: 1, stage: "Starting browsers (1/3 ready)" },
    );
    assert.deepEqual(
      parseRenderProgressLine(
        '@hf-progress {"code":"extract_video","done":20,"total":100,"pct":12}',
      ),
      { progress: 12, stage: "Extracting video frames" },
    );
    assert.deepEqual(
      parseRenderProgressLine('@hf-progress {"code":"capture","done":126,"total":300,"pct":42}'),
      { progress: 42, stage: "Capturing frame 126/300" },
    );
    assert.deepEqual(
      parseRenderProgressLine('@hf-progress {"code":"encode","done":210,"total":300,"pct":78}'),
      { progress: 78, stage: "Encoding frame 210/300" },
    );
    assert.deepEqual(
      parseRenderProgressLine('@hf-progress {"code":"assemble","done":5,"total":10,"pct":95}'),
      { progress: 95, stage: "Assembling final video" },
    );
    assert.deepEqual(
      parseRenderProgressLine(
        "\x1b[36m█████░░░░░░░░░░░░░░░░░░░░\x1b[0m  \x1b[1m20%\x1b[0m  \x1b[2mCompiling composition\x1b[0m",
      ),
      { progress: 20, stage: "Compiling composition" },
    );
    assert.deepEqual(
      parseRenderProgressLine(
        "  ████████████░░░░░░░░░░░░░  50%  Capturing frame 150/300 (2 workers)",
      ),
      { progress: 50, stage: "Capturing frame 150/300 (2 workers)" },
    );
    assert.deepEqual(parseRenderProgressLine('{"progress":0.5,"stage":"capturing"}'), {
      progress: 50,
      stage: "capturing",
    });
    assert.deepEqual(parseRenderProgressLine('{"percent":65}'), { progress: 65, stage: undefined });
    assert.equal(parseRenderProgressLine("Render complete in 12.3s"), null);
    assert.equal(parseRenderProgressLine("@hf-progress not-json"), null);
  });

  it("sizes parallel capture workers safely from cgroup CPU/memory budgets and respects explicit overrides", () => {
    assert.equal(parseCgroupCpuLimit("400000 100000\n", null, null), 4);
    assert.equal(parseCgroupCpuLimit("50000 100000\n", null, null), 0.5);
    assert.equal(parseCgroupCpuLimit("max 100000\n", null, null), null);
    assert.equal(parseCgroupCpuLimit(null, "200000\n", "100000\n"), 2);
    assert.equal(parseCgroupMemoryLimitMb("4294967296\n", null), 4096);
    assert.equal(parseCgroupMemoryLimitMb("max\n", null), null);
    assert.equal(parseCgroupMemoryLimitMb(null, "9223372036854771712\n"), null);

    // Sub-1-core cgroup quota keeps accurate cpuLimit while clamping workers to 1.
    const fractionalCpu = resolveRenderCaptureTuning({
      cpuLimit: 0.5,
      memoryLimitMb: 4096,
      sourceEnv: {},
    });
    assert.equal(fractionalCpu.cpuLimit, 0.5);
    assert.equal(fractionalCpu.workers, 1);
    assert.equal(fractionalCpu.disableLowMemoryMode, false);

    // Default 2 GiB local Compose container stays at 1 worker with low-memory mode intact.
    assert.deepEqual(
      resolveRenderCaptureTuning({ cpuLimit: 4, memoryLimitMb: 2048, sourceEnv: {} }),
      {
        workers: 1,
        disableLowMemoryMode: false,
        disableBrowserGpu: true,
        cpuLimit: 4,
        memoryLimitMb: 2048,
        source: "auto",
      },
    );

    // 4 CPU / 4 GiB pod runs 2 parallel capture workers and disables low-memory 1-worker pin.
    assert.deepEqual(
      resolveRenderCaptureTuning({ cpuLimit: 4, memoryLimitMb: 4096, sourceEnv: {} }),
      {
        workers: 2,
        disableLowMemoryMode: true,
        disableBrowserGpu: true,
        cpuLimit: 4,
        memoryLimitMb: 4096,
        source: "auto",
      },
    );

    // 4 CPU / 8 GiB K8s manifest runs 3 parallel capture workers.
    assert.deepEqual(
      resolveRenderCaptureTuning({ cpuLimit: 4, memoryLimitMb: 8192, sourceEnv: {} }),
      {
        workers: 3,
        disableLowMemoryMode: true,
        disableBrowserGpu: true,
        cpuLimit: 4,
        memoryLimitMb: 8192,
        source: "auto",
      },
    );

    // Concurrent render jobs divide effective memory/CPU budget per job.
    assert.equal(
      resolveRenderCaptureTuning({
        cpuLimit: 4,
        memoryLimitMb: 4096,
        concurrency: 2,
        sourceEnv: {},
      }).workers,
      1,
    );

    // Explicit env/config override wins over auto sizing.
    assert.deepEqual(
      resolveRenderCaptureTuning({
        cpuLimit: 2,
        memoryLimitMb: 2048,
        sourceEnv: { RENDER_CAPTURE_WORKERS: "3", PRODUCER_BROWSER_GPU_MODE: "hardware" },
      }),
      {
        workers: 3,
        disableLowMemoryMode: true,
        disableBrowserGpu: false,
        cpuLimit: 2,
        memoryLimitMb: 2048,
        source: "env",
      },
    );
  });
});

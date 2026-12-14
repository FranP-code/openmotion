import { serverEnv } from "../infra/process-env.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
import { attemptIdSchema, roleSchema } from "../render-execution/contract.ts";
import { parseGateTargets } from "../render-execution/network-gate.ts";
import { serveGuest } from "../render-execution/guest.ts";
import { reportGuestHealthFailure, runGuestHealthStage } from "../render-execution/guest-health.ts";
import { FORBIDDEN_RENDER_ENV_PATTERNS } from "../workers/render-env.ts";
import type { LocalOperationInput, LocalOperationResult } from "../render-execution/runner.ts";

async function main(): Promise<void> {
  const role = await runGuestHealthStage("env-check", () => {
    const parsed = roleSchema.parse(serverEnv.renderRole());
    for (const key of serverEnv.names()) {
      if (FORBIDDEN_RENDER_ENV_PATTERNS.some((pattern) => pattern.test(key))) {
        throw new Error("Unexpected sensitive environment on render guest");
      }
    }
    return parsed;
  });
  const preflight = async (signal: AbortSignal) => {
    if (role === "runner") {
      await runGuestHealthStage("chromium-sandbox", async () => {
        const { verifyBrowserSandbox } = await import("../render-execution/browser-preflight.ts");
        await verifyBrowserSandbox(signal);
      });
    }
    if (role === "runner" || role === "verifier") {
      await Promise.all(
        (["ffmpeg", "ffprobe"] as const).map((binary) =>
          runGuestHealthStage(binary, () =>
            promisify(execFile)(`/usr/bin/${binary}`, ["-version"], {
              timeout: 5000,
              signal,
              maxBuffer: 64 * 1024,
            }),
          ),
        ),
      );
    }
  };
  if (serverEnv.renderHealthProbe() === "1") {
    if (role === "expectation")
      await runGuestHealthStage(
        "expectation-import",
        () => import("../render-execution/runner.ts"),
      );
    await preflight(AbortSignal.timeout(30_000));
    console.log(JSON.stringify({ version: 1, role, ready: true }));
    return;
  }
  const operation = async (input: LocalOperationInput): Promise<LocalOperationResult> => {
    if (role !== "verifier") {
      const { executeRunnerOperation } = await import("../render-execution/runner.ts");
      return executeRunnerOperation(input);
    }
    if (input.manifest.operation.kind !== "verify")
      throw new Error("Unexpected verifier operation");
    const { verifyArtifactSlot } = await import("../render-execution/verifier.ts");
    const verifications = [];
    for (const slot of input.manifest.operation.slots) {
      try {
        verifications.push(await verifyArtifactSlot(input.inputRoot, slot, input.signal));
      } catch {
        input.signal.throwIfAborted();
        verifications.push({
          slot: slot.slot,
          sha256: slot.sha256,
          bytes: slot.bytes,
          passed: false,
        });
      }
    }
    return { files: new Map(), yielded: false, verifications };
  };
  await serveGuest({
    role,
    attempt: attemptIdSchema.parse(serverEnv.renderAttemptId()),
    deadlineMs: Number(serverEnv.renderDeadlineUnixMs()),
    brokerCert: serverEnv.renderClientCertPem() ?? "",
    inputIdentity: serverEnv.renderInputIdentity() ?? "",
    gateTargets: parseGateTargets(JSON.parse(serverEnv.renderGateTargets() ?? "null")),
    operation,
    preflight,
  });
}
main().catch(async (error) => {
  process.exitCode = 1;
  // No raw guest inputs, env values, key material or native parser output in platform logs.
  if (serverEnv.renderHealthProbe() === "1") {
    await reportGuestHealthFailure(
      error,
      serverEnv.renderRole(),
      (record) => console.error(record),
      (record) => writeFile("/dev/termination-log", record),
    );
  } else {
    console.error("Render guest failed closed");
  }
});

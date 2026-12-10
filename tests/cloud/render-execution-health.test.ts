import assert from "node:assert/strict";
import { test } from "node:test";
import {
  guestHealthFailureRecord,
  reportGuestHealthFailure,
  runGuestHealthStage,
  type GuestHealthStage,
} from "../../src/render-execution/guest-health.ts";

test("health stage failures expose only fixed stage and error classifications", async () => {
  const stages: GuestHealthStage[] = [
    "env-check",
    "chromium-sandbox",
    "oopif",
    "ffmpeg",
    "ffprobe",
    "expectation-import",
  ];
  for (const stage of stages) {
    const detail = "private diagnostic fixture text";
    const error = Object.assign(new Error(detail), {
      code: detail,
      name: detail,
      path: detail,
      stderr: detail,
    });
    await assert.rejects(
      runGuestHealthStage(stage, () => {
        throw error;
      }),
      (failure) => {
        const record = guestHealthFailureRecord(failure, "runner");
        assert.deepEqual(record, {
          version: 1,
          role: "runner",
          ready: false,
          stage,
          errorClass: "Error",
        });
        assert.ok(!JSON.stringify(record).includes(detail));
        return true;
      },
    );
  }
});

test("the outer Chromium check preserves the specific OOPIF failure and succeeds unchanged", async () => {
  await assert.rejects(
    runGuestHealthStage("chromium-sandbox", () =>
      runGuestHealthStage("oopif", async () => {
        throw new DOMException("private fixture", "TimeoutError");
      }),
    ),
    (failure) => {
      assert.deepEqual(guestHealthFailureRecord(failure, "runner"), {
        version: 1,
        role: "runner",
        ready: false,
        stage: "oopif",
        errorClass: "TimeoutError",
      });
      return true;
    },
  );
  assert.equal(await runGuestHealthStage("chromium-sandbox", async () => "ready"), "ready");
});

test("health failure writes the same safe record to logs and the termination message", async () => {
  let log = "";
  let termination = "";
  const failure = await runGuestHealthStage("ffprobe", () => {
    throw Object.assign(new Error("private fixture path and output"), { code: "ENOENT" });
  }).catch((error) => error);
  await reportGuestHealthFailure(
    failure,
    "runner",
    (line) => {
      log = line;
    },
    async (line) => {
      termination = line;
    },
  );
  assert.equal(termination, log + "\n");
  assert.deepEqual(JSON.parse(log), {
    version: 1,
    role: "runner",
    ready: false,
    stage: "ffprobe",
    errorClass: "ENOENT",
  });
});

test("an unknown role or unclassified failure is redacted even when the termination mount is unavailable", async () => {
  let log = "";
  await reportGuestHealthFailure(
    "private fixture detail",
    "private fixture role",
    (line) => {
      log = line;
    },
    async () => {
      throw new Error("private fixture termination error");
    },
  );
  assert.deepEqual(JSON.parse(log), {
    version: 1,
    role: "unknown",
    ready: false,
    stage: "health-probe",
    errorClass: "Unknown",
  });
});

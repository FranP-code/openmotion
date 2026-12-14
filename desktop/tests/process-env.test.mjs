import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const module = fileURLToPath(new URL("../src/process-env.ts", import.meta.url));

function releaseChannel(env) {
  const source = `import(${JSON.stringify(module)}).then(({ desktopEnv }) => {
    const before = desktopEnv.releaseChannel() ?? null;
    globalThis.process.env.MOTION_DESKTOP_CHANNEL = "later";
    console.log(JSON.stringify({ before, after: desktopEnv.releaseChannel() }));
  });`;
  return JSON.parse(
    execFileSync(process.execPath, ["--experimental-strip-types", "-e", source], {
      env,
      encoding: "utf8",
    }),
  );
}

test("reads the desktop release channel unset, empty and set at call time", () => {
  assert.deepEqual(releaseChannel({}), { before: null, after: "later" });
  assert.deepEqual(releaseChannel({ MOTION_DESKTOP_CHANNEL: "" }), { before: "", after: "later" });
  assert.deepEqual(releaseChannel({ MOTION_DESKTOP_CHANNEL: "beta" }), {
    before: "beta",
    after: "later",
  });
});

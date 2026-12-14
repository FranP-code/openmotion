import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { serverEnv } from "../../src/infra/process-env.ts";

const members = {
  path: "PATH",
  kubernetesServiceHost: "KUBERNETES_SERVICE_HOST",
  kubernetesServicePortHttps: "KUBERNETES_SERVICE_PORT_HTTPS",
  renderRole: "R1_ROLE",
  renderHealthProbe: "R1_HEALTH_PROBE",
  renderAttemptId: "R1_ATTEMPT_ID",
  renderDeadlineUnixMs: "R1_DEADLINE_UNIX_MS",
  renderClientCertPem: "R1_CLIENT_CERT_PEM",
  renderInputIdentity: "R1_INPUT_IDENTITY",
  renderGateTargets: "R1_GATE_TARGETS",
} as const;

function readInChild(module: string, registry: string, env: Record<string, string>) {
  const source = `import(${JSON.stringify(module)}).then((loaded) => {
    const registry = loaded[${JSON.stringify(registry)}];
    const values = Object.fromEntries(
      Object.entries(registry).map(([name, read]) => [name, read() ?? null]),
    );
    console.log(JSON.stringify(values));
  });`;
  return JSON.parse(
    execFileSync(process.execPath, ["--experimental-strip-types", "-e", source], {
      env,
      encoding: "utf8",
    }),
  );
}

const serverModule = fileURLToPath(new URL("../../src/infra/process-env.ts", import.meta.url));
const scriptModule = fileURLToPath(new URL("../../scripts/lib/process-env.mjs", import.meta.url));

it("returns unset server variables as undefined and keeps empty strings", () => {
  const empty = Object.fromEntries(Object.values(members).map((name) => [name, ""]));
  const unset = readInChild(serverModule, "serverEnv", {});
  const blank = readInChild(serverModule, "serverEnv", empty);
  for (const member of Object.keys(members)) {
    assert.equal(unset[member], null, member);
    assert.equal(blank[member], "", member);
  }
  for (const name of Object.values(members)) assert.ok(blank.names.includes(name), name);
});

it("returns each server variable from its own name", () => {
  const env = Object.fromEntries(Object.values(members).map((name) => [name, `value-${name}`]));
  const values = readInChild(serverModule, "serverEnv", env);
  for (const [member, name] of Object.entries(members)) {
    assert.equal(values[member], `value-${name}`);
    assert.equal(values.all[name], `value-${name}`);
  }
});

it("reads the server environment at call time", () => {
  const live = serverEnv.all();
  const previous = live.R1_INPUT_IDENTITY;
  try {
    live.R1_INPUT_IDENTITY = "first";
    assert.equal(serverEnv.renderInputIdentity(), "first");
    live.R1_INPUT_IDENTITY = "";
    assert.equal(serverEnv.renderInputIdentity(), "");
    delete live.R1_INPUT_IDENTITY;
    assert.equal(serverEnv.renderInputIdentity(), undefined);
    assert.ok(!serverEnv.names().includes("R1_INPUT_IDENTITY"));
  } finally {
    if (previous === undefined) delete live.R1_INPUT_IDENTITY;
    else live.R1_INPUT_IDENTITY = previous;
  }
});

it("reads the script step summary path unset, empty and set", () => {
  assert.equal(readInChild(scriptModule, "scriptEnv", {}).githubStepSummary, null);
  assert.equal(
    readInChild(scriptModule, "scriptEnv", { GITHUB_STEP_SUMMARY: "" }).githubStepSummary,
    "",
  );
  assert.equal(
    readInChild(scriptModule, "scriptEnv", { GITHUB_STEP_SUMMARY: "/tmp/summary.md" })
      .githubStepSummary,
    "/tmp/summary.md",
  );
});

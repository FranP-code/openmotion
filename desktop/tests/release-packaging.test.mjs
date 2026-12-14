import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopRoot, "..");

test("desktop/electron-builder.yml defines thin-shell packaging, openmotion protocol, generic publish, and no Linux/app-server", () => {
  const builderYml = readFileSync(path.join(desktopRoot, "electron-builder.yml"), "utf8");

  assert.match(builderYml, /^appId:\s*io\.nexu\.openmotion\.desktop$/m);
  assert.match(builderYml, /^productName:\s*OpenDesign$/m);

  // Thin shell: no bundled app-server; mac extraResources is strictly limited to compiled Assets.car icon catalog.
  assert.equal(builderYml.includes("app-server"), false);
  assert.match(builderYml, /CFBundleIconName:\s*AppIcon/);
  assert.match(builderYml, /-\s*Assets\.car\b/);
  assert.match(builderYml, /afterPack:\s*scripts\/after-pack\.cjs/);

  // Protocol registration for openmotion://.
  assert.match(builderYml, /^protocols:\s*$/m);
  assert.match(builderYml, /name:\s*OpenDesign/);
  assert.match(builderYml, /-\s*openmotion\b/);

  // macOS notarization and dmg/zip targets (arch selected per CLI job: --arm64 or --x64).
  assert.match(builderYml, /^mac:\s*$/m);
  assert.match(builderYml, /^\s+notarize:\s*true$/m);
  assert.match(builderYml, /target:\s*dmg/);
  assert.match(builderYml, /target:\s*zip/);
  const macBlockMatch = builderYml.match(/^mac:\n([\s\S]*?)^\S/m);
  assert.ok(macBlockMatch, "Expected mac section in electron-builder.yml");
  assert.equal(
    macBlockMatch[1].includes("arch:"),
    false,
    "mac target must inherit single --arm64 / --x64 CLI arch flag instead of forcing multi-arch on one runner",
  );

  // Windows nsis + portable x64 targets only.
  assert.match(builderYml, /^win:\s*$/m);
  assert.match(builderYml, /target:\s*nsis/);
  assert.match(builderYml, /target:\s*portable/);
  const winBlockMatch = builderYml.match(/^win:\n([\s\S]*?)^\S/m);
  assert.ok(winBlockMatch, "Expected win section in electron-builder.yml");
  assert.equal(winBlockMatch[1].includes("arm64"), false, "Windows first package targets x64 only");

  // No Linux packaging target.
  assert.equal(/^linux:/m.test(builderYml), false);
  assert.equal(builderYml.includes("AppImage"), false);

  // Generic object-storage publish configuration (no GitHub provider).
  assert.match(builderYml, /^publish:\s*$/m);
  assert.match(builderYml, /provider:\s*generic/);
  assert.match(
    builderYml,
    /url:\s*https:\/\/releases\.open-design\.ai\/open-motion\/desktop\/stable/,
  );
  assert.equal(builderYml.includes("provider: github"), false);
});

test("desktop/package.json pins Electron 45.4.1 with per-arch thin-shell scripts and build.mjs copies retry.html", () => {
  const pkg = JSON.parse(readFileSync(path.join(desktopRoot, "package.json"), "utf8"));

  assert.equal(pkg.devDependencies.electron, "45.4.1");
  assert.equal(typeof pkg.scripts["pack:mac:arm64"], "string");
  assert.equal(typeof pkg.scripts["pack:mac:x64"], "string");
  assert.equal(typeof pkg.scripts["pack:win:x64"], "string");
  assert.equal(typeof pkg.scripts["pack:dir"], "string");
  assert.equal(typeof pkg.scripts["pack:mac:local"], "string");
  assert.equal(pkg.scripts["pack:linux"], undefined);

  for (const key of [
    "pack:mac:arm64",
    "pack:mac:x64",
    "pack:win:x64",
    "pack:dir",
    "pack:mac:local",
  ]) {
    assert.equal(
      pkg.scripts[key].includes("stage"),
      false,
      `${key} must not run stage-app.mjs in thin-shell packaging`,
    );
  }

  const buildScript = readFileSync(path.join(desktopRoot, "scripts", "build.mjs"), "utf8");
  assert.match(buildScript, /splash\.html/);
  assert.match(buildScript, /retry\.html/);
});

test(".github/workflows/desktop-release.yml enforces main-only per-arch builds with direct release-bucket upload", () => {
  const workflowYml = readFileSync(
    path.join(repoRoot, ".github", "workflows", "desktop-release.yml"),
    "utf8",
  );

  // Manual workflow_dispatch plus automatic push trigger on desktop-test branch for desktop & coupled shared paths.
  assert.match(workflowYml, /push:\s*\n\s+branches:\s*\n\s+-\s*desktop-test\b/);
  assert.match(workflowYml, /'desktop\/\*\*'/);
  assert.match(workflowYml, /'shared\/desktop-\*\.ts'/);
  assert.match(workflowYml, /'shared\/platform-host\.ts'/);
  assert.match(workflowYml, /'shared\/signed-config\.ts'/);
  assert.match(workflowYml, /'shared\/engine-command-contract\.ts'/);
  assert.match(workflowYml, /'packages\/local-atoms\/\*\*'/);
  assert.match(workflowYml, /'packages\/signed-config\/\*\*'/);
  assert.match(workflowYml, /'packages\/observability\/\*\*'/);

  // Both packaging steps receive the build-time trust anchors and the Sentry DSN.
  for (const name of [
    "OPENMOTION_DESKTOP_ROOT_PUBLIC_KEY_SPKI",
    "OPENMOTION_MURMUR_APPLE_TEAM_ID",
    "OPENMOTION_MURMUR_WIN_THUMBPRINTS",
    "SENTRY_DESKTOP_DSN",
    "OPENMOTION_DESKTOP_REQUIRE_SENTRY_DSN",
  ]) {
    assert.equal(
      workflowYml.split(`          ${name}:`).length - 1,
      2,
      `${name} must be set on both packaging steps`,
    );
  }
  assert.match(workflowYml, /SENTRY_DESKTOP_DSN: \$\{\{ secrets\.SENTRY_DESKTOP_DSN \}\}/);
  assert.match(workflowYml, /sourcemaps upload/);
  assert.match(workflowYml, /--url-prefix "app:\/\/\/dist"/);
  const builderYml = readFileSync(path.join(desktopRoot, "electron-builder.yml"), "utf8");
  assert.match(builderYml, /"!dist\/\*\*\/\*\.map"/);
  assert.match(workflowYml, /'packages\/design-system\/brand\/\*\*'/);
  assert.match(workflowYml, /'\.github\/workflows\/desktop-release\.yml'/);
  assert.match(workflowYml, /workflow_dispatch:/);
  assert.ok(workflowYml.includes("'tracking/desktop-events.ts'"));
  assert.ok(workflowYml.includes("'tracking/core.ts'"));
  assert.ok(workflowYml.includes("'tracking/host.ts'"));
  assert.match(workflowYml, /default:\s*test/);
  assert.match(workflowYml, /-\s*test\b/);
  assert.match(workflowYml, /-\s*stable\b/);
  assert.match(workflowYml, /default:\s*false/);

  // Branch & channel release guards + Scheme A release version resolution.
  assert.match(workflowYml, /refs\/heads\/main/);
  assert.match(workflowYml, /refs\/heads\/desktop-test/);
  assert.match(workflowYml, /resolve-release-version\.mjs/);
  assert.match(workflowYml, /-c\.extraMetadata\.version=/);
  assert.match(workflowYml, /-c\.buildNumber=/);
  assert.match(workflowYml, /-c\.buildVersion=/);

  // Per-architecture matrix definitions: macOS arm64, optional macOS x64, Windows x64.
  assert.match(workflowYml, /label:\s*"?macOS arm64"?/);
  assert.match(workflowYml, /label:\s*"?macOS x64"?/);
  assert.match(workflowYml, /label:\s*"?Windows x64"?/);
  assert.match(workflowYml, /os:\s*"?macos-26"?/);
  assert.match(workflowYml, /Assets\.car/);
  assert.match(workflowYml, /os:\s*"?windows-latest"?/);
  assert.match(workflowYml, /pack_script:\s*"?pack:mac:arm64"?/);
  assert.match(workflowYml, /pack_script:\s*"?pack:mac:x64"?/);
  assert.match(workflowYml, /pack_script:\s*"?pack:win:x64"?/);

  // Apple Developer ID signing & fast notarization hook wiring (org-level secrets with fallback).
  assert.match(workflowYml, /CSC_LINK:.*APPLE_SIGNING_CERTIFICATE_BASE64/);
  assert.match(workflowYml, /CSC_KEY_PASSWORD:.*APPLE_SIGNING_CERTIFICATE_PASSWORD/);
  assert.match(workflowYml, /APPLE_ID:/);
  assert.match(workflowYml, /APPLE_APP_SPECIFIC_PASSWORD:/);
  assert.match(workflowYml, /APPLE_TEAM_ID:/);
  assert.match(workflowYml, /APPLE_API_KEY:/);
  assert.match(workflowYml, /-c\.afterSign=scripts\/notarize\.cjs/);

  // Parallel DAG (prepare -> verify-desktop || build-desktop -> publish-manifests), sparse checkout, and binary caching.
  assert.match(workflowYml, /^  prepare:/m);
  assert.match(workflowYml, /^  verify-desktop:/m);
  assert.match(workflowYml, /^  publish-manifests:/m);
  assert.match(workflowYml, /needs:\s*\[prepare,\s*verify-desktop,\s*build-desktop\]/);
  assert.match(workflowYml, /sparse-checkout:/);
  const buildJob = workflowYml.split(/^  build-desktop:/m)[1].split(/^  publish-manifests:/m)[0];
  assert.match(buildJob, /sparse-checkout: \|\n(?:[ \t]+[^\n]+\n)*[ \t]+tracking\n/);
  assert.match(workflowYml, /ELECTRON_SKIP_BINARY_DOWNLOAD:\s*'1'/);
  assert.match(workflowYml, /uses:\s*actions\/cache@v4/);
  assert.match(workflowYml, /desktop\/package-lock\.json/);
  assert.match(workflowYml, /-c\.win\.target=nsis/);
  assert.match(workflowYml, /\$\{EXTRA_BUILDER_ARGS\[@\]\+"\$\{EXTRA_BUILDER_ARGS\[@\]\}"\}/);
  assert.match(workflowYml, /max_concurrent_requests/);

  // No GitHub Actions artifact upload; GitHub Releases upload is strictly gated to stable on main inside publish-manifests.
  assert.equal(workflowYml.includes("upload-artifact"), false);
  assert.match(workflowYml, /^permissions:\s*\n\s+contents:\s*read\b/m);
  assert.match(workflowYml, /publish-manifests:[\s\S]*?permissions:\s*\n\s+contents:\s*write\b/);
  assert.match(
    workflowYml,
    /name:\s*Publish stable installers to GitHub Releases\s*\n\s+if:\s*needs\.prepare\.outputs\.channel == 'stable' && github\.ref == 'refs\/heads\/main'/,
  );
  assert.match(workflowYml, /GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
  assert.match(workflowYml, /desktop\/scripts\/publish-github-release\.mjs/);

  // Direct Cloudflare R2 / S3 upload targeting releases.open-design.ai / open-motion/desktop/<channel>/.
  assert.match(workflowYml, /CLOUDFLARE_R2_RELEASES_BUCKET/);
  assert.match(workflowYml, /CLOUDFLARE_R2_RELEASES_URL/);
  assert.match(workflowYml, /CLOUDFLARE_R2_RELEASES_AK/);
  assert.match(workflowYml, /CLOUDFLARE_R2_RELEASES_SK/);
  assert.match(workflowYml, /AWS_DEFAULT_REGION:\s*auto/);
  assert.match(workflowYml, /AWS_REQUEST_CHECKSUM_CALCULATION:\s*when_required/);
  assert.match(workflowYml, /releases\.open-design\.ai/);
  assert.match(workflowYml, /open-motion\/desktop\//);
  assert.match(workflowYml, /aws\s+.*s3 cp/);
  assert.match(workflowYml, /extraMetadata\.openmotionChannel=/);
  assert.match(workflowYml, /npm --prefix desktop ci/);
  assert.match(workflowYml, /npm --prefix desktop test/);
  assert.match(workflowYml, /FEISHU_DESKTOP_NOTIFY_WEBHOOK/);
  assert.match(workflowYml, /FEISHU_DESKTOP_NOTIFY_ENABLED/);
  assert.match(workflowYml, /latest-meta\.json/);
  assert.match(workflowYml, /notify-feishu-release\.mjs/);
});

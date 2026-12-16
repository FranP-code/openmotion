import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { validateManifest } from "@opendesignai/contracts";
import { build, loadConfigFromFile, parseAst } from "vite";
import manifest from "@opendesignai/motion/open-design.json" with { type: "json" };
import { inventoryProblems } from "../../scripts/boundary/inventory.ts";
import { assertBuiltCssScope } from "./check-built-css.mjs";
import { assertNoBundledReact } from "./check-bundled-react.mjs";
import { assertHostedFontOutput, hostedFontFiles } from "./check-hosted-fonts.mjs";
import {
  hostedFontNotice,
  hostedFontStyles,
  readHostedFonts,
} from "../design-system/hosted-fonts.mjs";
import tokens from "../design-system/tokens.json" with { type: "json" };
import pkg from "./package.json" with { type: "json" };
import "./package-sourcemaps.test.mjs";

const dist = new URL("./dist/", import.meta.url);
const files = readdirSync(dist, { recursive: true });
const entry = new URL(pkg.exports["./App"].import, import.meta.url);
const readOutput = (file) => readFileSync(join(fileURLToPath(dist), file), "utf8");

test("the manifest resolves to the built mount and its declarations", () => {
  assert.deepEqual(validateManifest(manifest), []);
  const installed = new URL(
    pkg.exports["./open-design.json"],
    new URL("../../node_modules/@opendesignai/motion/", import.meta.url),
  );
  assert.ok(
    existsSync(new URL(manifest.$schema, installed)),
    "$schema must resolve from the installed package",
  );
  const expose = manifest.od.app.mount.expose;
  assert.ok(Object.hasOwn(pkg.exports, expose));
  const target = pkg.exports[expose];
  assert.equal(import.meta.resolve(pkg.name + expose.slice(1)), entry.href);
  assert.ok(target.types.startsWith("./dist/"));
  const declaration = readFileSync(new URL(target.types, import.meta.url), "utf8");
  assert.match(declaration, /function mount\(/);
  assert.doesNotMatch(declaration, /["']\.\/[^"'\n]+\.css["']/u);

  const { body } = parseAst(readFileSync(entry, "utf8"));
  const names = body
    .filter((node) => node.type === "ExportNamedDeclaration")
    .flatMap((node) => node.specifiers.map(({ exported }) => exported.name));
  assert.deepEqual(names, ["mount"]);
});

test("the built manifest provides the Motion startup surface and its mount preload", () => {
  const { loading, preload, mount } = manifest.od.app;
  assert.equal(loading.version, "1");
  assert.equal(loading.providesHeader, true);
  assert.deepEqual(preload, [mount.expose]);
  assert.match(loading.html, /class="om-startup-header"/);
  assert.match(loading.html, /class="om-startup-brand"><svg [^>]*viewBox="0 0 1705 291"/);
  assert.match(loading.html, /class="om-startup-workspace" data-od-startup-content role="status">/);
  assert.match(
    loading.html,
    /class="motion-loading-mark" aria-hidden="true">\s*<svg .*viewBox="0 0 291 291"/,
  );
  assert.match(loading.css, /prefers-reduced-motion/);
  assert.ok(loading.css.includes(`--motion-text:${tokens.themes.dark.text};`));
  assert.ok(loading.css.includes(`--motion-text:${tokens.themes.light.text};`));
  assert.ok(loading.css.includes(`--motion-font-sans:${tokens.shared["font-sans"]};`));
  const recipe = readFileSync(new URL("../design-system/loading.css", import.meta.url), "utf8");
  assert.ok(
    loading.css.includes(
      recipe.match(/@keyframes motion-preview-mark-breathe[\s\S]*?\n}/)?.[0] ?? "missing animation",
    ),
  );
  assert.ok(loading.css.includes(':where([data-od-startup="motion"]) .motion-loading-mark'));
  assert.doesNotMatch(loading.html, /<script|<link|<iframe/);
});

test("the entry imports only eager CSS and the package styles honor Motion scope", async (t) => {
  const cssFiles = files.filter((file) => file.endsWith(".css"));
  const entryImports = [...readFileSync(entry, "utf8").matchAll(/^import "(\.\/[^"]+\.css)";$/gm)];
  assert.ok(entryImports.length > 0);
  assert.ok(entryImports.length < cssFiles.length, "lazy CSS should stay out of the entry");
  assert.ok(readFileSync(entry, "utf8").startsWith(entryImports[0][0]));
  for (const [, file] of entryImports) assert.ok(cssFiles.includes(file.slice(2)));
  const chunkImports = new Set(
    files
      .filter((file) => file.endsWith(".js"))
      .flatMap((file) =>
        [...readOutput(file).matchAll(/^import "\.\/([^"]+\.css)";$/gm)].map(([, css]) => css),
      ),
  );
  for (const file of cssFiles)
    assert.ok(chunkImports.has(file), `${file} is not imported by any chunk`);

  await assertBuiltCssScope(cssFiles, readOutput);
  t.diagnostic(`${cssFiles.length} CSS files, 0 scope violations`);
});

test("the transition peers accept alpha.1 through alpha.5 while Motion builds against alpha.1", () => {
  for (const name of ["@opendesignai/contracts", "@opendesignai/shell-sdk"]) {
    assert.equal(
      pkg.peerDependencies[name],
      "0.1.0-alpha.1 || 0.1.0-alpha.2 || 0.1.0-alpha.3 || 0.1.0-alpha.4 || 0.1.0-alpha.5",
    );
    const installed = JSON.parse(
      readFileSync(new URL(import.meta.resolve(name + "/package.json")), "utf8"),
    );
    assert.equal(installed.version, "0.1.0-alpha.1");
  }
});

test("the package imports shared dependencies as ESM", () => {
  const peers = Object.keys(pkg.peerDependencies);
  const cjsRequire = new RegExp(
    "Calling `require`|" + String.raw`\b(?:__)?require\(\s*["'](?:${peers.join("|")})(?=[/"'])`,
  );
  const imports = new Set();
  for (const file of files.filter((file) => file.endsWith(".js"))) {
    const code = readOutput(file);
    assert.equal(code.match(cjsRequire)?.[0], undefined, `CommonJS require in ${file}`);
    const { body } = parseAst(code);
    for (const node of body) {
      if (node.type === "ImportDeclaration") imports.add(node.source.value);
    }
    assert.doesNotMatch(code, /__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE/);
    assertNoBundledReact(file, code);
  }
  for (const peer of [
    ...peers,
    "@opendesignai/shell-sdk/react",
    "react/jsx-runtime",
    "react-dom/client",
  ]) {
    assert.ok(imports.has(peer), `missing external import: ${peer}`);
  }
});

function staticGraph(roots) {
  const scripts = new Set(roots);
  const styles = new Set();
  let bytes = 0;
  for (const file of scripts) {
    const code = readOutput(file);
    bytes += gzipSync(code).byteLength;
    for (const node of parseAst(code).body) {
      const source = node.source?.value;
      if (!source?.startsWith("./")) continue;
      if (source.endsWith(".js")) scripts.add(source.slice(2));
      if (source.endsWith(".css")) styles.add(source.slice(2));
    }
  }
  return { scripts, styles, bytes };
}

const startup = JSON.parse(readOutput("explore-startup.json"));

test("bundled raster images and A/V assets ship as files", () => {
  assert.ok(files.includes("bubble-field.webp"));
  const coverChunk = [...staticGraph([startup.graph.entry, startup.graph.explore]).scripts].find(
    (file) => readOutput(file).includes("bubble-field.webp?no-inline"),
  );
  assert.ok(coverChunk, "expected a chunk with the Explore hero poster URL");
  assert.match(readOutput(coverChunk), /bubble-field\.webp\?no-inline/);
  const inlineMedia =
    /data:(?:image\/(?:avif|gif|jpeg|png|webp)|audio\/mp4|video\/(?:mp4|webm));base64,[\w+/=]{256}/;
  for (const file of files.filter((file) => /\.(?:js|css)$/.test(file))) {
    // Allow tiny source-defined placeholders from rendering dependencies.
    assert.ok(!inlineMedia.test(readOutput(file)), `inlined media in ${file}`);
  }
});

test("the hosted entry ships its additional fonts as separate files", () => {
  const mount = [...staticGraph(["App.js"]).scripts].map(readOutput);
  for (const font of hostedFontFiles) {
    assert.ok(
      mount.some((code) => code.includes(`${font}?no-inline`)),
      `missing entry URL: ${font}`,
    );
  }
  assertHostedFontOutput(files, readOutput);
});

test("the Explore startup manifest points to the emitted hero poster", () => {
  const url = new URL(pkg.exports["./explore-startup.json"], import.meta.url);
  const { poster, width, height } = JSON.parse(readFileSync(url, "utf8"));
  assert.equal(poster, "bubble-field.webp");
  const image = readFileSync(new URL(poster, url));
  assert.equal(image.toString("ascii", 12, 16), "VP8 ");
  assert.equal(width, image.readUInt16LE(26) & 0x3fff);
  assert.equal(height, image.readUInt16LE(28) & 0x3fff);
});

test("the Explore startup graph describes only emitted static dependencies", () => {
  const { schema, entry, explore, modules } = startup.graph;
  assert.equal(schema, 1);
  assert.equal(entry, "App.js");
  const mount = staticGraph([entry]);
  const route = staticGraph([entry, explore]);
  assert.ok(!mount.scripts.has(explore));
  assert.ok([...mount.scripts].some((file) => readOutput(file).includes(`./${explore}`)));
  assert.deepEqual(new Set(modules.map(({ file }) => file)), route.scripts);
  assert.deepEqual(new Set(modules.flatMap(({ css }) => css)), route.styles);
  for (const { file, imports } of modules) {
    const actual = parseAst(readOutput(file)).body.flatMap(({ source }) =>
      source?.value?.startsWith("./") && source.value.endsWith(".js")
        ? [source.value.slice(2)]
        : [],
    );
    assert.deepEqual(new Set(imports), new Set(actual));
  }
  assert.ok(
    [...route.scripts].every(
      (file) =>
        !/^(?:MotionStudioHost|McpConnectionPage|registrar|webmcp-tools|deferredGlyphs)-/.test(
          file,
        ),
    ),
  );
  assert.ok(route.scripts.size + route.styles.size <= 12);
  assert.ok(route.bytes <= 640_843);

  const editor = files.find((file) => /^MotionStudioHost-.*\.js$/.test(file));
  assert.ok(editor);
  const editorApp = files.find((file) => /^App-.*\.js$/.test(file));
  assert.ok(editorApp);
  const editorGraph = staticGraph([entry, editor, editorApp]);
  assert.ok(!editorGraph.scripts.has(explore));
  assert.ok([...editorGraph.scripts].every((file) => !file.startsWith("exploreShared-")));
});

test("the hosted build keeps deferred Remix vectors out of the startup graph", () => {
  const startupCode = [...staticGraph([startup.graph.entry, startup.graph.explore]).scripts]
    .map(readOutput)
    .join("");
  const deferred = files.find((file) => /^deferredGlyphs-.*\.js$/.test(file));
  assert.ok(deferred);
  const deferredCode = readOutput(deferred);
  const sprite = readFileSync(new URL("../design-system/icons.svg", import.meta.url), "utf8");
  for (const [, id] of sprite.matchAll(/<symbol\b[^>]*id="([^"]+)"/g)) {
    assert.notEqual(startupCode.includes(id), deferredCode.includes(id), `glyph ownership: ${id}`);
  }
  assert.ok(startupCode.includes("ri-search-line"));
  assert.ok(deferredCode.includes("ri-dropper-line"));
});

for (const route of ["ExploreStudios", "GameStudio"]) {
  test(`keeps the mount and ${route} static imports within a compressed JS budget`, (t) => {
    const chunks = files.filter((file) => file.startsWith(`${route}-`) && file.endsWith(".js"));
    assert.equal(chunks.length, 1, `expected one lazy ${route} chunk`);
    const { scripts, bytes } = staticGraph(["App.js", ...chunks]);
    t.diagnostic(`${scripts.size} scripts, ${bytes} bytes gzipped`);
    assert.ok(bytes <= 1_125_000, `Motion mount and ${route} JS: ${bytes} bytes gzipped`);
  });
}

test("the private map manifest matches every runtime JS file and no map is public", () => {
  const staging = new URL("../../.artifacts/motion-package-sourcemaps/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", staging), "utf8"));
  const hash = (contents) => createHash("sha256").update(contents).digest("hex");
  assert.equal(
    manifest.sourceCommit,
    execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: import.meta.dirname,
      encoding: "utf8",
    }).trim(),
  );
  assert.deepEqual(
    Object.keys(manifest.files).sort(),
    files.filter((file) => file.endsWith(".js")).sort(),
  );
  assert.ok(files.every((file) => !/\.map(?:\/|$)/i.test(file)));
  assert.match(manifest.files["App.js"].mapSha256, /^[a-f0-9]{64}$/);
  for (const [file, { jsSha256, mapSha256 }] of Object.entries(manifest.files)) {
    const code = readOutput(file);
    assert.equal(hash(code), jsSha256, file);
    assert.doesNotMatch(code, /^\s*\/\/[#@]\s*sourceMappingURL=/m);
    const sidecar = new URL(file + ".map", staging);
    if (mapSha256 === null) {
      assert.ok(!existsSync(sidecar), file);
      continue;
    }
    const raw = readFileSync(sidecar, "utf8");
    assert.equal(hash(raw), mapSha256, file);
    const map = JSON.parse(raw);
    assert.equal(map.version, 3);
    assert.ok(map.sources.length > 0 && /[^;]/.test(map.mappings), file);
    assert.equal(map.sources.length, map.sourcesContent.length, file);
    assert.ok(
      map.sourcesContent.every((source) => typeof source === "string"),
      file,
    );
  }
});

test("npm packs only the manifest and build artifacts", (t) => {
  const [archive] = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json"], {
      cwd: import.meta.dirname,
      encoding: "utf8",
    }),
  );
  const paths = archive.files.map((file) => file.path);
  assert.ok(paths.every((file) => !/\.map(?:\/|$)/i.test(file)));
  assert.deepEqual(paths.filter((file) => !file.startsWith("dist/")).sort(), [
    "open-design.json",
    "package.json",
  ]);
  for (const required of ["dist/App.js", "dist/App.d.ts"]) assert.ok(paths.includes(required));
  t.diagnostic(`${paths.length} files in the pack list`);
});

const repo = fileURLToPath(new URL("../../", import.meta.url));
const legacy = "studio/src/legacy-shell/";
const validation = `${legacy}settings/settingsValidation.ts`;
const primitives = `${legacy}shellPrimitives.css`;
const snapshot = `${legacy}chrome/githubRepositorySnapshot.json`;

async function packageProbe(t, code, files = {}, config = "vite.config.ts") {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "motion-package-")));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const specifier = (file) => JSON.stringify(relative(dir, join(repo, file)).replaceAll("\\", "/"));
  for (const [name, body] of Object.entries({ "probe.ts": code, ...files })) {
    writeFileSync(join(dir, name), body(specifier));
  }
  return buildPackageProbe(dir, undefined, config);
}

async function buildPackageProbe(dir, root, config = "vite.config.ts") {
  const entry = join(dir, "probe.ts");
  const configFile = fileURLToPath(new URL(config, import.meta.url));
  if (config === "vite.remote.config.ts") {
    const { config: remote } = await loadConfigFromFile(
      { command: "build", mode: "production" },
      configFile,
    );
    // Federation's module analysis waits for the worker module that this probe rejects.
    const plugins = remote.plugins.filter(
      (plugin) =>
        !Array.isArray(plugin) || !plugin.some(({ name }) => name === "module-federation-vite"),
    );
    return build({
      ...remote,
      configFile: false,
      root: root ?? remote.root,
      plugins,
      logLevel: "silent",
      build: {
        ...remote.build,
        rolldownOptions: {
          ...remote.build.rolldownOptions,
          input: entry,
          preserveEntrySignatures: "strict",
        },
        write: false,
      },
    });
  }
  return build({
    configFile,
    root,
    logLevel: "silent",
    build: { lib: { entry, fileName: "probe" }, write: false },
  });
}

test("a second Vite build keeps Motion media and fonts external", async (t) => {
  const source = "studio/src/motion/bf-upgrade-background.webp";
  const motion = await packageProbe(
    t,
    (specifier) => `
      import styles from ${specifier("studio/src/motion/GenerationOffer.module.css")};
      import poster from ${specifier(source)};
      import { registerFonts } from ${specifier("packages/motion/src/fonts.ts")};
      registerFonts(document);
      const image = document.querySelector("img");
      image.className = styles.card;
      image.src = poster;
    `,
  );
  const root = mkdtempSync(join(tmpdir(), "motion-shell-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const build of [motion].flat()) {
    for (const file of build.output) {
      writeFileSync(join(root, file.fileName), file.type === "asset" ? file.source : file.code);
    }
  }
  writeFileSync(
    join(root, "index.html"),
    '<img alt=""><script type="module" src="/probe.js"></script>',
  );
  const shell = await build({
    configFile: false,
    root,
    logLevel: "silent",
    build: { write: false },
  });
  const files = [shell].flat().flatMap((build) => build.output);
  const poster = files.find((file) =>
    /assets\/bf-upgrade-background-.*\.webp$/.test(file.fileName),
  );
  assert.equal(poster?.type, "asset");
  assert.deepEqual(Buffer.from(poster.source), readFileSync(join(repo, source)));
  const js = files.find((file) => file.type === "chunk" && file.isEntry);
  const css = files.find((file) => file.type === "asset" && file.fileName.endsWith(".css"));
  assert.ok(js?.code.includes("/" + poster.fileName), "shell JS must reference the emitted file");
  assert.ok(
    css?.source.includes("/" + poster.fileName),
    "shell CSS must reference the emitted file",
  );
  const assets = new Map(
    files.map((file) => [
      file.fileName,
      file.type === "asset" ? file.source.toString() : file.code,
    ]),
  );
  assertHostedFontOutput([...assets.keys()], (file) => assets.get(file));
});

test("the package build rejects a legacy shell module", async (t) => {
  await assert.rejects(
    packageProbe(t, (specifier) => `export { modelIdError } from ${specifier(validation)};`),
    /Legacy shell input studio\/src\/legacy-shell\/settings\/settingsValidation\.ts in chunk probe\.js/,
  );
});

test("the package build rejects a legacy shell stylesheet inlined by CSS import", async (t) => {
  await assert.rejects(
    packageProbe(t, () => 'import "./probe.css";', {
      "probe.css": (specifier) => `@import ${specifier(primitives)};`,
    }),
    /Legacy shell input studio\/src\/legacy-shell\/shellPrimitives\.css in chunk probe\.js/,
  );
});

test("the package build identifies the chunk referencing a legacy shell asset", async (t) => {
  await assert.rejects(
    packageProbe(
      t,
      (specifier) => `export { default } from ${specifier(snapshot + "?url&no-inline")};`,
    ),
    /Legacy shell input studio\/src\/legacy-shell\/chrome\/githubRepositorySnapshot\.json in asset .+ referenced by probe\.js/,
  );
});

test("the package worker build rejects a legacy shell module", async (t) => {
  await assert.rejects(
    packageProbe(t, () => 'export { default } from "./task.ts?worker&inline";', {
      "task.ts": (specifier) =>
        `import { modelIdError } from ${specifier(validation)}; postMessage(modelIdError(""));`,
    }),
    /Legacy shell input studio\/src\/legacy-shell\/settings\/settingsValidation\.ts in chunk assets\/task-.+\.js/,
  );
});

test("the remote client build rejects a legacy shell module", async (t) => {
  await assert.rejects(
    packageProbe(
      t,
      (specifier) => `export { modelIdError } from ${specifier(validation)};`,
      {},
      "vite.remote.config.ts",
    ),
    /\[plugin motion:package-graph\][\s\S]*Legacy shell input studio\/src\/legacy-shell\/settings\/settingsValidation\.ts in chunk assets\/probe-.+\.js/,
  );
});

test("the remote worker build rejects a legacy shell module", async (t) => {
  await assert.rejects(
    packageProbe(
      t,
      () => 'export { default } from "./task.ts?worker&inline";',
      {
        "task.ts": (specifier) =>
          `import { modelIdError } from ${specifier(validation)}; postMessage(modelIdError(""));`,
      },
      "vite.remote.config.ts",
    ),
    /\[plugin motion:package-graph\][\s\S]*Legacy shell input studio\/src\/legacy-shell\/settings\/settingsValidation\.ts in chunk assets\/task-.+\.js/,
  );
});

function checkRemote(
  t,
  { changeShared = () => {}, changeMap = (source) => source, files = {} } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "motion-remote-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const versions = {
    react: pkg.peerDependencies.react,
    "react-dom": pkg.peerDependencies["react-dom"],
    "react-router": pkg.peerDependencies["react-router"],
    "react/jsx-runtime": pkg.peerDependencies.react,
    "react-dom/client": pkg.peerDependencies["react-dom"],
  };
  const shared = Object.entries(versions).map(([name, requiredVersion]) => ({
    name,
    requiredVersion,
    singleton: true,
    assets: { js: { sync: [], async: [] } },
  }));
  changeShared(shared);
  const entries = Object.entries(versions).map(
    ([name, version]) =>
      `${JSON.stringify(name)}:r(${JSON.stringify(name)},"1.0.0","default",!0,{singleton:!0,requiredVersion:\`${version}\`,strictVersion:!0,eager:!1})`,
  );
  const sharedMap = `var r=(n,v,s,m,o)=>({name:n,shareConfig:{...o,import:!1}}),i={${entries.join(",")}};export{i as usedShared};`;
  mkdirSync(join(dir, "assets"));
  for (const [name, contents] of Object.entries({
    "mf-manifest.json": JSON.stringify({
      metaData: { remoteEntry: { name: "remoteEntry.js", path: "", type: "module" } },
      exposes: [{ path: manifest.od.app.mount.expose }],
      shared,
    }),
    "remoteEntry.js":
      'export { usedShared } from "./assets/_virtual_mf-localSharedImportMap-test.js";',
    "assets/_virtual_mf-localSharedImportMap-test.js": changeMap(sharedMap),
    "assets/probe.css": hostedFontNotice() + hostedFontStyles(readHostedFonts().aliases),
    "assets/hosts-fonts.js": `export const fonts = ${JSON.stringify(hostedFontFiles)};`,
    ...Object.fromEntries(hostedFontFiles.map((font) => [`assets/${font}`, "fixture"])),
    ...files,
  })) {
    writeFileSync(join(dir, name), contents);
  }
  return execFileSync(process.execPath, [join(import.meta.dirname, "check-remote.mjs"), dir], {
    encoding: "utf8",
    stdio: "pipe",
  });
}

test("the artifact checker accepts a host-only shared dependency contract", (t) => {
  assert.match(checkRemote(t), /0 bare React imports/);
});

test("the artifact checker rejects remote output regressions", async (t) => {
  const cases = [
    ["missing share", { changeShared: (shared) => shared.pop() }, /shared modules in manifest/],
    [
      "non-singleton share",
      { changeShared: ([react]) => (react.singleton = false) },
      /react: expected singleton/,
    ],
    [
      "incorrect peer range",
      { changeShared: ([react]) => (react.requiredVersion = "*") },
      /react: expected peer range/,
    ],
    ...["sync", "async"].map((kind) => [
      `${kind} shared JavaScript assets`,
      { changeShared: ([react]) => react.assets.js[kind].push("assets/react.js") },
      new RegExp(`react: expected no ${kind} JavaScript assets`),
    ]),
    [
      "non-strict runtime share",
      { changeMap: (source) => source.replace("strictVersion:!0", "strictVersion:!1") },
      /react: expected strictVersion/,
    ],
    [
      "local runtime fallback",
      { changeMap: (source) => source.replace("import:!1", "import:!0") },
      /react: expected import: false/,
    ],
    [
      "bundled React",
      {
        files: {
          "assets/react.js": 'export const element = Symbol.for("react.transitional.element");',
        },
      },
      /assets\/react\.js: bundled React/,
    ],
    [
      "bundled React Router",
      {
        files: {
          "assets/router.js":
            'export const error = "useNavigate() may be used only in the context of a <Router>";',
        },
      },
      /assets\/router\.js: bundled React Router/,
    ],
    [
      "bare React import",
      { files: { "assets/bare.js": 'export const load = () => import("react/jsx-runtime");' } },
      /Bare React imports:\s+assets\/bare\.js: react\/jsx-runtime/,
    ],
    [
      "unscoped CSS",
      { files: { "assets/global.css": "body { color: red; }" } },
      /globals\.styles: changed the host's global styles/,
    ],
  ];
  for (const [name, fixture, error] of cases) {
    await t.test(name, (probe) => {
      assert.throws(
        () => checkRemote(probe, fixture),
        (failure) => {
          assert.equal(failure.status, 1);
          assert.match(failure.stderr, error);
          return true;
        },
      );
    });
  }
});

test("the package build rejects virtual shell locale imports outside the i18n adapters", async (t) => {
  await assert.rejects(
    packageProbe(
      t,
      () => 'export const locale = () => import("virtual:openmotion-i18n/locale/ja");',
    ),
    /Legacy shell import virtual:openmotion-i18n\/locale\/ja from .+probe\.ts in chunk locale-ja-.+\.js/,
  );
});

test("the package build reports baseline rows without a matching input", async (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "motion-package-")));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const studio = join(dir, "studio");
  const shellInput = "studio/src/i18n/auth-recovery-ui.json";
  mkdirSync(join(studio, "src/i18n"), { recursive: true });
  mkdirSync(join(dir, "scripts/boundary"), { recursive: true });
  writeFileSync(join(dir, shellInput), "{}");
  writeFileSync(join(dir, "scripts/boundary/shell-files.txt"), shellInput + "\n");
  writeFileSync(join(dir, "scripts/boundary/motion-package-graph-baseline.txt"), shellInput + "\n");
  writeFileSync(join(dir, "probe.ts"), "export const value = 42;");
  await assert.rejects(
    buildPackageProbe(dir, studio),
    /Remove unused studio\/src\/i18n\/auth-recovery-ui\.json from scripts\/boundary\/motion-package-graph-baseline\.txt/,
  );
});

test("the Motion graph baseline rejects added and duplicate paths", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "motion-graph-inventory-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir });
  const baseline = "scripts/boundary/motion-package-graph-baseline.txt";
  const existing = "studio/src/i18n/auth-recovery-ui.json";
  const added = "studio/src/legacy-shell/styles/loading.css";
  const writeBaseline = (...rows) => writeFileSync(join(dir, baseline), `${rows.join("\n")}\n`);

  mkdirSync(join(dir, "scripts/boundary"), { recursive: true });
  writeFileSync(join(dir, "scripts/boundary/shell-files.txt"), "");
  writeFileSync(join(dir, "scripts/boundary/shell-import-baseline.tsv"), "");
  writeBaseline(existing);
  git("init", "-q");
  git("add", ".");
  git(
    "-c",
    "user.name=Motion Test",
    "-c",
    "user.email=motion@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "Seed the Motion graph baseline",
  );

  writeBaseline(existing, added);
  const additions = inventoryProblems(dir);
  writeBaseline(existing, existing);
  const duplicates = inventoryProblems(dir);
  assert.deepEqual(
    { additions, duplicates },
    {
      additions: [`Remove added entries from ${baseline}: ${added}`],
      duplicates: [
        `Remove duplicate paths from ${baseline}: ${existing}`,
        `Remove added entries from ${baseline}: ${existing}`,
      ],
    },
  );
});

import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Zero Local ProjectDir Disk Writes Guard", () => {
  it("verifies no service or studio file writes to local filesystem or references HYPERFRAMES_HISTORY_ROOT", async () => {
    const collectTs = async (dir: string): Promise<string[]> => {
      const entries = await readdir(dir, { withFileTypes: true });
      const out: string[] = [];
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...(await collectTs(full)));
        else if (e.isFile() && e.name.endsWith(".ts")) out.push(full);
      }
      return out;
    };

    const ownedFiles = [
      path.join(REPO_ROOT, "src/services/workspace-service.ts"),
      path.join(REPO_ROOT, "src/services/project-files-service.ts"),
      path.join(REPO_ROOT, "src/services/version-history-service.ts"),
      path.join(REPO_ROOT, "src/services/project-archive-service.ts"),
      path.join(REPO_ROOT, "src/services/asset-names-service.ts"),
      path.join(REPO_ROOT, "src/services/work-rounds-service.ts"),
      ...(await collectTs(path.join(REPO_ROOT, "src/studio"))),
      path.join(REPO_ROOT, "src/routes/projects.ts"),
      path.join(REPO_ROOT, "src/routes/sessions.ts"),
      path.join(REPO_ROOT, "src/routes/archives.ts"),
    ];

    for (const file of ownedFiles) {
      const src = await readFile(file, "utf8");
      assert.doesNotMatch(
        src,
        /\b(?:writeFile|writeFileSync|mkdir|mkdirSync|unlink|unlinkSync|rmSync)\b/,
        `Forbidden disk write in ${file}`,
      );
      assert.doesNotMatch(
        src,
        /HYPERFRAMES_HISTORY_ROOT/,
        `Forbidden local history root reference in ${file}`,
      );
      assert.doesNotMatch(
        src,
        /\bspawn\s*\(|\bexecFile\s*\(/,
        `Forbidden child process spawn in ${file}`,
      );
    }
  });
});

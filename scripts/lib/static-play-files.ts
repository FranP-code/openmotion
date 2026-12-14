import { readdir } from "node:fs/promises";
import path from "node:path";

export async function mapConcurrent<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const count = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        await worker(items[index]);
      }
    }),
  );
}

export async function collectFilesRecursively(rootDir: string, prefix = ""): Promise<string[]> {
  const results: string[] = [];
  const entries = (await readdir(path.join(rootDir, prefix), { withFileTypes: true })).sort(
    (a, b) => a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...(await collectFilesRecursively(rootDir, relative)));
    } else if (entry.isFile()) {
      results.push(relative);
    }
  }
  return results;
}

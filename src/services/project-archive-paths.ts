import { unsafePortableSegment } from "../../shared/project-name.ts";

export function sanitizeFolderSegment(raw: string, used: Set<string>): string {
  const base =
    raw
      .normalize("NFC")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .replace(/[. ]+$/g, "")
      .slice(0, 60) || "project";
  const safeBase = unsafePortableSegment(base) ? `p-${base}` : base;
  let candidate = safeBase;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${safeBase}-${suffix++}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

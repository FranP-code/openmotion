export function sanitizeExportFilename(title: string | null | undefined): string {
  if (!title) return "";
  return title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[\s.-]+|[\s.-]+$/g, "")
    .slice(0, 80);
}

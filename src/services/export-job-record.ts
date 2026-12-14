import { jobs } from "../db/schema/jobs.ts";
import { type ExportJobRecord, EXPORT_FORMATS, type ExportFormat } from "./export-service.ts";

export function toExportJobRecord(row: typeof jobs.$inferSelect): ExportJobRecord {
  const input = (row.inputPayload ?? {}) as Record<string, unknown>;
  const result = (row.resultJson ?? {}) as Record<string, unknown>;
  const formatCandidate =
    typeof input.format === "string" && EXPORT_FORMATS.has(input.format)
      ? (input.format as ExportFormat)
      : "mp4";
  const outputName =
    (typeof result.outputName === "string" && result.outputName) ||
    (typeof input.outputName === "string" && input.outputName) ||
    `export.${formatCandidate}`;
  const compositionPath =
    (typeof input.compositionPath === "string" && input.compositionPath) || "index.html";
  const s3Key = typeof result.s3Key === "string" ? result.s3Key : undefined;
  const logS3Key = typeof result.logS3Key === "string" ? result.logS3Key : undefined;

  return {
    id: row.id,
    jobId: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId ?? null,
    versionId: row.versionId ?? null,
    revision: row.revision ?? null,
    state: row.state,
    stage: row.stage ?? null,
    progress: Number(row.progress ?? 0),
    requestId: row.requestId ?? null,
    idempotencyKey: row.idempotencyKey ?? null,
    outputName,
    format: formatCandidate,
    compositionPath,
    ...(typeof result.bytes === "number" ? { sizeBytes: result.bytes } : {}),
    ...(typeof result.sha256 === "string" ? { sha256: result.sha256 } : {}),
    ...(typeof result.mimeType === "string" ? { mimeType: result.mimeType } : {}),
    ...(s3Key !== undefined ? { s3Key } : {}),
    ...(logS3Key !== undefined ? { logS3Key } : {}),
    ...(typeof result.durationMs === "number" ? { durationMs: result.durationMs } : {}),
    ...(typeof result.audioLoweredDb === "number" ? { audioLoweredDb: result.audioLoweredDb } : {}),
    ...(result.verification && typeof result.verification === "object"
      ? { verification: result.verification as Record<string, unknown> }
      : {}),
    errorCode: row.errorCode ?? null,
    errorMessage: row.errorMessage ?? null,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    terminalAt: row.terminalAt ? row.terminalAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

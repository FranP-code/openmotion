import { assetVersion, type LibraryAsset } from "../../../shared/asset-library";
import { resumableJob, type GenerationJob } from "../../../shared/gateway";
import {
  isSupportedReferenceMime,
  OPEN_DESIGN_MAX_REFERENCE_BYTES,
} from "./compressReferenceImage";

export function resumedJobOutcome(job: GenerationJob): string {
  if (job.state === "completed")
    return "Original task checked. The result has been saved to your assets.";
  if (job.savePending)
    return "Original task checked. The result is ready but could not be saved. Retry saving.";
  if (resumableJob(job))
    return "Original task checked. Its result is still not confirmed. You can check again later.";
  return "Original task checked. It ended without a result. Generate again to create a new request.";
}

export function libraryReferenceError(
  asset: LibraryAsset,
  chosenVersionId: string,
  enforceOpenDesignLimits: boolean,
  t: (message: string) => string,
): string | undefined {
  const itemVersion = assetVersion(asset, chosenVersionId);
  if (!itemVersion) return undefined;
  if (!isSupportedReferenceMime(itemVersion.mimeType, itemVersion.filename)) {
    return t("OpenDesign does not accept this reference image format.");
  }
  if (
    enforceOpenDesignLimits &&
    typeof itemVersion.bytes === "number" &&
    itemVersion.bytes > OPEN_DESIGN_MAX_REFERENCE_BYTES
  ) {
    return t("The reference image is larger than the 2 MiB OpenDesign upload limit.");
  }
  return undefined;
}

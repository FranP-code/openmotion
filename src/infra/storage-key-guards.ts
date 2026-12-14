import { CloudError } from "../contracts/errors.ts";
import { isSha256Hex, isUuid } from "../../shared/project-validation.ts";

const SAFE_SEGMENT_REGEX = /^[a-zA-Z0-9._-]{1,160}$/;

export function assertUuid(value: string, label: string): void {
  if (!isUuid(value)) {
    throw new CloudError("INVALID_PATH", `${label} must be a valid UUID`, {
      status: 400,
      applied: false,
    });
  }
}

export function assertSha256(value: string): void {
  if (!isSha256Hex(value)) {
    throw new CloudError("INVALID_PATH", "sha256 must be a 64-character lowercase hex digest", {
      status: 400,
      applied: false,
    });
  }
}

export function assertSafeSegment(
  value: string,
  label: string,
  pattern = SAFE_SEGMENT_REGEX,
): void {
  if (
    !value ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("..") ||
    !pattern.test(value)
  ) {
    throw new CloudError("INVALID_PATH", `Unsafe storage key segment for ${label}`, {
      status: 400,
      applied: false,
    });
  }
}

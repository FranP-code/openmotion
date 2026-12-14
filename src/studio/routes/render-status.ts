import type { JobState } from "../../contracts/jobs.ts";

export function mapJobStateToStudioStatus(state: JobState): string {
  switch (state) {
    case "queued":
    case "running":
      return "rendering";
    case "cancelling":
      return "cancelling";
    case "completed":
      return "complete";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}

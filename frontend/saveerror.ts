// What a failed save means for the tab and what to tell the user.

import { ApiError } from "./api.ts";

export interface SaveFailure {
  /** State the tab goes to: the buttons Reload/Overwrite or Recreate depend on it. */
  conflict?: "changed" | "deleted";
  /** The ETag no longer describes anything on disk. */
  forgetEtag?: boolean;
  message: string;
  tone: "warn" | "error";
}

export function describeSaveError(error: unknown): SaveFailure {
  const status = error instanceof ApiError ? error.status : 0;
  const message = error instanceof Error ? error.message : String(error);

  // Same status as an external change, but a different problem: the file is not UTF-8 and
  // the editor only has a lossy copy. Overwriting replaces the invalid bytes for good.
  if (error instanceof ApiError && error.code === "not-utf8") {
    return {
      conflict: "changed",
      message: "The file is not valid UTF-8: saving would alter it. Overwrite replaces the invalid bytes.",
      tone: "warn",
    };
  }
  if (status === 409) {
    return {
      conflict: "changed",
      message: "The file changed on disk: reload or overwrite.",
      tone: "warn",
    };
  }
  if (status === 404) {
    return {
      conflict: "deleted",
      forgetEtag: true,
      message: "The file no longer exists: you can recreate it with your changes.",
      tone: "error",
    };
  }
  if (status === 403) return { message, tone: "error" };
  return { message: `Could not save: ${message}`, tone: "error" };
}

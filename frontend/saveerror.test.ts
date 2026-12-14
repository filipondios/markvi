import { expect, test } from "bun:test";
import { ApiError } from "./api.ts";
import { describeSaveError } from "./saveerror.ts";

test("a conflict with the disk offers reload or overwrite", () => {
  const failure = describeSaveError(new ApiError(409, "The file changed on disk."));
  expect(failure.conflict).toBe("changed");
  expect(failure.message).toContain("changed on disk");
});

test("a non-UTF-8 file is not reported as an external change", () => {
  const failure = describeSaveError(new ApiError(409, "not utf-8", "not-utf8"));
  expect(failure.conflict).toBe("changed");
  expect(failure.message).toContain("UTF-8");
  expect(failure.message).not.toContain("changed on disk");
});

test("a deleted file can be recreated and its ETag is forgotten", () => {
  const failure = describeSaveError(new ApiError(404, "File not found."));
  expect(failure).toMatchObject({ conflict: "deleted", forgetEtag: true, tone: "error" });
});

test("other errors keep the server message", () => {
  expect(describeSaveError(new ApiError(403, "Read-only."))).toEqual({ message: "Read-only.", tone: "error" });
  expect(describeSaveError(new Error("offline")).message).toBe("Could not save: offline");
});

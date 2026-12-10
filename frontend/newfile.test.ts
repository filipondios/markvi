import { expect, test } from "bun:test";
import { normalizeNewPath } from "./shared/paths.ts";

test("adds the .md extension and trims spaces and ./", () => {
  expect(normalizeNewPath("idea")).toBe("idea.md");
  expect(normalizeNewPath("  idea  ")).toBe("idea.md");
  expect(normalizeNewPath("./notes/idea")).toBe("notes/idea.md");
  expect(normalizeNewPath("IDEA.MD")).toBe("IDEA.MD");
  expect(normalizeNewPath("my note")).toBe("my note.md");
});

test("collapses repeated slashes", () => {
  expect(normalizeNewPath("a//b///c")).toBe("a/b/c.md");
});

test("rejects empty, hidden, absolute paths or ones that escape the root", () => {
  expect(normalizeNewPath("")).toBeNull();
  expect(normalizeNewPath("   ")).toBeNull();
  expect(normalizeNewPath(".hidden")).toBeNull();
  expect(normalizeNewPath("a/.hidden/b")).toBeNull();
  expect(normalizeNewPath("../outside")).toBeNull();
  expect(normalizeNewPath("a/../b")).toBeNull();
  expect(normalizeNewPath("/etc/passwd")).toBeNull();
  expect(normalizeNewPath("a\\b")).toBeNull();
  expect(normalizeNewPath("folder/")).toBeNull();
});

test("rejects control characters", () => {
  expect(normalizeNewPath("a\u0000b")).toBeNull();
  expect(normalizeNewPath("a\nb")).toBeNull();
});

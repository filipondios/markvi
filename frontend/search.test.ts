import { expect, test } from "bun:test";
import { matchOffsets } from "./search.ts";

test("finds all matches without overlapping", () => {
  expect(matchOffsets("test test test", "test", false)).toEqual([
    { start: 0, end: 4 },
    { start: 5, end: 9 },
    { start: 10, end: 14 },
  ]);
  expect(matchOffsets("aaaa", "aa", false)).toEqual([
    { start: 0, end: 2 },
    { start: 2, end: 4 },
  ]);
  expect(matchOffsets("abc", "", false)).toEqual([]);
  expect(matchOffsets("abc", "z", false)).toEqual([]);
});

// The smart-case rule itself (`isCaseSensitive`) is covered by the shared fixtures.
test("matchOffsets honours the case-sensitive flag", () => {
  expect(matchOffsets("Test test", "test", false)).toHaveLength(2);
  expect(matchOffsets("Test test", "Test", true)).toEqual([{ start: 0, end: 4 }]);
});

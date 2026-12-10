import { expect, test } from "bun:test";
import { isCaseSensitive } from "./shared/case.ts";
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

test("smart case: is case-sensitive only if the query has uppercase", () => {
  expect(isCaseSensitive("test")).toBe(false);
  expect(isCaseSensitive("Test")).toBe(true);
  expect(isCaseSensitive("Ñ")).toBe(true);
  // Any Unicode uppercase letter enables case-sensitive mode, not just Spanish ones:
  // the document, the finder and the server search share this rule.
  for (const upper of ["Ö", "Ä", "Ż", "Ω", "É"]) {
    expect(isCaseSensitive(upper)).toBe(true);
  }

  expect(matchOffsets("Test test", "test", false)).toHaveLength(2);
  expect(matchOffsets("Test test", "Test", true)).toEqual([{ start: 0, end: 4 }]);
});

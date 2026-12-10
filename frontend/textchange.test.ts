import { describe, expect, test } from "bun:test";
import { minimalTextChange } from "./textchange.ts";

const apply = (source: string, change: ReturnType<typeof minimalTextChange>) =>
  source.slice(0, change.from) + change.insert + source.slice(change.to);

describe("minimalTextChange", () => {
  test("does not change ranges when the text is the same", () => {
    expect(minimalTextChange("words", "words")).toEqual({
      from: 5,
      to: 5,
      insert: "",
    });
  });

  test("limits the replacement to the part that changed", () => {
    const before = "first\nparagraph piano\nending";
    const after = "first\nparagraph mango\nending";
    const change = minimalTextChange(before, after);

    expect(change).toEqual({
      from: 16,
      to: 20,
      insert: "mang",
    });
    expect(apply(before, change)).toBe(after);
  });

  test("supports insertions and deletions at the extremes", () => {
    const cases: [string, string][] = [
      ["abc", "Xabc"],
      ["abc", "abcX"],
      ["Xabc", "abc"],
      ["abcX", "abc"],
      ["", "new"],
      ["words", ""],
    ];
    for (const [before, after] of cases) {
      expect(apply(before, minimalTextChange(before, after))).toBe(after);
    }
  });

  test("does not split surrogate pairs when sharing only half of an emoji", () => {
    const smile = "\uD83D\uDE00";
    const grin = "\uD83D\uDE01";
    const cases: [string, string][] = [
      [smile, grin],
      [`a${smile}x`, `a${grin}x`],
      [`${smile}x`, `${smile}y`],
    ];
    for (const [before, after] of cases) {
      const change = minimalTextChange(before, after);
      expect(apply(before, change)).toBe(after);
      expect(before.slice(0, change.from)).not.toMatch(/[\uD800-\uDBFF]$/);
      expect(before.slice(change.to)).not.toMatch(/^[\uDC00-\uDFFF]/);
    }
  });
});

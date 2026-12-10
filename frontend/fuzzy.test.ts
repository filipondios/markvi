import { describe, expect, test } from "bun:test";
import { fuzzyMatch, fuzzySearch, fuzzySearchItems } from "./fuzzy.ts";

describe("fuzzyMatch", () => {
  test("with no query matches any path", () => {
    expect(fuzzyMatch("", "notes/other.md")).toEqual({ score: 0, positions: [] });
  });

  test("returns null if the query is not a subsequence", () => {
    expect(fuzzyMatch("xyz", "notes/other.md")).toBeNull();
    expect(fuzzyMatch("far too long", "short.md")).toBeNull();
  });

  test("finds subsequences and returns their positions", () => {
    const match = fuzzyMatch("fnd", "public/finder.ts");
    expect(match).not.toBeNull();
    expect(match!.positions).toEqual([7, 9, 10]);
  });

  test("ignores case except smart case", () => {
    expect(fuzzyMatch("todo", "TODO.md")?.positions).toEqual([0, 1, 2, 3]);
    expect(fuzzyMatch("TODO", "TODO.md")).not.toBeNull();
    expect(fuzzyMatch("ToDo", "TODO.md")).toBeNull();
  });

  test("rewards contiguous matches and matches at the start of a word", () => {
    const contiguous = fuzzyMatch("abc", "abc.md")!.score;
    const separated = fuzzyMatch("abc", "a-b-c.md")!.score;
    const scattered = fuzzyMatch("abc", "xaxbxc.md")!.score;

    expect(contiguous).toBeGreaterThan(separated);
    expect(separated).toBeGreaterThan(scattered);
  });

  test("rewards the file name over a scattered match", () => {
    const near = fuzzyMatch("other", "notes/other.md")!.score;
    const far = fuzzyMatch("other", "xoxtxhxexr.md")!.score;
    expect(near).toBeGreaterThan(far);
  });
});

describe("fuzzySearch", () => {
  test("with no query keeps the received order", () => {
    expect(fuzzySearch("", ["b.md", "a.md"]).map((result) => result.path)).toEqual([
      "b.md",
      "a.md",
    ]);
  });

  test("multiple words are combined with AND", () => {
    const files = ["notes/other.md", "notes/one.md", "other.md"];
    expect(fuzzySearch("notes other", files).map((result) => result.path)).toEqual([
      "notes/other.md",
    ]);
    expect(fuzzySearch("   ", files)).toHaveLength(3);
  });

  test("merges and sorts the positions of all terms", () => {
    const [result] = fuzzySearch("no other", ["notes/other.md"]);
    expect(result!.positions).toEqual([0, 1, 6, 7, 8, 9, 10]);
  });

  test("filters, sorts by score and keeps the original path", () => {
    const results = fuzzySearch("todo", ["example/TODO.md", "notes/other.md", "README.md"]);
    expect(results.map((result) => result.path)).toEqual(["example/TODO.md"]);
    expect(results[0]!.positions).toEqual([8, 9, 10, 11]);
  });

  test("breaks ties by path when the score is equal", () => {
    const results = fuzzySearch("md", ["b.md", "a.md"]);
    expect(results.map((result) => result.path)).toEqual(["a.md", "b.md"]);
  });
});

describe("fuzzySearchItems", () => {
  test("searches over custom text and returns the original item", () => {
    const items = [
      { title: "Introduction", line: 1 },
      { title: "Installation", line: 10 },
      { title: "Usage", line: 20 },
    ];
    const results = fuzzySearchItems("inst", items, (item) => item.title);
    expect(results.map((result) => result.item.line)).toEqual([10]);
    expect(results[0]!.positions).toEqual([0, 1, 2, 3]);
  });

  test("with no query keeps the order and highlights nothing", () => {
    const items = ["b", "a"];
    expect(fuzzySearchItems("", items, (item) => item)).toEqual([
      { item: "b", score: 0, positions: [] },
      { item: "a", score: 0, positions: [] },
    ]);
  });
});

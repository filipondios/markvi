import { describe, expect, test } from "bun:test";
import { isSafePath } from "./shared/paths.ts";
import { parseStoredTabs, serializeTabs, tabLabels } from "./tabstore.ts";

describe("isSafePath", () => {
  test("accepts relative Markdown paths", () => {
    expect(isSafePath("TODO.md")).toBe(true);
    expect(isSafePath("notes/other note.md")).toBe(true);
    expect(isSafePath("a/b/c.MD")).toBe(true);
  });

  test("rejects paths that should not come from the server", () => {
    expect(isSafePath("")).toBe(false);
    expect(isSafePath("note.txt")).toBe(false);
    expect(isSafePath("/TODO.md")).toBe(false);
    expect(isSafePath("../TODO.md")).toBe(false);
    expect(isSafePath("notes/../../TODO.md")).toBe(false);
    expect(isSafePath(".git/config.md")).toBe(false);
    expect(isSafePath("notes//other.md")).toBe(false);
    expect(isSafePath("notes\\other.md")).toBe(false);
    expect(isSafePath("a\0.md")).toBe(false);
  });
});

describe("parseStoredTabs", () => {
  test("returns an empty list if there is nothing or it is corrupted", () => {
    expect(parseStoredTabs(null)).toEqual([]);
    expect(parseStoredTabs("")).toEqual([]);
    expect(parseStoredTabs("not json")).toEqual([]);
    expect(parseStoredTabs("null")).toEqual([]);
    expect(parseStoredTabs("{}")).toEqual([]);
    expect(parseStoredTabs('{"tabs":"no"}')).toEqual([]);
  });

  test("validates, normalizes and removes duplicates", () => {
    const raw = JSON.stringify({
      tabs: [
        { path: "TODO.md", mode: "edit" },
        { path: "TODO.md", mode: "view" },
        { path: "notes/other.md" },
        { path: "notes/other.md", mode: "other" },
        { path: "../outside.md", mode: "edit" },
        { path: 42, mode: "view" },
        null,
      ],
    });

    expect(parseStoredTabs(raw)).toEqual([
      { path: "TODO.md", mode: "edit" },
      { path: "notes/other.md", mode: "view" },
    ]);
  });
});

describe("serializeTabs", () => {
  test("produces JSON that parseStoredTabs reads back", () => {
    const tabs = [
      { path: "TODO.md", mode: "view" as const },
      { path: "notes/other.md", mode: "edit" as const },
    ];
    expect(parseStoredTabs(serializeTabs(tabs))).toEqual(tabs);
  });
});

describe("tabLabels", () => {
  test("uses the file name if it is not repeated", () => {
    expect(tabLabels(["TODO.md", "notes/other.md"])).toEqual(["TODO.md", "other.md"]);
  });

  test("adds the minimal folder to disambiguate", () => {
    expect(tabLabels(["a/x.md", "b/x.md"])).toEqual(["a/x.md", "b/x.md"]);
    expect(tabLabels(["a/b/x.md", "c/b/x.md"])).toEqual(["a/b/x.md", "c/b/x.md"]);
  });

  test("keeps the root name if there is no folder to add", () => {
    expect(tabLabels(["x.md", "notes/x.md"])).toEqual(["x.md", "notes/x.md"]);
  });
});

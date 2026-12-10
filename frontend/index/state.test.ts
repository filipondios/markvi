import { expect, test } from "bun:test";
import { normalizePath } from "../shared/paths.ts";
import { createDocs, indexFolders } from "./model.ts";
import { createIndexState, reconcileIndexState } from "./state.ts";

test("normalizePath tolerates separators and path prefixes", () => {
  expect(normalizePath("a/b.md")).toBe("a/b.md");
  expect(normalizePath("a\\b.md")).toBe("a/b.md");
  expect(normalizePath("./a.md")).toBe("a.md");
  expect(normalizePath("/a.md")).toBe("a.md");
  expect(normalizePath("")).toBe("");
});

test("createDocs: stable order, no duplicates and with folder and name", () => {
  const docs = createDocs(["b.md", "a/b.md", "a.md", "b.md", "a\\c.md"]);
  expect(docs.map((doc) => doc.path)).toEqual(["a.md", "a/b.md", "a/c.md", "b.md"]);
  expect(docs[1]).toEqual({ path: "a/b.md", dir: "a", name: "b.md" });
  expect(docs[0]!.dir).toBe("");
});

test("indexFolders returns all ancestors without the root", () => {
  expect(indexFolders(["a/b/c.md", "d.md", "a/x.md"])).toEqual(
    new Set(["a", "a/b"]),
  );
  expect(indexFolders(["d.md"])).toEqual(new Set());
});

test("the selection survives a refresh that reorders the documents", () => {
  const state = { ...createIndexState(), selectedPath: "a/b.md" };
  const next = reconcileIndexState(state, ["z.md", "a/b.md", "a.md"]);
  expect(next.selectedPath).toBe("a/b.md");
  expect(reconcileIndexState(state, ["a/b.md", "a.md", "z.md"]).selectedPath).toBe("a/b.md");
});

test("the missing selection jumps to the nearby document: sibling, ancestor, root, null", () => {
  const files = ["a/one.md", "a/sub/two.md", "root.md", "b.md"];
  const base = { ...createIndexState(), selectedPath: "a/sub/two.md" };

  // Sibling in the same folder.
  expect(reconcileIndexState(base, ["a/one.md", "root.md"]).selectedPath).toBe("a/one.md");

  // No siblings: the first in the ancestor folder.
  expect(
    reconcileIndexState(base, ["root.md", "a/other.md"]).selectedPath,
  ).toBe("a/other.md");

  // No ancestor folder with documents: the first global one (ordered by path).
  expect(reconcileIndexState(base, ["root.md", "b.md"]).selectedPath).toBe("b.md");

  // No documents: null.
  expect(reconcileIndexState(base, []).selectedPath).toBeNull();
  expect(reconcileIndexState({ ...base, selectedPath: null }, files).selectedPath).toBeNull();
});

test("the focus is kept if the node exists; otherwise it goes up to the valid parent folder", () => {
  const files = ["a/b.md", "c.md"];
  const base = { ...createIndexState(), focusedNodeId: "a/b.md" };
  expect(reconcileIndexState(base, files).focusedNodeId).toBe("a/b.md");

  // The document disappeared but its folder remains: focus on the folder.
  expect(reconcileIndexState(base, ["a/x.md"]).focusedNodeId).toBe("a");

  // The folder is gone too: go up to a valid folder or null.
  expect(reconcileIndexState(base, ["c.md"]).focusedNodeId).toBeNull();
  expect(
    reconcileIndexState({ ...base, focusedNodeId: "a/b/c.md" }, ["a/x.md"]).focusedNodeId,
  ).toBe("a");
});

test("reconciliation does not touch the filter or the view", () => {
  const state = { ...createIndexState(), filter: "notes", view: "list" as const };
  const next = reconcileIndexState(state, ["a.md"]);
  expect(next.filter).toBe("notes");
  expect(next.view).toBe("list");
});

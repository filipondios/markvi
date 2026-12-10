// Shared state of the index. Reconciliation keeps it consistent with disk after
// each watcher update. Identity by path, never by index.

import { createDocs, indexFolders, type IndexDoc, type IndexView } from "./model.ts";

export interface IndexState {
  /** Active view. */
  view: IndexView;
  /** Selected document, or `null`. It may be a folder that has the focus. */
  selectedPath: string | null;
  /** Element that receives the navigation focus (document or folder, by path). */
  focusedNodeId: string | null;
  /** Temporary filter of the list; not persisted initially. */
  filter: string;
}

export function createIndexState(): IndexState {
  return {
    view: "list",
    selectedPath: null,
    focusedNodeId: null,
    filter: "",
  };
}

/** First document of `docs` whose folder is `dir`, or `null`. */
function firstInDir(docs: readonly IndexDoc[], dir: string): string | null {
  return docs.find((doc) => doc.dir === dir)?.path ?? null;
}

/**
 * Valid document closest to `fromDir`: a sibling from the same folder, if not,
 * the first of an ancestor folder, if not, the first overall. With the empty
 * set, `null`.
 */
function nearestDoc(docs: readonly IndexDoc[], fromDir: string): string | null {
  for (let dir = fromDir; ; dir = dir.slice(0, dir.lastIndexOf("/"))) {
    const doc = firstInDir(docs, dir);
    if (doc) return doc;
    if (!dir) return null;
  }
}

/** Containing folder of a path (`""` at the root). */
function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/**
 * Reconciles the state with the new file list: the selection that still exists
 * is preserved even if the order changes; if it disappeared, it jumps to the
 * valid nearest document. The focus does the same toward the parent folder.
 * Updates `state` in place and returns it: the views keep their reference.
 */
export function reconcileIndexState(
  state: IndexState,
  files: readonly string[],
): IndexState {
  const docs = createDocs(files);
  const folders = indexFolders(files);
  const selected = state.selectedPath;

  let focused = state.focusedNodeId;
  if (focused !== null && !docs.some((doc) => doc.path === focused) && !folders.has(focused)) {
    // The focused node disappeared: the closest valid parent, or nothing.
    let dir = dirOf(focused);
    focused = null;
    while (dir) {
      if (folders.has(dir)) {
        focused = dir;
        break;
      }
      dir = dirOf(dir);
    }
  }

  return Object.assign(state, {
    selectedPath: selected === null || docs.some((doc) => doc.path === selected)
      ? selected
      : nearestDoc(docs, dirOf(selected)),
    focusedNodeId: focused,
  });
}

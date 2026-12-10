// Common document model for the index. The stable identity is the relative
// path (the same one /api/tree returns); never an array index. Imports nothing
// from the DOM: the views and the reconciliation consume it.

import { normalizePath, splitPath } from "../shared/paths.ts";

/** Projection of the document model that the index shows. */
export type IndexView = "list";

export interface IndexDoc {
  /** Normalized relative path (`/` as separator, without `./` or a leading `/`). */
  readonly path: string;
  /** Containing folder; `""` for the root. */
  readonly dir: string;
  /** Base name with extension. */
  readonly name: string;
}

/**
 * Documents of the index, sorted by path: the stable order is what allows
 * "nearest neighbor" and "first/last" not to depend on how the list arrived.
 */
export function createDocs(files: readonly string[]): IndexDoc[] {
  const docs: IndexDoc[] = [];
  for (const raw of new Set(files)) {
    const path = normalizePath(raw);
    if (!path) continue;
    docs.push({ path, ...splitPath(path) });
  }
  return docs.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Folders implied in the paths (all ancestors, root excluded). */
export function indexFolders(files: readonly string[]): Set<string> {
  const folders = new Set<string>();
  for (const doc of createDocs(files)) {
    let dir = doc.dir;
    while (dir) {
      folders.add(dir);
      dir = dir.slice(0, dir.lastIndexOf("/"));
    }
  }
  return folders;
}

// File list used by `[[wiki]]` links and its repainting when the set of files changes.

import { getTree, resolveWikiTargets } from "./api.ts";
import { invalidateWikiLinks, refreshWikiLinks, setLinkResolver } from "./render.ts";
import { content } from "./dom.ts";
import { active, editable, editor } from "./state.ts";

export async function listFiles() {
  const files = await getTree();
  rememberFiles(files);
  return files;
}

// --- [[wiki]] links ---------------------------------------------------------

setLinkResolver(resolveWikiTargets);

// Known files, against which [[wiki]] links are resolved. `null`
// until the first read of the tree.
export let wikiFiles: Set<string> | null = null;
let wikiTimer: ReturnType<typeof setTimeout> | undefined;

/** Stores the file list. If it changes, already-painted links are resolved again. */
function rememberFiles(files: readonly string[]) {
  const first = wikiFiles === null;
  const unchanged =
    wikiFiles !== null && wikiFiles.size === files.length && files.every((f) => wikiFiles!.has(f));
  if (unchanged) return;
  wikiFiles = new Set(files);
  invalidateWikiLinks();
  if (!first) repaintWikiLinks();
}

export async function refreshWikiFiles() {
  try {
    await listFiles();
  } catch {
    // Without a list, [[wiki]] links stay without a target until the next attempt.
  }
}

/** Resolves the view's links again without repainting it (preserves scroll and search). */
function repaintWikiLinks() {
  if (!active || editor || !editable || active.error) return;
  void refreshWikiLinks(content, active.path);
}

/** Creating or deleting a file changes where links point (or whether they break). */
export function scheduleWikiRefresh() {
  clearTimeout(wikiTimer);
  wikiTimer = setTimeout(() => void refreshWikiFiles(), 150);
}

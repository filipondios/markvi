// Visited files (`space + r`, `Ctrl-^`) and the line jump pending after opening a file.

import {
  alternatePath,
  parseRecent,
  recentChoices,
  recordVisit,
  serializeRecent,
} from "./recent.ts";
import { active, editor } from "./state.ts";
import { cursorForLine, referenceY, scrollToSourceLine } from "./reading.ts";
import { listFiles } from "./wikilinks.ts";
import { errorText, notify } from "./status.ts";
import { findTab } from "./tabs.ts";
import { enterEditor, leaveEditor } from "./editing.ts";
let openInNewTab: (path: string) => void = () => {};
/** Opening a new tab is owned by `navigation.ts`, which registers it here. */
export function setOpenInNewTab(opener: (path: string) => void) {
  openInNewTab = opener;
}

const RECENT_KEY = "markvi:recent";

// Visited files, most recent first (for `space + r` and `Ctrl-^`).
export let recent = loadRecent();
function loadRecent() {
  try {
    return parseRecent(localStorage.getItem(RECENT_KEY));
  } catch {
    return [];
  }
}

export function saveRecent() {
  try {
    localStorage.setItem(RECENT_KEY, serializeRecent(recent));
  } catch {
    // Without localStorage the list lives only in memory.
  }
}

export function visit(path: string) {
  recent = recordVisit(recent, path);
  saveRecent();
}

/** `Ctrl-^`: returns to the previous file (the most recent one other than the current). */
export async function alternateFile() {
  let files: string[];
  try {
    files = await listFiles();
  } catch (error) {
    notify(errorText(error), "error", 3000);
    return;
  }

  const path = alternatePath(recentChoices(recent, files), active?.path);
  if (!path) {
    notify("No alternate file", "warn", 2500);
    return;
  }
  openInNewTab(path);
}

// --- Jump to a line (text search results) ----------------

let pendingJump: { path: string; line: number } | undefined;

export function takeJump(path: string) {
  if (pendingJump?.path !== path) return undefined;
  const { line } = pendingJump;
  pendingJump = undefined;
  return line;
}

export function jumpTo(path: string, line: number) {
  const tab = findTab(path);
  if (tab && tab === active && tab.loaded && !tab.error) {
    if (editor) {
      // The editor is reopened at the line: so the cursor ends up where expected.
      const cursor = cursorForLine(editor.view.state.doc.toString(), line);
      leaveEditor();
      tab.cursor = cursor;
      enterEditor(tab, { cursor, screenY: referenceY() });
    } else {
      scrollToSourceLine(line);
    }
    return;
  }

  pendingJump = { path, line };
  openInNewTab(path);
}

// --- Task checkboxes ------------------------------------------------------

export function setRecent(next: typeof recent) {
  recent = next;
}

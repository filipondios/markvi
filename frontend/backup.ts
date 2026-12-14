// Backup of unsaved drafts in `localStorage` (the store itself lives in drafts.ts).

import {
  type WindowLocks,
  createDraftStore,
  decideRecovery,
  holdWindowLock,
  isWindowAlive,
} from "./drafts.ts";
import type { Tab } from "./state.ts";
import { notify } from "./status.ts";

// Backup of unsaved drafts (see drafts.ts): it is written to
// `localStorage` while editing and offered when the file is opened again.
export const windowId =
  globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const windowLocks = ((navigator as { locks?: unknown }).locks ?? null) as WindowLocks | null;
holdWindowLock(windowId, windowLocks);

export const drafts = createDraftStore(
  (() => {
    try {
      return localStorage;
    } catch {
      return null;
    }
  })(),
  {
    owner: windowId,
    onProblem(problem, path) {
      notify(
        problem === "too-large"
          ? `${path} is too large to back up: save often (:w)`
          : "Could not back up unsaved changes: browser storage is full",
        "warn",
        6000,
      );
    },
  },
);
drafts.sweep();

/** Keeps the backup in sync with the tab state. */
export function trackDraft(tab: Tab) {
  // An unloaded tab doesn't yet know if it has changes: its backup is respected.
  if (!tab.loaded) return;
  if (tab.dirty) drafts.save(tab.path, tab.draft, tab.etag ?? null);
  else drafts.clear(tab.path);
}

export async function recoverDraft(tab: Tab, disk: { text: string; etag?: string }) {
  const stored = drafts.load(tab.path);
  if (!stored) return;

  // If the window that saved it is still open, it's an in-progress draft, not a lost one.
  const alive = stored.owner !== windowId && (await isWindowAlive(stored.owner, windowLocks));
  const outcome = decideRecovery(stored, disk, alive);
  if (outcome.kind === "discard") drafts.remove(tab.path);
  if (outcome.kind !== "restore") return;

  tab.draft = outcome.text;
  tab.dirty = true;
  // If the file changed since then, Reload / Overwrite is offered as usual.
  tab.conflict = outcome.stale ? "changed" : undefined;
  tab.recovered = { at: outcome.at, stale: outcome.stale };
  trackDraft(tab);
}

export function announceRecovery(tab: Tab) {
  const info = tab.recovered;
  tab.recovered = undefined;
  if (!info) return;
  const when = new Date(info.at).toLocaleString();
  notify(
    info.stale
      ? `Recovered unsaved changes from ${when}. The file also changed on disk: Reload or Overwrite.`
      : `Recovered unsaved changes from ${when}. :w saves them, :q! discards them.`,
    "warn",
    0,
  );
}

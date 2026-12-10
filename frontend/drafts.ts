// Backup of unsaved drafts in `localStorage`.
//
// What is written in the editor only lives in memory until `:w`: if the browser closes,
// the tab reloads, or the system restarts, it is lost. Here a copy is saved
// (debounced, so it is not written on every keystroke) and, when the file is reopened,
// the user is offered to recover it.
//
// Several windows share `localStorage`. Each window signs its copies with its
// identifier and only deletes its own; a copy whose window is still open is an
// in-progress draft, not one to recover.

export const DRAFT_PREFIX = "markvi:draft:";

const VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface StoredDraft {
  text: string;
  /** ETag of the on-disk file it was written over; `null` if unknown. */
  base: string | null;
  /** Window that saved the copy. */
  owner: string;
  /** Time of the last save (ms since 1970). */
  at: number;
}

export function serializeDraft(draft: StoredDraft): string {
  return JSON.stringify({ v: VERSION, ...draft });
}

/** The `localStorage` content may be corrupt or from another version. */
export function parseDraft(raw: string | null): StoredDraft | null {
  if (!raw) return null;

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;

  const { v, text, base, owner, at } = value as Record<string, unknown>;
  if (v !== VERSION) return null;
  if (typeof text !== "string" || typeof owner !== "string") return null;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  if (base !== null && typeof base !== "string") return null;
  return { text, base, owner, at };
}

export type Recovery =
  /** Nothing to do with the copy. */
  | { kind: "none" }
  /** The copy is no longer useful (the disk has the same content): it is deleted. */
  | { kind: "discard" }
  /** Recover. `stale`: the file changed on disk since the copy was written. */
  | { kind: "restore"; text: string; stale: boolean; at: number };

/**
 * Decides what to do with a copy when opening a file with this disk content.
 * `ownerAlive`: the window that saved it is still open, so the copy is an
 * in-progress draft of that window and is left alone.
 */
export function decideRecovery(
  draft: StoredDraft | null,
  disk: { text: string; etag?: string },
  ownerAlive: boolean,
): Recovery {
  if (!draft || ownerAlive) return { kind: "none" };
  if (draft.text === disk.text) return { kind: "discard" };
  const stale = draft.base === null || draft.base !== disk.etag;
  return { kind: "restore", text: draft.text, stale, at: draft.at };
}

// --- Open windows (Web Locks) ----------------------------------------------------

const WINDOW_LOCK = "markvi-window-";

export interface WindowLocks {
  request(name: string, callback: () => Promise<void>): Promise<unknown>;
  query(): Promise<{ held?: { name?: string }[] }>;
}

/** Holds a lock while the window is open, so other windows know it is alive. */
export function holdWindowLock(id: string, locks: WindowLocks | null | undefined) {
  if (!locks) return;
  // The promise never resolves: the browser releases the lock when the page closes.
  locks.request(`${WINDOW_LOCK}${id}`, () => new Promise<void>(() => {})).catch(() => {});
}

/**
 * Is window `id` still open? Without Web Locks it cannot be known, so the answer is
 * no: with a single open window (the usual case) that is correct.
 */
export async function isWindowAlive(id: string, locks: WindowLocks | null | undefined) {
  if (!locks) return false;
  try {
    const { held } = await locks.query();
    return held?.some((lock) => lock.name === `${WINDOW_LOCK}${id}`) ?? false;
  } catch {
    return false;
  }
}

// --- Storage ----------------------------------------------------------------------

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

export type DraftProblem = "too-large" | "quota";

export interface DraftStoreOptions {
  /** Identifier of this window. */
  owner: string;
  /** Wait after the last keystroke before writing. */
  debounceMs?: number;
  /** Anything longer than this is not copied (`localStorage`'s limit is ~5 M characters). */
  maxChars?: number;
  /** Older copies are deleted on startup. */
  ttlMs?: number;
  /** A copy cannot be saved: warn the user that it is unprotected. */
  onProblem?: (problem: DraftProblem, path: string) => void;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface DraftStore {
  /** Requests saving the copy of `path`; it is written after `debounceMs` without new changes. */
  save(path: string, text: string, base: string | null): void;
  /** Writes everything pending now (when hiding or closing the page). */
  flush(): void;
  /** Deletes the copy if it belongs to this window. Other windows' copies are left alone. */
  clear(path: string): void;
  /** Deletes the copy of `path`, whoever owns it. */
  remove(path: string): void;
  load(path: string): StoredDraft | null;
  /** Deletes expired or unreadable copies. */
  sweep(): void;
}

export function createDraftStore(
  storage: DraftStorage | null,
  options: DraftStoreOptions,
): DraftStore {
  const {
    owner,
    debounceMs = 500,
    maxChars = 1_000_000,
    ttlMs = 30 * DAY_MS,
    onProblem,
    now = Date.now,
    setTimer = (callback, ms) => setTimeout(callback, ms),
    clearTimer = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  } = options;

  const pending = new Map<string, { text: string; base: string | null }>();
  const timers = new Map<string, unknown>();
  /** Copies of this window, written or pending. */
  const owned = new Set<string>();
  /** Last written copy, to avoid repeating identical writes. */
  const written = new Map<string, { text: string; base: string | null }>();
  const warned = new Set<string>();

  const keyOf = (path: string) => `${DRAFT_PREFIX}${path}`;

  const problem = (kind: DraftProblem, path: string) => {
    if (warned.has(path)) return;
    warned.add(path);
    onProblem?.(kind, path);
  };

  function write(path: string, entry: { text: string; base: string | null }) {
    if (!storage) return;
    const previous = written.get(path);
    if (previous && previous.text === entry.text && previous.base === entry.base) return;

    const value = serializeDraft({ ...entry, owner, at: now() });
    try {
      storage.setItem(keyOf(path), value);
    } catch {
      // Quota full: expired copies are freed and it retries once.
      sweep();
      try {
        storage.setItem(keyOf(path), value);
      } catch {
        problem("quota", path);
        return;
      }
    }
    written.set(path, entry);
    warned.delete(path);
  }

  function flushPath(path: string) {
    const handle = timers.get(path);
    if (handle !== undefined) clearTimer(handle);
    timers.delete(path);

    const entry = pending.get(path);
    pending.delete(path);
    if (entry) write(path, entry);
  }

  function sweep() {
    if (!storage) return;
    const stale: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key || !key.startsWith(DRAFT_PREFIX)) continue;
      const draft = parseDraft(storage.getItem(key));
      if (!draft || now() - draft.at > ttlMs) stale.push(key);
    }
    for (const key of stale) {
      try {
        storage.removeItem(key);
      } catch {
        // Without usable storage there is nothing to clean up.
      }
    }
  }

  function drop(path: string) {
    const handle = timers.get(path);
    if (handle !== undefined) clearTimer(handle);
    timers.delete(path);
    pending.delete(path);
    owned.delete(path);
    written.delete(path);
    warned.delete(path);
    try {
      storage?.removeItem(keyOf(path));
    } catch {
      // Writing is no longer possible: the copy will expire on its own.
    }
  }

  return {
    save(path, text, base) {
      if (!storage) return;
      if (text.length > maxChars) {
        // An old copy of this file would be misleading: it belongs to earlier text.
        if (owned.has(path)) drop(path);
        problem("too-large", path);
        return;
      }

      owned.add(path);
      const previous = pending.get(path) ?? written.get(path);
      if (previous && previous.text === text && previous.base === base) return;

      pending.set(path, { text, base });
      const handle = timers.get(path);
      if (handle !== undefined) clearTimer(handle);
      timers.set(
        path,
        setTimer(() => flushPath(path), debounceMs),
      );
    },

    flush() {
      for (const path of [...pending.keys()]) flushPath(path);
    },

    clear(path) {
      if (owned.has(path)) drop(path);
    },

    remove: drop,

    load(path) {
      if (!storage) return null;
      try {
        return parseDraft(storage.getItem(keyOf(path)));
      } catch {
        return null;
      }
    },

    sweep,
  };
}

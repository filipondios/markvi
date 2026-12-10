// Recently opened files. It is an ordered list (most recent
// first) stored in `localStorage`; the stored content may be
// corrupt or old, so it is validated when read.

import { isSafePath } from "./shared/paths.ts";

export const MAX_RECENT = 50;

/** Moves `path` to the front (no duplicates) and trims the list. */
export function recordVisit(list: readonly string[], path: string, max = MAX_RECENT): string[] {
  return [path, ...list.filter((entry) => entry !== path)].slice(0, max);
}

/** The previous file: the most recent one that is not the current one. */
export function alternatePath(list: readonly string[], current?: string): string | undefined {
  return list.find((entry) => entry !== current);
}

export function renameRecent(list: readonly string[], from: string, to: string): string[] {
  const result: string[] = [];
  for (const entry of list) {
    const next = entry === from ? to : entry;
    if (!result.includes(next)) result.push(next);
  }
  return result;
}

export function removeRecent(list: readonly string[], path: string): string[] {
  return list.filter((entry) => entry !== path);
}

/** Recents that still exist, without the current file, from most recent to oldest. */
export function recentChoices(
  list: readonly string[],
  existing: readonly string[],
  current?: string,
): string[] {
  const present = new Set(existing);
  return list.filter((entry) => entry !== current && present.has(entry));
}

export function parseRecent(raw: string | null): string[] {
  if (!raw) return [];

  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(stored)) return [];

  const result: string[] = [];
  for (const entry of stored) {
    if (typeof entry !== "string" || !isSafePath(entry) || result.includes(entry)) continue;
    result.push(entry);
    if (result.length >= MAX_RECENT) break;
  }
  return result;
}

export function serializeRecent(list: readonly string[]) {
  return JSON.stringify(list);
}

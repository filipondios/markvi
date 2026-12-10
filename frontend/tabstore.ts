// Serialization and validation of the tabs stored in `localStorage`.
// The localStorage content may be corrupt or old, so
// everything is checked before trusting it.

import { isSafePath } from "./shared/paths.ts";

export type TabMode = "view" | "edit";

export interface StoredTab {
  path: string;
  mode: TabMode;
}

export function parseStoredTabs(raw: string | null): StoredTab[] {
  if (!raw) return [];

  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!stored || typeof stored !== "object") return [];

  const entries = (stored as { tabs?: unknown }).tabs;
  if (!Array.isArray(entries)) return [];

  const result: StoredTab[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const { path, mode } = entry as { path?: unknown; mode?: unknown };
    if (typeof path !== "string" || !isSafePath(path) || seen.has(path)) continue;
    seen.add(path);
    result.push({ path, mode: mode === "edit" ? "edit" : "view" });
  }

  return result;
}

export function serializeTabs(tabs: readonly StoredTab[]) {
  return JSON.stringify({ tabs });
}

/** Tab labels: the shortest suffix that is not repeated among paths. */
export function tabLabels(paths: readonly string[]): string[] {
  const parts = paths.map((path) => path.split("/"));
  return parts.map((segments, index) => {
    for (let depth = 1; depth <= segments.length; depth++) {
      const candidate = segments.slice(-depth).join("/");
      const unique = parts.every(
        (other, otherIndex) =>
          otherIndex === index || other.slice(-depth).join("/") !== candidate,
      );
      if (unique) return candidate;
    }
    return segments.join("/");
  });
}

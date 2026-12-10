// Backlinks for the current document (`space + b`): lines in other files that
// link to it with `[[wiki]]` or a Markdown link. The server does the
// scan; the preview shows the source file with the block highlighted.

import type { SearchHit, SearchResults } from "./shared/hits.ts";
import { hitRow, hitSelectorOptions } from "./hitselector.ts";
import { createSelector, type Selector } from "./selector.ts";

export interface BacklinksOptions {
  /** File the backlinks are requested for (the active tab). */
  path: () => string | undefined;
  load: (path: string) => Promise<SearchResults>;
  read: (path: string) => Promise<string>;
  /** Opens the source file and jumps to the line. */
  open: (path: string, line: number) => void;
}

export type Backlinks = Selector;

export function createBacklinks(options: BacklinksOptions): Backlinks {
  let truncated = false;

  return createSelector(
    hitSelectorOptions(
      {
        title: "Backlinks",
        placeholder: "Filter backlinks…",
        listLabel: "Backlinks",
        hint: "↑↓ or Ctrl+j/k move · Enter open · Esc close",
        empty: (query) => (query ? "No results." : "No backlinks to this file."),
        async items() {
          const path = options.path();
          if (!path) return [];
          const found = await options.load(path);
          truncated = found.truncated;
          return found.results.map((hit) => ({
            key: `${hit.path}:${hit.line}`,
            // The location is part of the text so it can also be filtered by file.
            label: `${hit.path}:${hit.line} ${hit.text}`,
            data: hit,
          }));
        },
        renderItem(item, positions) {
          const hit: SearchHit = item.data;
          const loc = `${hit.path}:${hit.line}`;
          const offset = loc.length + 1;

          // Without a filter the link itself is highlighted; with a filter, what matches.
          const marked = positions.length
            ? positions
            : hit.matches.flatMap(([from, to]) =>
                Array.from({ length: to - from }, (_, index) => from + index + offset),
              );

          return hitRow(
            loc,
            hit.text,
            marked.filter((position) => position < loc.length),
            marked.filter((position) => position >= offset).map((position) => position - offset),
          );
        },
      },
      {
        read: options.read,
        open: options.open,
        count: (shown, total, more) => (total > 0 ? `${shown}/${total}${more ? "+" : ""}` : ""),
      },
      () => truncated,
    ),
  );
}

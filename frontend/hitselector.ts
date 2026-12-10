// Wiring shared by the grep and backlinks selectors: row, preview and
// block highlighting. Each feature only provides how it loads and how it scores.

import type { SearchHit } from "./shared/hits.ts";
import { renderMarkdown } from "./render.ts";
import { highlight, type SelectorOptions } from "./selector.ts";

/** `grep-loc` / `grep-text` row: the same structure for both selectors. */
export function hitRow(
  loc: string,
  text: string,
  locPositions: readonly number[],
  textPositions: readonly number[],
): HTMLElement {
  const row = document.createElement("span");
  row.className = "grep-row";

  const locNode = document.createElement("span");
  locNode.className = "grep-loc";
  locNode.append(highlight(loc, locPositions));

  const textNode = document.createElement("span");
  textNode.className = "grep-text";
  textNode.append(highlight(text, textPositions));

  row.append(locNode, textNode);
  return row;
}

/** Highlights the deepest block containing the line and centers it in the preview. */
export function markHit(body: HTMLElement, line: number) {
  body.querySelectorAll(".finder-hit").forEach((node) => node.classList.remove("finder-hit"));

  let best: HTMLElement | undefined;
  let bestSpan = Infinity;
  for (const block of body.querySelectorAll<HTMLElement>("[data-line]")) {
    const start = Number(block.dataset.line);
    const end = Number(block.dataset.endLine ?? start);
    if (!(start <= line && line <= end)) continue;
    // The shortest is the deepest (an li inside a ul, etc.).
    if (end - start <= bestSpan) {
      best = block;
      bestSpan = end - start;
    }
  }
  if (!best) return;
  best.classList.add("finder-hit");
  best.scrollIntoView({ block: "center" });
}

export interface HitSelectorDeps {
  read: (path: string) => Promise<string>;
  open: (path: string, line: number) => void;
  count: (shown: number, total: number, truncated: boolean) => string;
}

type HitOptions = Pick<
  SelectorOptions<SearchHit>,
  "title" | "placeholder" | "listLabel" | "hint" | "empty" | "items" | "renderItem"
> &
  Partial<Pick<SelectorOptions<SearchHit>, "query" | "wide">>;

/** Fills in the options that grep and backlinks share without exception. */
export function hitSelectorOptions(
  options: HitOptions,
  deps: HitSelectorDeps,
  isTruncated: () => boolean,
): SelectorOptions<SearchHit> {
  return {
    wide: true,
    ...options,
    previewKey: (item) => item.data.path,
    preview: (item) =>
      deps.read(item.data.path).then((source) => renderMarkdown(source, item.data.path)),
    previewTitle: (item) => `${item.data.path}:${item.data.line}`,
    afterPreview: (item, body) => markHit(body, item.data.line),
    choose: (item) => deps.open(item.data.path, item.data.line),
    count: (shown, total) => deps.count(shown, total, isTruncated()),
  };
}

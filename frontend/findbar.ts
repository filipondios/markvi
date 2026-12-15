// In-document search, link hints and the `/` `:` prompt.

import { altGraph } from "./keynav.ts";
import { isCaseSensitive } from "./shared/case.ts";
import { hintLabels } from "./hints.ts";
import { buildTextMap, matchOffsets, rangeFor } from "./search.ts";
import { bar, content, element, promptBar, promptInput, promptPrefix, statusBar } from "./dom.ts";
import {
  navigationBlocks,
  readingCursorState,
  referenceY,
  scheduleReadingIndicator,
  scrollProgrammatically,
} from "./reading.ts";
import { notify } from "./status.ts";
let runEx: (input: string) => void = () => {};
/** The view prompt does not import the ex commands; `files.ts` registers them. */
export function setExRunner(runner: (input: string) => void) {
  runEx = runner;
}

interface SearchState {
  query: string;
  matches: Range[];
  index: number;
}

interface HintEntry {
  label: string;
  link: HTMLAnchorElement;
  span: HTMLElement;
}

interface HintState {
  entries: HintEntry[];
  typed: string;
  overlay: HTMLElement;
}

let searchState: SearchState | undefined;
export let hints: HintState | undefined;
export let promptMode: "search" | "ex" | undefined;
let promptDirection: 1 | -1 = 1;

const supportsHighlights =
  typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";

export function clearSearch() {
  searchState = undefined;
  if (!supportsHighlights) return;
  CSS.highlights.delete("markvi-search");
  CSS.highlights.delete("markvi-search-current");
}

function paintSearch() {
  if (!supportsHighlights) return;
  if (!searchState) {
    CSS.highlights.delete("markvi-search");
    CSS.highlights.delete("markvi-search-current");
    return;
  }
  CSS.highlights.set("markvi-search", new Highlight(...searchState.matches));
  CSS.highlights.set(
    "markvi-search-current",
    new Highlight(searchState.matches[searchState.index]!),
  );
}

function scrollToMatch(range: Range) {
  const rect = range.getBoundingClientRect();
  const node = range.startContainer;
  const element = node instanceof Element ? node : node.parentElement;
  const source = element?.closest<HTMLElement>("[data-line]");
  if (source) {
    const blocks = navigationBlocks();
    let blockIndex = -1;
    for (const [index, block] of blocks.entries()) {
      if (block.element.contains(source)) blockIndex = index;
    }
    if (blockIndex >= 0) readingCursorState.set(blockIndex, blocks.length);
  }
  scrollProgrammatically(rect.top + scrollY - referenceY());
  scheduleReadingIndicator();
}

function searchDocument(query: string, direction: 1 | -1) {
  clearSearch();

  const { text, spans } = buildTextMap(content);
  const caseSensitive = isCaseSensitive(query);
  const matches: Range[] = [];

  for (const offset of matchOffsets(text, query, caseSensitive)) {
    const range = rangeFor(spans, offset.start, offset.end);
    if (range) matches.push(range);
  }

  if (matches.length === 0) {
    notify(`No matches: ${query}`, "warn", 2500);
    return;
  }

  const y = referenceY() + scrollY;
  let index: number;
  if (direction > 0) {
    index = matches.findIndex((range) => range.getBoundingClientRect().top + scrollY >= y);
    if (index < 0) index = 0;
  } else {
    index = -1;
    for (let position = matches.length - 1; position >= 0; position--) {
      if (matches[position]!.getBoundingClientRect().top + scrollY < y) {
        index = position;
        break;
      }
    }
    if (index < 0) index = matches.length - 1;
  }

  searchState = { query, matches, index };
  paintSearch();
  scrollToMatch(matches[index]!);
  notify(
    `${matches.length} match${matches.length === 1 ? "" : "es"}: ${query}`,
    "ok",
    2500,
  );
}

export function nextMatch(direction: 1 | -1, count: number) {
  if (!searchState) {
    notify("No active search", "warn", 2000);
    return;
  }
  const total = searchState.matches.length;
  searchState.index = ((searchState.index + direction * count) % total + total) % total;
  paintSearch();
  scrollToMatch(searchState.matches[searchState.index]!);
}

export function openHints() {
  if (hints) return;

  const barBottom = bar.getBoundingClientRect().bottom;
  const statusTop = statusBar.getBoundingClientRect().top;
  const links = Array.from(content.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(
    (link) => {
      const rect = link.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > barBottom && rect.top < statusTop;
    },
  );

  if (links.length === 0) {
    notify("No visible links", "warn", 2000);
    return;
  }

  const labels = hintLabels(links.length);
  const overlay = element("div", "", "hint-layer");
  const entries = links.slice(0, labels.length).map((link, index) => {
    const label = labels[index]!;
    const rect = link.getBoundingClientRect();
    const span = element("span", label, "hint");
    span.style.left = `${rect.left}px`;
    span.style.top = `${rect.top}px`;
    overlay.append(span);
    return { label, link, span };
  });

  document.body.append(overlay);
  hints = { entries, typed: "", overlay };
  paintHints();
}

function paintHints() {
  if (!hints) return;
  for (const entry of hints.entries) {
    const visible = entry.label.startsWith(hints.typed);
    entry.span.hidden = !visible;
    entry.span.textContent = entry.label.slice(hints.typed.length);
  }
}

export function closeHints() {
  if (!hints) return;
  hints.overlay.remove();
  hints = undefined;
}

export function handleHintKey(event: KeyboardEvent) {
  if (!hints || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();

  if (event.key === "Escape") {
    closeHints();
    return;
  }
  // Modifier shortcuts don't type letters: AltGr (Ctrl+Alt) does produce them.
  if ((event.ctrlKey || event.metaKey || event.altKey) && !altGraph(event)) return;
  if (event.key.length !== 1) return;

  hints.typed += event.key.toLowerCase();
  const matches = hints.entries.filter((entry) => entry.label.startsWith(hints!.typed));
  if (matches.length === 0) {
    closeHints();
    return;
  }
  if (matches.length === 1 && matches[0]!.label === hints.typed) {
    const link = matches[0]!.link;
    closeHints();
    link.click();
    return;
  }
  paintHints();
}

export function openPrompt(mode: "search" | "ex", direction: 1 | -1 = 1) {
  promptMode = mode;
  promptDirection = direction;
  promptPrefix.textContent = mode === "search" ? (direction > 0 ? "/" : "?") : ":";
  promptInput.value = "";
  promptInput.placeholder =
    mode === "search" ? "Search in document…" : ":e file · :mv · :rm · :q · :w";
  promptBar.hidden = false;
  promptInput.focus();
}

export function closePrompt() {
  promptMode = undefined;
  promptBar.hidden = true;
  promptInput.blur();
}

export function submitPrompt() {
  const value = promptInput.value;
  const mode = promptMode;
  const direction = promptDirection;
  closePrompt();

  if (mode === "search") {
    if (value.trim()) searchDocument(value, direction);
    else clearSearch();
  } else if (mode === "ex") {
    runEx(value);
  }
}

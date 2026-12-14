// Reading cursor and navigation by blocks, headings and source lines in the rendered view.

import {
  type BlockBox,
  interpolateLine,
  lineStartOffset,
  lineStarts,
  pickBlockIndex,
  readingReferenceY,
} from "./lines.ts";
import { createReadingCursor } from "./readingcursor.ts";
import { createViewNav } from "./viewnav.ts";
import { bar, content, element, readingMarker, statusBar } from "./dom.ts";
import { type Tab, active, editable, editor } from "./state.ts";
import { notify, updateStatusPosition } from "./status.ts";

interface BlockEntry extends BlockBox {
  element: HTMLElement;
}

let blockCache: BlockEntry[] | undefined;
let navigationCache: BlockEntry[] | undefined;
let readingElement: HTMLElement | undefined;
// Marked block to restore after a relayout (images, resize) so that the
// explicit cursor doesn't jump to the geometric reference.
let keptCursorElement: HTMLElement | undefined;
export const readingCursorState = createReadingCursor();
export let programmaticScrollTarget: number | undefined;
let readingFrame = 0;

export const viewNav = createViewNav();
/** Reference vertical position: 30% of the content's visible area. */
export function referenceY() {
  const top = bar.getBoundingClientRect().bottom;
  const bottom = statusBar.getBoundingClientRect().top;
  return top + (bottom - top) * 0.3;
}

function blockMap() {
  if (blockCache) return blockCache;

  const map: BlockEntry[] = [];
  for (const element of content.querySelectorAll<HTMLElement>("[data-line]")) {
    const line = Number(element.dataset.line);
    const endLine = Number(element.dataset.endLine ?? element.dataset.line);
    if (!Number.isFinite(line) || !Number.isFinite(endLine)) continue;
    const rect = element.getBoundingClientRect();
    map.push({
      element,
      line,
      endLine,
      top: rect.top + scrollY,
      bottom: rect.bottom + scrollY,
    });
  }
  blockCache = map;
  return map;
}

export function invalidateBlocks() {
  keptCursorElement =
    readingCursorState.index !== undefined && readingElement?.isConnected
      ? readingElement
      : undefined;
  blockCache = undefined;
  navigationCache = undefined;
  readingCursorState.clear();
  if (!readingElement?.isConnected) readingElement = undefined;
}

export const scrollMax = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);

/** Reference position of the reading cursor, shared by index and source line. */
function readingCursorY() {
  return readingReferenceY(
    referenceY() + scrollY,
    statusBar.getBoundingClientRect().top + scrollY,
    scrollY,
    scrollMax(),
  );
}

/** Scrolls and marks the destination so the watchdog doesn't mistake it for the user. */
export function scrollProgrammatically(targetY: number) {
  const destination = Math.min(scrollMax(), Math.max(0, targetY));
  if (Math.abs(scrollY - destination) <= 1) return;
  programmaticScrollTarget = destination;
  scrollTo(0, destination);
  setTimeout(() => {
    if (programmaticScrollTarget === destination) programmaticScrollTarget = undefined;
  }, 100);
}

/** Any repaint that changes blocks must invalidate them and update the indicator. */
export function repainted() {
  invalidateBlocks();
  updateReadingIndicator();
}

function currentNavigationIndex() {
  const blocks = navigationBlocks();
  if (keptCursorElement) {
    const kept = blocks.findIndex((block) => block.element === keptCursorElement);
    keptCursorElement = undefined;
    if (kept >= 0) readingCursorState.set(kept, blocks.length);
  }
  const readingY = readingCursorY();
  const index = readingCursorState.current(blocks, readingY, scrollY, scrollMax());
  return { blocks, index };
}

export function currentBlock() {
  const { blocks, index } = currentNavigationIndex();
  return index < 0 ? undefined : blocks[index];
}

/** Source line of the block that the reading cursor keeps selected. */
export function currentSourceLine() {
  const block = currentBlock();
  if (!block) return undefined;
  const y = readingCursorY();
  // Within the block it interpolates; if the cursor moved to a block that the
  // reference doesn't touch (scroll pinned, click), the line is the block's start line.
  return y >= block.top && y <= block.bottom ? interpolateLine(block, y) : block.line;
}

/** Block under a point on the page; if the point falls in a gap, the previous one. */
function blockAtPoint(clientY: number) {
  const map = blockMap();
  const index = pickBlockIndex(map, clientY + scrollY);
  return index < 0 ? undefined : map[index];
}

/** File line under a point on the page, interpolated within the block. */
export function lineAtPoint(target: Element | null, clientY: number) {
  const y = clientY + scrollY;
  const element = target?.closest<HTMLElement>("[data-line]");
  if (element && content.contains(element)) {
    const line = Number(element.dataset.line);
    const endLine = Number(element.dataset.endLine ?? element.dataset.line);
    if (Number.isFinite(line) && Number.isFinite(endLine)) {
      const rect = element.getBoundingClientRect();
      return interpolateLine(
        { line, endLine, top: rect.top + scrollY, bottom: rect.bottom + scrollY },
        y,
      );
    }
  }
  const block = blockAtPoint(clientY);
  return block ? interpolateLine(block, y) : undefined;
}

export function updateReadingIndicator() {
  const block = !editor && active && editable ? currentBlock() : undefined;
  if (readingElement !== block?.element) {
    readingElement?.classList.remove("reading");
    readingElement = block?.element;
    readingElement?.classList.add("reading");
  }

  if (!block) {
    readingMarker.hidden = true;
    return;
  }

  const contentRect = content.getBoundingClientRect();
  const blockRect = block.element.getBoundingClientRect();
  const viewTop = bar.getBoundingClientRect().bottom + 2;
  const viewBottom = statusBar.getBoundingClientRect().top - 2;
  const style = getComputedStyle(block.element);
  const lineHeight = Number.parseFloat(style.lineHeight);
  const fontSize = Number.parseFloat(style.fontSize);
  const firstLineHeight = Number.isFinite(lineHeight)
    ? lineHeight
    : Number.isFinite(fontSize)
      ? fontSize * 1.65
      : 24;
  // First line of text: the block may have a top border/padding (code, quotes).
  const inset =
    (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.borderTopWidth) || 0);
  const lineTop = blockRect.top + inset;
  const targetY = lineTop < viewTop ? viewTop : Math.min(lineTop, viewBottom - firstLineHeight);
  const y = targetY + Math.max(0, (firstLineHeight - 18) / 2);

  // No smoothing of its own: the 120 ms CSS transition slides the marker and always
  // reaches the destination. On first appearance it's placed without animating.
  const wasHidden = readingMarker.hidden;
  readingMarker.hidden = false;
  if (wasHidden) readingMarker.style.transition = "none";
  readingMarker.style.left = `${contentRect.left + 1}px`;
  readingMarker.style.transform = `translateY(${y}px)`;
  if (wasHidden) {
    void readingMarker.offsetWidth;
    readingMarker.style.transition = "";
  }
}

export function scheduleReadingIndicator() {
  if (readingFrame) return;
  readingFrame = requestAnimationFrame(() => {
    readingFrame = 0;
    updateReadingIndicator();
    updateStatusPosition();
  });
}

export function sourceBlockIndex(line: number, blocks = navigationBlocks()) {
  let index = -1;
  blocks.forEach((block, position) => {
    if (block.line <= line && line <= block.endLine) index = position;
  });
  return index;
}

/** Scrolls the view so that `line` sits on the reference line. */
export function scrollToSourceLine(line: number) {
  const blocks = navigationBlocks();
  const index = sourceBlockIndex(line, blocks);
  const block = blocks[index];
  if (!block) return;

  const span = block.endLine - block.line;
  const ratio = span > 0 ? (line - block.line) / span : 0;
  const y = block.top + (block.bottom - block.top) * ratio;
  readingCursorState.set(index, blocks.length);
  const rect = block.element.getBoundingClientRect();
  const visibleTop = bar.getBoundingClientRect().bottom + 8;
  const visibleBottom = statusBar.getBoundingClientRect().top - 8;
  let delta = y - referenceY();
  if (rect.height <= visibleBottom - visibleTop) {
    if (rect.top < visibleTop) delta = rect.top - visibleTop;
    else if (rect.bottom > visibleBottom) delta = rect.bottom - visibleBottom;
    else delta = 0;
  }
  scrollProgrammatically(scrollY + delta);
  scheduleReadingIndicator();
}

export function cursorForLine(source: string, line: number) {
  const start = lineStartOffset(lineStarts(source), line);
  const end = source.indexOf("\n", start);
  const text = source.slice(start, end < 0 ? source.length : end);
  const offset = text.search(/\S/);
  return offset < 0 ? start : start + offset;
}

function selectedText() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.anchorNode) return "";
  if (!content.contains(selection.anchorNode)) return "";
  return selection.toString().trim();
}

function selectionRange() {
  const node = window.getSelection()?.anchorNode;
  const element = node instanceof Element ? node : node?.parentElement;
  const target = element?.closest<HTMLElement>("[data-line]");
  if (!target || !content.contains(target)) return undefined;
  const line = Number(target.dataset.line);
  const endLine = Number(target.dataset.endLine ?? target.dataset.line);
  return Number.isFinite(line) && Number.isFinite(endLine) ? { line, endLine } : undefined;
}

/** Editor entry cursor: selection if any; otherwise, reading line. */
export function readingCursor(tab: Tab) {
  const text = selectedText();
  if (text) {
    const block = selectionRange() ?? currentBlock();
    if (block) {
      const starts = lineStarts(tab.draft);
      const from = lineStartOffset(starts, block.line);
      const to =
        block.endLine >= starts.length
          ? tab.draft.length
          : lineStartOffset(starts, block.endLine + 1);
      const found = tab.draft.slice(from, to).indexOf(text);
      if (found >= 0) return from + found;
    }
  }
  return cursorForLine(tab.draft, currentSourceLine() ?? 1);
}

/** Navigable blocks: those sharing a height (a list and its first
 * item) are collapsed so that `j`/`k` really advance. */
// Called on every scroll event and every indicator frame: it's reused
// as long as the block map isn't invalidated (it used to be rebuilt in O(N) each time).
export function navigationBlocks() {
  const map = blockMap();
  if (navigationCache) return navigationCache;
  const blocks: BlockEntry[] = [];
  for (const block of map) {
    const last = blocks[blocks.length - 1];
    if (last && Math.abs(last.top - block.top) < 1) blocks[blocks.length - 1] = block;
    else blocks.push(block);
  }
  navigationCache = blocks;
  return blocks;
}

function scrollToBlock(index: number) {
  const blocks = navigationBlocks();
  const block = blocks[index];
  if (!block) return;
  readingCursorState.set(index, blocks.length);

  const rect = block.element.getBoundingClientRect();
  const visibleTop = bar.getBoundingClientRect().bottom + 8;
  const visibleBottom = statusBar.getBoundingClientRect().top - 8;
  const visibleHeight = visibleBottom - visibleTop;
  let delta = 0;
  if (rect.height > visibleHeight || rect.top < visibleTop) delta = rect.top - visibleTop;
  else if (rect.bottom > visibleBottom) delta = rect.bottom - visibleBottom;

  scrollProgrammatically(scrollY + delta);
  scheduleReadingIndicator();
}

export function moveBlock(delta: number) {
  const { blocks, index } = currentNavigationIndex();
  if (blocks.length === 0) return;
  const next = readingCursorState.set(index + delta, blocks.length);
  scrollToBlock(next);
}

export function goTop(count?: number) {
  const blocks = navigationBlocks();
  if (count === undefined) {
    scrollToBlock(0);
    return;
  }
  const index = Math.min(blocks.length, Math.max(1, count)) - 1;
  scrollToBlock(index);
}

export function goBottom(count?: number) {
  const blocks = navigationBlocks();
  if (count === undefined) {
    scrollToBlock(blocks.length - 1);
    return;
  }
  const index = Math.min(blocks.length, Math.max(1, count)) - 1;
  scrollToBlock(index);
}

/** Ctrl-d / Ctrl-u: half a page of scroll and the cursor advances the same, as in
 * Vim; with the scroll pinned the cursor keeps moving. */
export function halfPage(direction: 1 | -1) {
  const top = bar.getBoundingClientRect().bottom;
  const bottom = statusBar.getBoundingClientRect().top;
  const half = (bottom - top) / 2;
  const blocks = navigationBlocks();
  const { index } = currentNavigationIndex();
  if (index < 0) return;

  const targetY = Math.min(scrollMax(), Math.max(0, scrollY + direction * half));
  const wanted = pickBlockIndex(blocks, blocks[index]!.top + direction * half);
  const next = Math.min(
    blocks.length - 1,
    Math.max(0, direction > 0 ? Math.max(wanted, index + 1) : Math.min(wanted, index - 1)),
  );
  readingCursorState.set(next, blocks.length);

  scrollProgrammatically(targetY);
  scheduleReadingIndicator();
}

function headingElements() {
  return Array.from(content.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"));
}

export function currentHeadingLine() {
  const block = currentBlock();
  if (!block) return 1;
  let line = 1;
  for (const heading of headingElements()) {
    const headingLine = Number(heading.dataset.line);
    if (Number.isFinite(headingLine) && headingLine <= block.endLine) line = headingLine;
  }
  return line;
}

export function moveHeading(direction: 1 | -1, count: number) {
  const headings = headingElements();
  if (headings.length === 0) {
    notify("The document has no headings", "warn", 2000);
    return;
  }

  const currentLine = currentSourceLine() ?? 1;
  let headingIndex = -1;
  headings.forEach((heading, position) => {
    if (Number(heading.dataset.line) <= currentLine) headingIndex = position;
  });
  const next = Math.min(headings.length - 1, Math.max(0, headingIndex + direction * count));
  const headingLine = Number(headings[next]!.dataset.line);
  scrollToSourceLine(headingLine);
}

export function setProgrammaticScrollTarget(value: number | undefined) {
  programmaticScrollTarget = value;
}

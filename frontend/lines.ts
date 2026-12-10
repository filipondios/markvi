// Map between the Markdown lines and the rendered blocks. It is separated from the
// DOM so the calculation can be tested without a browser.

export interface SourceLineRange {
  line: number;
  endLine: number;
}

export interface BlockBox extends SourceLineRange {
  top: number;
  bottom: number;
}

export interface LineToken {
  type: string;
  raw: string;
  line?: number;
  endLine?: number;
  tokens?: LineToken[];
  items?: LineToken[];
}

/** Starting position of each line (index 0 = line 1). */
export function lineStarts(source: string): number[] {
  const starts = [0];
  for (let index = 0; index < source.length; index++) {
    if (source.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

export function lineAtOffset(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

export function lineStartOffset(starts: readonly number[], line: number): number {
  const index = Math.min(Math.max(1, line), starts.length) - 1;
  return starts[index] ?? 0;
}

/**
 * Adds `line` and `endLine` to the marked tokens, in document order.
 *
 * `skip` is the leading characters of `source` that the lexer did not see (the front
 * matter): the search starts after them. Without it, a block whose text matches
 * a YAML line would be located inside the front matter.
 */
export function annotateTokenLines(
  tokens: readonly LineToken[],
  source: string,
  skip = 0,
): void {
  // marked normalizes line endings in `raw`; the search is done on a normalized
  // copy so that CRLF does not shift the lines.
  const flat = source.replace(/\r\n?/g, "\n");
  const starts = lineStarts(flat);
  // `skip` is measured in the original text: it is converted to normalized coordinates.
  let cursor = skip > 0 ? source.slice(0, skip).replace(/\r\n?/g, "\n").length : 0;

  for (const token of tokens) {
    // marked-footnote prepends a `footnotes` token whose `raw` ("Footnotes") does
    // not exist in the text: it is not a document block and must not move the cursor.
    if (token.type === "footnotes") continue;

    const found = flat.indexOf(token.raw, cursor);
    // A `raw` that is not in the text does not advance the cursor either: inventing its
    // length would shift all the following blocks.
    if (found < 0) {
      setRange(token, cursor, starts);
      continue;
    }
    setRange(token, found, starts);
    cursor = found + token.raw.length;
    if (token.type === "list") annotateList(token, flat, found, starts);
  }
}

function annotateList(
  list: LineToken,
  source: string,
  start: number,
  starts: readonly number[],
): void {
  let cursor = start;
  for (const item of list.items ?? []) {
    const found = source.indexOf(item.raw, cursor);
    const itemStart = found >= 0 ? found : cursor;
    setRange(item, itemStart, starts);
    cursor = itemStart + item.raw.length;
    annotateChildren(item, source, itemStart, starts);
  }
}

function annotateChildren(
  item: LineToken,
  source: string,
  start: number,
  starts: readonly number[],
): void {
  let cursor = start;
  for (const child of item.tokens ?? []) {
    const found = source.indexOf(child.raw, cursor);
    const childStart = found >= 0 ? found : cursor;
    setRange(child, childStart, starts);
    cursor = childStart + child.raw.length;
    if (child.type === "list") annotateList(child, source, childStart, starts);
  }
}

function setRange(token: LineToken, start: number, starts: readonly number[]): void {
  token.line = lineAtOffset(starts, start);
  token.endLine = lineAtOffset(starts, start + Math.max(0, token.raw.length - 1));
}

/**
 * Removes the leading YAML front matter (`---` … `---` or `...`). Returns the whole
 * text when there is no opening delimiter or the closing one is missing: then
 * the leading `---` is simply a horizontal rule.
 */
export function splitFrontMatter(source: string): string {
  const open = /^---[ \t]*\r?\n/.exec(source);
  if (!open || open.index !== 0) return source;
  const close = /^(?:---|\.\.\.)[ \t]*\r?\n/m.exec(source.slice(open[0].length));
  if (!close) return source;
  return source.slice(open[0].length + close.index + close[0].length);
}

/**
 * Index of the last block whose start is above `y`. Nested blocks
 * come after their container, so the most specific one wins.
 */
export function pickBlockIndex(blocks: readonly BlockBox[], y: number): number {
  if (blocks.length === 0) return -1;

  let index = 0;
  for (const [position, block] of blocks.entries()) {
    if (block.top <= y) index = position;
  }
  return index;
}

/** Interpolates the line within a long block according to the height traveled. */
export function interpolateLine(block: BlockBox, y: number): number {
  const height = block.bottom - block.top;
  const fraction = height > 0 ? Math.min(1, Math.max(0, (y - block.top) / height)) : 0;
  return Math.round(block.line + (block.endLine - block.line) * fraction);
}

export function sourceLineAt(blocks: readonly BlockBox[], y: number): number | undefined {
  const index = pickBlockIndex(blocks, y);
  const block = blocks[index];
  return block ? interpolateLine(block, y) : undefined;
}

/** Gradually moves the reference toward the bottom edge as the scroll runs out. */
export function readingReferenceY(
  reference: number,
  viewportBottom: number,
  scrollTop: number,
  maxScroll: number,
): number {
  if (maxScroll <= 1 || viewportBottom <= reference) return reference;
  const transition = viewportBottom - reference;
  const remaining = maxScroll - scrollTop;
  const progress = Math.min(1, Math.max(0, (transition - remaining) / transition));
  return reference + transition * progress;
}

/** Reading cursor synchronized with the scroll, with progressive start and end. */
export function readingBlockIndex(
  blocks: readonly BlockBox[],
  y: number,
  scrollTop: number,
  maxScroll: number,
  viewportBottom?: number,
): number {
  if (blocks.length === 0) return -1;
  if (maxScroll <= 1) return pickBlockIndex(blocks, y);
  // At the limits the cursor is forced to the ends: the reference line
  // (30 %) would never reach the top/bottom blocks.
  if (scrollTop <= 1) return 0;
  if (maxScroll - scrollTop <= 1) return blocks.length - 1;
  const readingY = viewportBottom === undefined
    ? y
    : readingReferenceY(y, viewportBottom, scrollTop, maxScroll);
  return pickBlockIndex(blocks, readingY);
}

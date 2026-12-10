// Text search in the rendered document. The matches are computed
// on the text of the nodes and converted into `Range`, so that the
// highlighting does not modify the DOM or the block map.

export interface MatchOffset {
  start: number;
  end: number;
}

export interface TextNodeSpan {
  node: Text;
  start: number;
  end: number;
  block: Element | null;
}

export interface TextMap {
  text: string;
  spans: TextNodeSpan[];
}

export function matchOffsets(
  text: string,
  query: string,
  caseSensitive: boolean,
): MatchOffset[] {
  if (!query) return [];

  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: MatchOffset[] = [];

  let index = 0;
  while (index <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, index);
    if (found < 0) break;
    matches.push({ start: found, end: found + needle.length });
    index = found + Math.max(1, needle.length);
  }
  return matches;
}

/**
 * Plain text of the content and map to its nodes. A break is inserted between
 * different blocks so a match does not cross from one paragraph to another;
 * since the break belongs to no node, `rangeFor` discards it.
 */
export function buildTextMap(root: Node): TextMap {
  const spans: TextNodeSpan[] = [];
  let text = "";
  let lastBlock: Element | null = null;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const data = (node as Text).data;
    if (data.length === 0) continue;

    const block = (node as Text).parentElement?.closest("[data-line]") ?? null;
    if (lastBlock !== block) {
      if (text.length > 0) text += "\n";
      lastBlock = block;
    }

    const start = text.length;
    text += data;
    spans.push({ node: node as Text, start, end: text.length, block });
  }

  return { text, spans };
}

function spanAt(
  spans: readonly TextNodeSpan[],
  offset: number,
  accepts: (span: TextNodeSpan) => boolean,
): TextNodeSpan | undefined {
  let low = 0;
  let high = spans.length - 1;
  let found: TextNodeSpan | undefined;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const span = spans[middle]!;
    if (span.start <= offset) {
      found = span;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found && accepts(found) ? found : undefined;
}

export function rangeFor(
  spans: readonly TextNodeSpan[],
  start: number,
  end: number,
): Range | undefined {
  // The spans are ordered and do not overlap: binary search (before, a linear `find`
  // per match, quadratic in large documents with many matches).
  const from = spanAt(spans, start, (span) => start < span.end);
  const to = spanAt(spans, end - 1, (span) => end <= span.end);
  if (!from || !to || from.block !== to.block) return undefined;

  const range = document.createRange();
  range.setStart(from.node, start - from.start);
  range.setEnd(to.node, end - to.start);
  return range;
}

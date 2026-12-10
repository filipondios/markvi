// Heading extraction for the document index. It relies on the marked
// lexer and the line map from `lines.ts`, so it ignores the `#` that
// are inside code blocks and includes setext headings.

import { Marked } from "marked";
import { annotateTokenLines, splitFrontMatter, type LineToken } from "./lines.ts";

export interface Heading {
  level: number;
  text: string;
  line: number;
  endLine: number;
  /** Line of the next heading of equal or higher level, or the end. */
  sectionEnd: number;
}

type HeadingToken = LineToken & { depth?: number; text?: string };

const marked = new Marked();

export function extractHeadings(source: string, stripFrontMatter = true): Heading[] {
  const body = stripFrontMatter ? splitFrontMatter(source) : source;
  const tokens = marked.lexer(body) as unknown as HeadingToken[];
  annotateTokenLines(tokens, source, source.length - body.length);

  const headings: Heading[] = [];
  collect(tokens, headings);
  headings.sort((a, b) => a.line - b.line);

  const lineCount = source.split("\n").length;
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index]!;
    let end = lineCount + 1;
    for (let next = index + 1; next < headings.length; next++) {
      if (headings[next]!.level <= heading.level) {
        end = headings[next]!.line;
        break;
      }
    }
    heading.sectionEnd = end;
  }

  return headings;
}

function collect(tokens: readonly HeadingToken[], headings: Heading[]): void {
  for (const token of tokens) {
    if (token.type === "heading" && token.line !== undefined) {
      headings.push({
        level: token.depth ?? 1,
        text: plainText(token.text ?? ""),
        line: token.line,
        endLine: token.endLine ?? token.line,
        sectionEnd: 0,
      });
    }
    if (token.tokens) collect(token.tokens as HeadingToken[], headings);
    if (token.items) collect(token.items as HeadingToken[], headings);
  }
}

/** Readable text of a heading: removes links, images, code and emphasis. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/[*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

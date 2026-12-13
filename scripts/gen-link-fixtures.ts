/**
 * Generates tests/fixtures/links.json: which links a Markdown document has, according
 * to the real renderer (marked + the wikilink extension). The Rust backlinks
 * (`search::extract_links`, pulldown-cmark) must find the same ones.
 *
 * Usage: bun run scripts/gen-link-fixtures.ts   (or `bun run links:fixtures`)
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Lexer, Marked, type Token } from "marked";
import { splitFrontMatter } from "../frontend/lines.ts";
import { wikilinkExtension } from "../frontend/wikilink.ts";

const marked = new Marked({ extensions: [wikilinkExtension] });

interface Found {
  kind: "wiki" | "markdown";
  target: string;
}

function collect(tokens: readonly Token[], out: Found[]) {
  for (const token of tokens) {
    const any = token as Token & { href?: string; target?: string; tokens?: Token[]; items?: Token[] };
    if (any.type === "wikilink") out.push({ kind: "wiki", target: String(any.target) });
    else if (any.type === "link") out.push({ kind: "markdown", target: String(any.href) });
    // (images are not links: they have their own token type)
    if (any.tokens) collect(any.tokens, out);
    if (any.items) collect(any.items, out);
    if (any.type === "table") {
      const table = token as unknown as { header: { tokens: Token[] }[]; rows: { tokens: Token[] }[][] };
      for (const cell of table.header) collect(cell.tokens, out);
      for (const row of table.rows) for (const cell of row) collect(cell.tokens, out);
    }
  }
}

export function renderedLinks(source: string): Found[] {
  const out: Found[] = [];
  // The renderer drops the front matter before parsing (RenderExtras.frontmatter).
  collect(marked.lexer(splitFrontMatter(source)), out);
  return out;
}

// --- Corpus ---------------------------------------------------------------------

const handwritten: Record<string, string> = {
  plain: "[[Note]] and [a](b.md)",
  "inline-code": "`[[Note]]` and `[a](b.md)` and [[Real]]",
  fence: "```\n[[Note]]\n[a](b.md)\n```\n[[After]]",
  "tilde-fence": "~~~\n[[Note]]\n~~~\n[a](b.md)",
  "indented-code": "text\n\n    [[Note]]\n    [a](b.md)\n\n[[Real]]",
  "indented-code-in-list": "- item\n\n      [[Note]]\n      [a](b.md)\n- [[Real]]",
  "fence-in-blockquote": "> ```\n> [[Note]]\n> [a](b.md)\n> ```\n\n[[Real]]",
  "html-comment": "<!-- [[Note]] [a](b.md) -->\n[[Real]]",
  "html-block": "<div>\n[[Note]]\n</div>\n\n[[Real]]",
  "inline-html": "<span>[[Note]]</span> <b>[a](b.md)</b>",
  escaped: "\\[a](b.md) and \\[\\[Note]] and [\\[Other]]",
  "escaped-bracket-close": "[a\\](b.md)",
  "reference-link": "[a][1] and [b] and [c][]\n\n[1]: one.md\n[b]: two.md\n[c]: three.md",
  "reference-undefined": "[a][nope] and [b]",
  "image-is-not-link": "![alt](img.md) [a](b.md)",
  autolink: "<http://x.com/a.md> and [a](http://x.com/b.md)",
  "angle-destination": "[a](<my file.md>) [b](<x y.md> \"title\")",
  title: "[a](b.md \"title\") [c](d.md 'x') [e](f.md (y))",
  "nested-parens": "[a](b(1).md) [c](d\\).md)",
  "nested-brackets": "[a [b] c](d.md)",
  "link-in-emphasis": "*[a](b.md)* **[[Note]]** ~~[[Gone]]~~",
  heading: "# [[Title]]\n## [a](b.md)",
  "table": "| a | b |\n|---|---|\n| [[Note]] | [a](b.md) |",
  "task-list": "- [ ] [[Todo]]\n- [x] [a](b.md)",
  blockquote: "> [[Note]]\n> [a](b.md)",
  "ordered-list": "1. [[One]]\n2. [a](b.md)",
  "wiki-alias": "[[Note|alias]] [[Note#Head]] [[#Only]] [[ spaced ]]",
  "wiki-invalid": "[[]] [[ ]] [[a[b]] [[a\nb]]",
  "wiki-in-link-text": "[see [[Note]]](b.md)",
  "wiki-in-code-in-link": "[`[[Note]]`](b.md)",
  "link-fragment": "[a](b.md#sec) [c](d.md?x=1) [e](#top)",
  "percent": "[a](my%20file.md) [b](caf%C3%A9.md)",
  "front-matter": "---\ntitle: [[Hidden]]\nlink: [a](hidden.md)\n---\n[[Shown]]",
  "front-matter-unclosed": "---\ntitle: [[Shown]]\n",
  "front-matter-dots": "---\ntitle: [[Hidden]]\n...\n[[Shown]]",
  "front-matter-not-first": "text\n---\ntitle: [[Shown]]\n---",
  "setext-heading": "[[Title]]\n=====\n\n[a](b.md)\n-----",
  "hard-break": "[[One]]  \n[a](b.md)\\\n[[Two]]",
  "link-spanning-lines": "[multi\nline](b.md)",
  "unicode": "[[Ñandú]] [á](ü.md) 😀 [[Emoji😀]]",
  "crlf": "[[One]]\r\n[a](b.md)\r\n```\r\n[[No]]\r\n```\r\n",
  "html-entity": "&lbrack;&lbrack;Note]] [[Real]]",
  "empty-destination": "[a]() [b](<>) [c](.md)",
  "double-backtick": "``[[Note]]`` and ` `` ` [[Real]]",
  "unclosed-fence": "```\n[[Note]]\n[a](b.md)",
  "fence-longer-close": "````\n```\n[[Note]]\n```\n````\n[[Real]]",
  "fence-info-backtick": "``` a`b\n[[Real]]",
  "footnote": "text[^1] [[Note]]\n\n[^1]: see [a](b.md) and [[Foot]]",
};

// Deterministic pseudo-random documents built from fragments that exercise structure.
const fragments = [
  "[[Note]]", "[[Other|alias]]", "[[Dir/Deep#Head]]", "[a](b.md)", "[c](dir/d.md#x)",
  "![img](p.md)", "`[[Code]]`", "`[x](y.md)`", "\\[a](b.md)", "\\[\\[Esc]]", "[ref][1]", "[1]: r.md",
  "<!-- [[C]] -->", "<span>", "</span>", "*", "**", "~~", "> ", "- ", "1. ", "    ", "  ", "# ",
  "```", "~~~", "````", "---", "|", "<http://x.md>", "[[", "]]", "[", "]", "(", ")", "`", "``", "\\",
  " ", " ", " ", "text", "ñ", "😀", "\n", "\n", "\n", "\n\n",
];

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function randomDocument(random: () => number): string {
  const pieces = 3 + Math.floor(random() * 18);
  let text = "";
  for (let i = 0; i < pieces; i++) text += fragments[Math.floor(random() * fragments.length)];
  return text;
}

const cases: { id: string; source: string; links: Found[] }[] = [];
for (const [id, source] of Object.entries(handwritten)) {
  cases.push({ id, source, links: renderedLinks(source) });
}
const random = lcg(20261212);
for (let i = 0; i < 400; i++) {
  const source = randomDocument(random);
  cases.push({ id: `random-${String(i).padStart(3, "0")}`, source, links: renderedLinks(source) });
}

const out = join(import.meta.dir, "..", "tests", "fixtures", "links.json");
await writeFile(out, JSON.stringify({ cases }, null, 2) + "\n");
console.log(`${cases.length} cases -> ${out}`);

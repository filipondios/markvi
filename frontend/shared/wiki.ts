// `[[wiki]]` links: syntax only. Where a link points to is decided by the server
// (`POST /api/resolve`, see `linkcache.ts`). Imports nothing from Node, Bun or the DOM.
//
// Supported syntax:
//   [[Note]]              file by name (without `.md`, case-insensitive)
//   [[folder/Note]]       path suffix, to disambiguate repeated names
//   [[Note#Title]]        section of the file
//   [[#Title]]            section of the document itself
//   [[Note|text]]         different visible text

export interface WikiRef {
  /** File name; empty in `[[#Title]]` (the document itself). */
  target: string;
  /** Section title without `#`; empty if there is none. */
  heading: string;
  /** Alternative visible text; empty if there is none. */
  alias: string;
}

const WIKI_SOURCE = String.raw`\[\[([^\[\]\n|#]*)(?:#([^\[\]\n|]*))?(?:\|([^\[\]\n]*))?\]\]`;

/** A link at the start of the text (for marked's inline tokenizer). */
export const wikiStartRegExp = () => new RegExp(`^${WIKI_SOURCE}`);

/** All the links in a text. */
export const wikiGlobalRegExp = () => new RegExp(WIKI_SOURCE, "g");

/** Converts a match from the previous expressions; `null` if it is not a link. */
export function matchWikiLink(match: RegExpMatchArray): WikiRef | null {
  const ref = {
    target: (match[1] ?? "").trim(),
    heading: (match[2] ?? "").trim(),
    alias: (match[3] ?? "").trim(),
  };
  return ref.target || ref.heading ? ref : null;
}

/** Visible text of the link: the alias or, if not, `Note > Title`. */
export function wikiLabel(ref: WikiRef): string {
  if (ref.alias) return ref.alias;
  if (ref.target && ref.heading) return `${ref.target} > ${ref.heading}`;
  return ref.target || ref.heading;
}

/** Identifier of a title (the same one the render puts in its `id`). */
export function headingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-");
}

/**
 * Joins `base` (folder with a trailing `/` or empty) and a relative path,
 * resolving `.` and `..`. `null` if it leaves the root directory.
 */
export function joinRelative(base: string, relative: string): string | null {
  const stack: string[] = [];
  for (const segment of `${base}${relative}`.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (stack.pop() === undefined) return null;
      continue;
    }
    stack.push(segment);
  }
  return stack.join("/");
}

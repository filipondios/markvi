// `[[wiki]]` links: syntax and name resolution. Imports nothing from Node,
// Bun or the DOM: the client render and the server backlinks share it.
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

const stripMd = (path: string) => path.replace(/\.md$/i, "");

const directoryOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

const lastSegment = (path: string) => path.slice(path.lastIndexOf("/") + 1);

interface Entry {
  file: string;
  /** Lowercased path without `.md`. */
  key: string;
  depth: number;
}

export interface WikiIndex {
  /** File that `target` points to from `from`, or `null` if it does not exist. */
  resolve(target: string, from: string): string | null;
}

/**
 * Index for resolving names. Obsidian-style: it searches by file name or by
 * path suffix; if there are several, the one in the same folder as the origin
 * wins, then the exact path from the root, then the least deep and finally
 * alphabetical order. A path starting with `/`, `./` or `../` is exact.
 */
export function createWikiIndex(files: readonly string[]): WikiIndex {
  const byName = new Map<string, Entry[]>();
  for (const file of files) {
    const key = stripMd(file).toLowerCase();
    const entry = { file, key, depth: file.split("/").length };
    const name = lastSegment(key);
    const list = byName.get(name);
    if (list) list.push(entry);
    else byName.set(name, [entry]);
  }

  return {
    resolve(target, from) {
      let raw = target.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/");
      if (!raw) return from;

      const fromDir = directoryOf(from);
      let exactOnly = false;
      if (raw.startsWith("/")) {
        raw = raw.replace(/^\/+/, "");
        exactOnly = true;
      } else if (raw.startsWith("./") || raw.startsWith("../")) {
        const joined = joinRelative(fromDir, raw);
        if (joined === null) return null;
        raw = joined;
        exactOnly = true;
      }

      const name = stripMd(raw).toLowerCase();
      if (!name) return null;

      const candidates = byName.get(lastSegment(name));
      if (!candidates) return null;

      const sibling = `${fromDir}${name}`.toLowerCase();
      let best: Entry | undefined;
      let bestRank: [number, number, number] = [3, 3, Infinity];

      for (const entry of candidates) {
        const exact = entry.key === name;
        if (!exact && (exactOnly || !entry.key.endsWith(`/${name}`))) continue;

        const rank: [number, number, number] = [
          !exactOnly && entry.key === sibling ? 0 : 1,
          exact ? 0 : 1,
          entry.depth,
        ];
        const better =
          rank[0] - bestRank[0] ||
          rank[1] - bestRank[1] ||
          rank[2] - bestRank[2] ||
          (best ? entry.file.localeCompare(best.file) : -1);
        if (better < 0) {
          best = entry;
          bestRank = rank;
        }
      }

      return best?.file ?? null;
    },
  };
}

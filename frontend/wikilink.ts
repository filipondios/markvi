import type { TokenizerAndRendererExtension } from "marked";
import { matchWikiLink, wikiLabel, wikiStartRegExp } from "./shared/wiki.ts";

// [[wiki]] links (marked extension). The tokenizer only leaves the data in the <a>;
// the target is resolved later on the DOM (`refreshWikiLinks`), because it depends on
// the current file and the file list, which can change without re-rendering.
// `scripts/gen-link-fixtures.ts` also uses it as the reference for the server's backlinks.
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export const wikilinkExtension: TokenizerAndRendererExtension = {
  name: "wikilink",
  level: "inline",
  start(src: string) {
    const index = src.indexOf("[[");
    return index < 0 ? undefined : index;
  },
  tokenizer(src: string) {
    const match = wikiStartRegExp().exec(src);
    const ref = match && matchWikiLink(match);
    if (!match || !ref) return undefined;
    return {
      type: "wikilink",
      raw: match[0],
      target: ref.target,
      heading: ref.heading,
      text: wikiLabel(ref),
    };
  },
  renderer(token) {
    return (
      `<a class="wikilink" data-wiki-target="${escapeHtml(String(token.target))}"` +
      ` data-wiki-heading="${escapeHtml(String(token.heading))}">` +
      `${escapeHtml(String(token.text))}</a>`
    );
  },
};

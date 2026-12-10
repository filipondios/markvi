import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import { Marked } from "marked";
import markedFootnote from "marked-footnote";
import { markedHighlight } from "marked-highlight";
import {
  FILES_PREFIX,
  VIEW_PREFIX,
  normalizeNewPath,
  viewUrl,
} from "./shared/paths.ts";
import {
  createWikiIndex,
  headingSlug,
  joinRelative,
  matchWikiLink,
  wikiLabel,
  wikiStartRegExp,
  type WikiIndex,
} from "./shared/wiki.ts";
import {
  annotateTokenLines,
  splitFrontMatter,
  type LineToken,
} from "./lines.ts";
const marked = new Marked(
  markedHighlight({
    emptyLangClass: "hljs",
    langPrefix: "hljs language-",
    highlight(code, lang) {
      const language = hljs.getLanguage(lang) ? lang : "plaintext";
      return hljs.highlight(code, { language }).value;
    },
  }),
);

// The line attributes are added to each block's HTML. DOMPurify keeps
// them because they are `data-*`.
const blockRenderers = [
  "heading",
  "paragraph",
  "list",
  "listitem",
  "blockquote",
  "code",
  "table",
  "hr",
] as const;
const renderer = marked.defaults.renderer;
if (renderer) {
  const methods = renderer as unknown as Record<
    string,
    (token: LineToken, ...args: unknown[]) => string
  >;
  for (const name of blockRenderers) {
    const original = methods[name];
    if (typeof original !== "function") continue;
    methods[name] = function (this: unknown, token: LineToken, ...args: unknown[]) {
      return addLineAttributes(original.call(this, token, ...args), token);
    };
  }
}

// [[wiki]] links: the tokenizer only leaves the data in the <a>; the target is
// resolved later on the DOM (`refreshWikiLinks`), because it depends on the current
// file and the file list, which can change without re-rendering.
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

marked.use({
  extensions: [
    {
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
    },
  ],
});

let wikiIndex: WikiIndex | null = null;

// --- Sanitization policy ------------------------------------------------------
// The HTML of a foreign `.md` must not be able to change the application's appearance
// (`<style>`, inline styles with fixed positioning) or request data from the user
// (`<form>` and fields): that would be phishing inside a trusted page.
// Task checkboxes (`<input type="checkbox">`) are preserved.
const FORBID_TAGS = ["style", "form", "button", "select", "option", "textarea", "fieldset"];

// Inline styles that load resources, overlay content or execute code.
const RISKY_STYLE = /url\s*\(|@import|expression\s*\(|position\s*:\s*(?:fixed|sticky|absolute)/i;

DOMPurify.addHook("uponSanitizeElement", (node) => {
  if (node.nodeName !== "INPUT") return;
  const type = (node as Element).getAttribute("type")?.toLowerCase();
  if (type !== "checkbox") node.parentNode?.removeChild(node);
});

DOMPurify.addHook("uponSanitizeAttribute", (_node, data) => {
  if (data.attrName === "style" && RISKY_STYLE.test(data.attrValue)) data.keepAttr = false;
});

const SANITIZE_CONFIG = {
  RETURN_DOM_FRAGMENT: true as const,
  FORBID_TAGS,
};

/** List of `.md` files against which the [[wiki]] links are resolved. */
export function setWikiFiles(files: readonly string[]) {
  wikiIndex = createWikiIndex(files);
}

// Render extras (config.toml → app.ts). Since marked extensions cannot be
// unregistered, the footnotes one is only enabled once.
export interface RenderExtrasOptions {
  footnotes: boolean;
  alerts: boolean;
  frontmatter: boolean;
  remoteimages: boolean;
}

let extras: RenderExtrasOptions = {
  footnotes: false,
  alerts: true,
  frontmatter: true,
  remoteimages: false,
};
let footnotesRegistered = false;

export function setRenderOptions(options: RenderExtrasOptions) {
  extras = options;
  if (options.footnotes && !footnotesRegistered) {
    marked.use(markedFootnote());
    footnotesRegistered = true;
  }
}

function addLineAttributes(html: string, token: LineToken): string {
  if (token.line === undefined) return html;
  const endLine = token.endLine ?? token.line;
  return html.replace(
    /^<([a-zA-Z][\w-]*)/,
    `<$1 data-line="${token.line}" data-end-line="${endLine}"`,
  );
}

export interface RenderOptions {
  /** Task checkboxes can be checked. Main view only; previews are inert. */
  interactive?: boolean;
}

export function renderMarkdown(
  source: string,
  path: string,
  options: RenderOptions = {},
): DocumentFragment {
  // Lexed once to annotate the lines before rendering. The marked-highlight
  // hook is also run by hand because we do not go through `parse`.
  // The front matter is removed only for the lexer: the lines are annotated against the
  // original text, so the sync with the editor is not shifted.
  const body = extras.frontmatter ? splitFrontMatter(source) : source;
  const tokens = marked.lexer(body);
  const walk = marked.defaults.walkTokens;
  if (walk) marked.walkTokens(tokens, walk);
  annotateTokenLines(tokens as unknown as LineToken[], source, source.length - body.length);

  // The content of a <template> is inert: images are not requested until it is
  // inserted, already with the URLs rewritten. DOMPurify returns the already clean DOM (in
  // the inert document of the DOMParser) and it is adopted as is: this avoids serializing it
  // to text and parsing it again (−40 % in sanitizing+parsing with a 400 KB document),
  // and also discards the text round-trip that mutation attacks (mXSS) take advantage of.
  const template = document.createElement("template");
  template.content.append(
    DOMPurify.sanitize(marked.parser(tokens), SANITIZE_CONFIG),
  );
  const content = template.content;
  if (!extras.remoteimages) blockRemoteResources(content, path);
  rewriteUrls(content, path);
  refreshWikiLinks(content, path);
  markTaskItems(content, options.interactive === true);
  addHeadingIds(content);
  if (extras.alerts) markAlerts(content);
  markCodeBlocks(content);
  return content;
}

/** Visible title of each GitHub alert. */
const ALERT_TITLES = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
} as const;

/**
 * Converts quotes that start with `> [!NOTE]` into alerts: it removes the marker
 * line and marks the quote with its type. It must run on the clean DOM.
 */
function markAlerts(content: DocumentFragment) {
  for (const quote of content.querySelectorAll("blockquote")) {
    const first = quote.firstElementChild;
    if (!first || first.tagName !== "P") continue;
    const node = first.firstChild;
    const match = node?.nodeType === Node.TEXT_NODE &&
      /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i.exec(node.nodeValue ?? "");
    if (!match) continue;

    node.nodeValue = node.nodeValue!.slice(match[0].length);
    if (!first.textContent?.trim()) first.remove();
    const type = match[1]!.toLowerCase() as keyof typeof ALERT_TITLES;
    quote.classList.add("alert", `alert-${type}`);
    quote.dataset.alert = ALERT_TITLES[type];
  }
}

function resolveUrl(value: string, base: URL) {
  // An absolute path (`/img/a.png`) is interpreted from the root directory.
  const fromRoot = value.startsWith("/") && !value.startsWith("//");
  try {
    return fromRoot ? new URL(`.${value}`, new URL(VIEW_PREFIX, base)) : new URL(value, base);
  } catch {
    return null;
  }
}

// Elements the browser loads only when inserted (without the user pressing
// anything). `<a>` links are not touched: they are only followed on click.
const AUTO_LOADED = "img, source, video, audio, track, image, use";
const RESOURCE_ATTRS = ["src", "poster", "href", "xlink:href"] as const;

function isRemote(value: string, base: URL) {
  const url = resolveUrl(value.trim(), base);
  return url !== null && /^https?:$/.test(url.protocol) && url.origin !== location.origin;
}

/**
 * Removes references to other sites from resources that load on their own. The
 * image is marked (`remote-blocked`) with its alt text and the blocked
 * origin in the title.
 */
function blockRemoteResources(content: DocumentFragment, path: string) {
  const base = new URL(viewUrl(path), location.origin);

  for (const el of content.querySelectorAll(AUTO_LOADED)) {
    let blocked: string | null = null;

    for (const attr of RESOURCE_ATTRS) {
      const value = el.getAttribute(attr);
      if (value !== null && isRemote(value, base)) {
        blocked ??= value;
        el.removeAttribute(attr);
      }
    }

    // `srcset` is a list `url [descriptor], url …`: one remote entry is enough to remove it.
    const srcset = el.getAttribute("srcset");
    if (srcset !== null && srcset.split(",").some((entry) => isRemote(entry.trim().split(/\s+/)[0] ?? "", base))) {
      blocked ??= srcset;
      el.removeAttribute("srcset");
    }

    if (blocked === null) continue;
    el.classList.add("remote-blocked");
    el.setAttribute("title", `Remote content blocked: ${blocked}`);
  }
}

function rewriteUrls(content: DocumentFragment, path: string) {
  const base = new URL(viewUrl(path), location.origin);

  for (const el of content.querySelectorAll("[href], [src]")) {
    const attr = el.hasAttribute("href") ? "href" : "src";
    const url = resolveUrl(el.getAttribute(attr) ?? "", base);
    if (!url) continue;

    const isLink = el.tagName === "A";
    if (url.origin !== location.origin) {
      if (isLink && /^https?:$/.test(url.protocol)) {
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      }
      continue;
    }
    if (!url.pathname.startsWith(VIEW_PREFIX)) continue;

    const rest = url.pathname.slice(VIEW_PREFIX.length);
    const prefix = isLink && /\.md$/i.test(rest) ? VIEW_PREFIX : FILES_PREFIX;
    el.setAttribute(attr, prefix + rest + url.search + url.hash);
  }
}



/** Adds an editorial header to each code block with the detected language. */
function markCodeBlocks(content: DocumentFragment) {
  for (const pre of content.querySelectorAll<HTMLPreElement>("pre")) {
    const code = pre.querySelector("code");
    if (!code) continue;
    const languageClass = Array.from(code.classList).find((name) => name.startsWith("language-"));
    const language = languageClass?.slice("language-".length) || "text";
    pre.classList.add("code-block");
    pre.dataset.language = language.toUpperCase();
  }
}

/** File that would be created when clicking a broken [[wiki]] link, next to the current document. */
function newWikiPath(target: string, from: string) {
  const name = target.trim().replace(/\\/g, "/");
  const rooted = name.startsWith("/");
  const relative = /^\.{1,2}\//.test(name);
  // A bare name (or `./`, `../`) hangs off the document's folder; a path
  // with folders (`a/b`) or a leading `/`, off the root.
  const fromRoot = rooted || (name.includes("/") && !relative);
  const base = fromRoot ? "" : from.slice(0, from.lastIndexOf("/") + 1);
  const joined = joinRelative(base, rooted ? name.slice(1) : name);
  return joined ? normalizeNewPath(joined) : null;
}

/**
 * Resolves the [[wiki]] links in `root`: they point to their file, or are marked as
 * broken and offer to create it. It can be repeated on the same DOM (the file list
 * changed) without re-rendering. With no list yet, they are left without a target.
 */
export function refreshWikiLinks(root: ParentNode, path: string) {
  for (const link of root.querySelectorAll<HTMLAnchorElement>("a.wikilink")) {
    link.classList.remove("missing");
    link.removeAttribute("href");
    link.removeAttribute("title");
    delete link.dataset.wikiCreate;
    if (!wikiIndex) continue;

    const target = link.dataset.wikiTarget ?? "";
    const heading = link.dataset.wikiHeading ?? "";
    const hash = heading ? `#${encodeURIComponent(headingSlug(heading))}` : "";
    const resolved = wikiIndex.resolve(target, path);

    if (resolved) {
      link.href = viewUrl(resolved) + hash;
      link.title = resolved;
      continue;
    }

    link.classList.add("missing");
    const create = newWikiPath(target, path);
    if (!create) continue;
    link.href = viewUrl(create);
    link.dataset.wikiCreate = create;
    link.title = `Create ${create}`;
  }
}

function markTaskItems(content: DocumentFragment, interactive: boolean) {
  for (const box of content.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]')) {
    box.closest("li")?.classList.add("task");
    if (!interactive) continue;
    box.removeAttribute("disabled");
    // Out of the tab order: a click must not leave focus on the checkbox,
    // because with focus on an <input> the view keys (j, k, x…) are ignored.
    box.tabIndex = -1;
  }
}

function addHeadingIds(content: DocumentFragment) {
  const used = new Set(Array.from(content.querySelectorAll("[id]"), (el) => el.id));

  for (const heading of content.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (heading.id) continue;
    const slug = headingSlug(heading.textContent ?? "");
    if (!slug) continue;

    let id = slug;
    for (let n = 1; used.has(id); n++) id = `${slug}-${n}`;
    used.add(id);
    heading.id = id;
  }
}

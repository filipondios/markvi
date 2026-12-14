// Overlay panels opened from the leader: finder, recent files, grep, backlinks and TOC.

import { lineAtOffset, lineStarts } from "./lines.ts";
import { recentChoices } from "./recent.ts";
import { renderMarkdown } from "./render.ts";
import { createBacklinks } from "./backlinks.ts";
import { createFinder } from "./finder.ts";
import { getBacklinks, searchMarkdown } from "./api.ts";
import { createGrep } from "./grep.ts";
import { createSelector, highlight } from "./selector.ts";
import { type Heading, extractHeadings } from "./toc.ts";
import { element } from "./dom.ts";
import { active, config, editor } from "./state.ts";
import {
  currentHeadingLine,
  currentSourceLine,
  cursorForLine,
  navigationBlocks,
  readingCursorState,
  scrollToSourceLine,
} from "./reading.ts";
import { listFiles } from "./wikilinks.ts";
import { jumpTo, recent } from "./history.ts";
import { createFile } from "./files.ts";
import { openInNewTab, readText } from "./navigation.ts";

export const finder = createFinder({
  list: listFiles,
  read: readText,
  open(path) {
    openInNewTab(path);
  },
  // With no matches, `Enter` creates the file with what was typed.
  create(path) {
    void createFile(path, "new");
  },
});

export const recents = createFinder({
  async list() {
    return recentChoices(recent, await listFiles(), active?.path);
  },
  read: readText,
  open(path) {
    openInNewTab(path);
  },
  title: "Recent files",
  placeholder: "Recent files…",
  listLabel: "Recent files",
  emptyText: "No recent files.",
});

export const grep = createGrep({
  async search(query, signal) {
    return searchMarkdown(query, signal);
  },
  read: readText,
  open: jumpTo,
});

export const backlinks = createBacklinks({
  path: () => active?.path,
  async load(path) {
    return getBacklinks(path);
  },
  read: readText,
  open: jumpTo,
});

export const anyModalOpen = () =>
  finder.isOpen || recents.isOpen || grep.isOpen || backlinks.isOpen || toc.isOpen;

export const toc = createSelector<Heading>({
  title: "Table of contents",
  placeholder: "Go to heading…",
  listLabel: "Headings",
  hint: "↑↓ or Ctrl+j/k move · Enter go · Esc close",
  empty: (query) => (query ? "No results." : "The document has no headings."),
  items() {
    if (!active) return [];
    const source = editor ? editor.view.state.doc.toString() : active.draft;
    return extractHeadings(source, config.render.frontmatter).map((heading) => ({
      key: String(heading.line),
      label: heading.text,
      data: heading,
    }));
  },
  initial(items) {
    if (items.length === 0) return 0;
    let line: number;
    if (editor) {
      const source = editor.view.state.doc.toString();
      line = lineAtOffset(lineStarts(source), editor.view.state.selection.main.head);
    } else {
      line = currentSourceLine() ?? currentHeadingLine();
    }
    let index = 0;
    items.forEach((item, position) => {
      if (item.data.line <= line) index = position;
    });
    return index;
  },
  renderItem(item, positions) {
    const heading = item.data;
    const row = element("span", "", "toc-row");
    row.style.setProperty("--toc-depth", String(heading.level - 1));
    const level = element("span", `h${heading.level}`, "toc-level");
    const title = element("span", "", "toc-title");
    title.append(highlight(item.label, positions));
    row.append(level, title);
    return row;
  },
  preview(item) {
    if (!active) return "";
    const heading = item.data;
    const blocks = navigationBlocks();
    let blockIndex = -1;
    blocks.forEach((block, index) => {
      if (block.line <= heading.line && heading.line <= block.endLine) blockIndex = index;
    });
    if (blockIndex >= 0) readingCursorState.set(blockIndex, blocks.length);
    const source = editor ? editor.view.state.doc.toString() : active.draft;
    const lines = source.split("\n");
    const section = lines.slice(heading.line - 1, heading.sectionEnd - 1);
    const truncated = section.length > 200;
    const fragment = renderMarkdown(section.slice(0, 200).join("\n"), active.path);
    if (truncated) fragment.append(element("p", "muted", "…"));
    return fragment;
  },
  previewTitle(item) {
    return item.label;
  },
  choose(item) {
    const heading = item.data;
    if (editor) {
      const offset = cursorForLine(editor.view.state.doc.toString(), heading.line);
      editor.view.dispatch({ selection: { anchor: offset }, scrollIntoView: true });
      editor.view.focus();
      return;
    }
    scrollToSourceLine(heading.line);
  },
  count(shown, total) {
    return total > 0 ? `${shown}/${total}` : "";
  },
});

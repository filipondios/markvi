// Global keyboard and mouse listeners. Importing this module registers them.

import { VIEW_PREFIX } from "./shared/paths.ts";
import { viewKeyOf } from "./keynav.ts";
import { isModifierKey } from "./keys.ts";
import { content, promptInput, statusVim } from "./dom.ts";
import { active, config, editable, editor, isLeaderKey, listNav, tabs } from "./state.ts";
import { drafts } from "./backup.ts";
import {
  cursorForLine,
  lineAtPoint,
  navigationBlocks,
  readingCursorState,
  scheduleReadingIndicator,
  sourceBlockIndex,
  viewNav,
} from "./reading.ts";
import { closePrompt, handleHintKey, hints, promptMode, submitPrompt } from "./findbar.ts";
import { setText } from "./status.ts";
import { alternateFile } from "./history.ts";
import { commitTask, taskBoxOf } from "./taskview.ts";
import { createFile, paintViewPending, runViewCommand } from "./files.ts";
import { currentPath, pathFromUrl } from "./tabs.ts";
import { enterEditor } from "./editing.ts";
import {
  goIndex,
  indexList,
  openInCurrentTab,
  openInNewTab,
  pushUrl,
  restoreFromUrl,
  runIndexCommand,
  scrollToHash,
} from "./navigation.ts";
import { anyModalOpen } from "./panels.ts";
import { hideWhichKey, leader, scheduleWhichKey } from "./leader.ts";

document.addEventListener("click", () => {
  if (leader.active) leader.cancel();
});

document.addEventListener("click", (event) => {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!(link instanceof HTMLAnchorElement)) return;
  if ((link.target && link.target !== "_self") || link.hasAttribute("download")) return;

  // [[Link]] to a file that does not exist: it is offered to create it.
  const create = link.dataset.wikiCreate;
  if (create) {
    event.preventDefault();
    if (confirm(`${create} does not exist. Create it?`)) void createFile(create, "current");
    return;
  }

  const url = new URL(link.href);
  if (url.origin !== location.origin) return;

  if (url.pathname === "/") {
    event.preventDefault();
    goIndex();
    return;
  }
  if (!url.pathname.startsWith(VIEW_PREFIX)) return;

  const path = pathFromUrl(url);
  if (!path) return;

  event.preventDefault();
  if (active && active.path === path && !editor) {
    pushUrl(url);
    scrollToHash();
    return;
  }
  if (currentPath() === null) openInNewTab(path, url);
  else openInCurrentTab(path, url);
});

// Double click on a block: opens the editor at the line of that point and leaves the
// cursor at the same height under the pointer.
content.addEventListener("dblclick", (event) => {
  if (editor || !active || !editable || event.button !== 0) return;
  if (promptMode || hints) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  const target = event.target instanceof Element ? event.target : null;
  // A link already navigates on the first click; the editor isn't opened on top.
  if (target?.closest("a[href]")) return;
  // Checkboxes already react to the click: the double click doesn't open the editor.
  if (taskBoxOf(target)) return;
  const line = lineAtPoint(target, event.clientY);
  if (line === undefined) return;

  event.preventDefault();
  window.getSelection()?.removeAllRanges();
  enterEditor(active, {
    cursor: cursorForLine(active.draft, line),
    screenY: event.clientY,
  });
});

// Task checkboxes. Without focus (mousedown canceled) so that the view's
// keys keep working; the click writes the change to the file.
content.addEventListener("mousedown", (event) => {
  if (taskBoxOf(event.target)) event.preventDefault();
});

content.addEventListener("click", (event) => {
  const box = taskBoxOf(event.target);
  if (!box) return;
  const item = box.closest<HTMLElement>("li.task");
  if (!item || editor || !active || !editable) {
    event.preventDefault();
    return;
  }
  void commitTask(item);
});

// Single click: places the reading marker on that line and scrolls the view if
// needed. Links, active selections and the first click of a
// double click are excluded (so as not to move the marker before opening the editor).
content.addEventListener("click", (event) => {
  if (editor || !active || !editable || event.button !== 0) return;
  if (promptMode || hints) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  // The second click of a double click opens the editor (dblclick): it isn't moved twice.
  if (event.detail > 1) return;

  const target = event.target instanceof Element ? event.target : null;
  // Links navigate on the first click; we don't reassign the marker.
  if (target?.closest("a[href]")) return;
  if (taskBoxOf(target)) return;
  // An in-progress selection cancels the click: the user is dragging text.
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed) return;

  const line = lineAtPoint(target, event.clientY);
  if (line === undefined) return;

  // The point is already in view: the cursor is set without scrolling the page.
  const index = sourceBlockIndex(line);
  if (index < 0) return;
  readingCursorState.set(index, navigationBlocks().length);
  scheduleReadingIndicator();
});

window.addEventListener("popstate", () => {
  restoreFromUrl();
});

// Link hints capture keys before the rest of the view.
document.addEventListener("keydown", handleHintKey, true);

promptInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    submitPrompt();
  } else if (event.key === "Escape") {
    event.preventDefault();
    closePrompt();
  }
});

// The backup is written with a delay: on hiding or closing the page the
// pending data is written without waiting.
window.addEventListener("pagehide", () => drafts.flush());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") drafts.flush();
});

window.addEventListener("beforeunload", (event) => {
  drafts.flush();
  if (!tabs.some((tab) => tab.dirty)) return;
  event.preventDefault();
  event.returnValue = "";
});

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement) || !target.isConnected) return false;
  if (target.isContentEditable) return true;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

// The leader also works in the editor's Normal mode. It is intercepted in
// capture so that Vim doesn't receive the space or the sequence keys.
document.addEventListener(
  "keydown",
  (event) => {
    if (!editor || event.isComposing) return;

    const target = event.target;
    if (!(target instanceof Node) || !editor.view.dom.contains(target)) return;
    if (target instanceof Element && target.closest(".cm-vim-panel")) return;

    if (
      !leader.active &&
      event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      (event.key === "^" || event.key === "6") &&
      editor.vimStatus().mode === "normal"
    ) {
      event.preventDefault();
      event.stopPropagation();
      void alternateFile();
      return;
    }

    if (leader.active) {
      if (isModifierKey(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      hideWhichKey();
      const result = leader.feed(event.key);
      if (result === "pending") scheduleWhichKey();
      return;
    }

    if (isLeaderKey(event) && editor.vimStatus().mode === "normal") {
      event.preventDefault();
      event.stopPropagation();
      leader.start();
      scheduleWhichKey();
    }
  },
  true,
);

document.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (anyModalOpen() || promptMode || hints) return;

  const target = event.target;
  const inEditor = editor?.view.dom.contains(target as Node) ?? false;
  if (inEditor || isTypingTarget(target)) return;

  if (leader.active) {
    if (isModifierKey(event.key)) return;
    event.preventDefault();
    hideWhichKey();
    const result = leader.feed(event.key);
    if (result === "pending") scheduleWhichKey();
    return;
  }

  if (isLeaderKey(event)) {
    event.preventDefault();
    leader.start();
    scheduleWhichKey();
    return;
  }

  // `[keymap.view]`: another key can act as `j`, `k`, `a`... (without modifiers).
  const plain = !event.altKey && !event.ctrlKey && !event.metaKey;
  const viewKey = plain ? (config.viewRemap[event.key] ?? event.key) : event.key;

  // Index: the list has its own keyboard machine, independent of the
  // document's (`viewNav` is still dedicated to the rendered view).
  if (!active && !editor && indexList) {
    const command = listNav.handle(viewKeyOf(event, viewKey));
    setText(statusVim, listNav.pending);
    if (command) {
      event.preventDefault();
      runIndexCommand(command);
      return;
    }
    if (listNav.pending) {
      event.preventDefault();
      return;
    }
  }

  if (!editor && editable && active) {
    const command = viewNav.handle(viewKeyOf(event, viewKey));
    paintViewPending();

    if (command) {
      event.preventDefault();
      runViewCommand(command);
      return;
    }
    if (viewNav.pending) {
      event.preventDefault();
      return;
    }
  }

  if (event.altKey || event.ctrlKey || event.metaKey) return;

  const key = viewKey.toLowerCase();
  if ((key === "a" || key === "i") && !editor && editable && active) {
    event.preventDefault();
    enterEditor(active);
  }
});

// Status bar: mode, path, messages, actions and line counter; also the theme switch.

import { lineStarts } from "./lines.ts";
import { isDark } from "./config.ts";
import { vimModeLabel, vimStatusText } from "./vimui.ts";
import {
  bar,
  statusActions,
  statusBar,
  statusDirty,
  statusMessage,
  statusMode,
  statusPath,
  statusPosition,
  statusState,
  statusTasks,
  statusVim,
  themePreference,
} from "./dom.ts";
import { type Tab, active, config, editable, editor, listNav, loading } from "./state.ts";
import { currentSourceLine, viewNav } from "./reading.ts";
import { taskCounts } from "./taskview.ts";
import { discardChanges, recreateTab, reloadTab, saveDraft } from "./editing.ts";
import { closeTab, showTab } from "./navigation.ts";

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

// --- Recent files and alternating -----------------------------------------

// Changing a CSS variable on <html> invalidates the style of the whole document, and
// this function runs on every ResizeObserver notification: only if they change.
let barHeight = -1;
let statusHeight = -1;
export function syncLayoutMetrics() {
  const bh = bar.offsetHeight;
  const sh = statusBar.offsetHeight;
  if (bh !== barHeight) {
    barHeight = bh;
    document.documentElement.style.setProperty("--bar-height", `${bh}px`);
  }
  if (sh !== statusHeight) {
    statusHeight = sh;
    document.documentElement.style.setProperty("--status-height", `${sh}px`);
  }
}

type StatusTone = "ok" | "warn" | "error";

interface StatusAction {
  label: string;
  run: () => void;
}

let transient: { message: string; tone: StatusTone } | undefined;
let transientTimer: ReturnType<typeof setTimeout> | undefined;

export function notify(message: string, tone: StatusTone = "ok", timeout = 4000) {
  if (transientTimer !== undefined) clearTimeout(transientTimer);
  transient = { message, tone };
  transientTimer =
    timeout > 0
      ? setTimeout(() => {
          transient = undefined;
          transientTimer = undefined;
          renderStatus();
        }, timeout)
      : undefined;
  renderStatus();
}

function statusActionsFor(tab: Tab): StatusAction[] {
  if (tab.conflict === "changed") {
    return [
      { label: "Reload", run: () => void reloadTab(tab, { discard: true }) },
      { label: "Overwrite", run: () => void saveDraft(tab, { force: true }) },
    ];
  }
  if (tab.conflict === "deleted") {
    const actions: StatusAction[] = [
      { label: "Recreate file", run: () => void recreateTab(tab) },
    ];
    actions.push(
      tab.dirty
        ? { label: "Discard changes", run: () => discardChanges(tab) }
        : { label: "Close tab", run: () => closeTab(tab) },
    );
    return actions;
  }
  if (tab.error) {
    return [{ label: "Retry", run: () => void showTab(tab) }];
  }
  return [];
}

// `renderStatus` runs on every keystroke in the editor: buttons are only
// rebuilt if the labels change; the click always uses the current action.
let statusActionList: StatusAction[] = [];
let statusActionKey = "";

function renderStatusActions(actions: StatusAction[]) {
  statusActionList = actions;
  const key = actions.map((action) => action.label).join("\u0000");
  if (key === statusActionKey) return;
  statusActionKey = key;
  statusActions.replaceChildren(
    ...actions.map((action, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = action.label;
      button.dataset.primary = String(index === 0);
      button.addEventListener("click", () => {
        statusActionList[index]?.run();
        editor?.view.focus();
      });
      return button;
    }),
  );
}

export function setText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

// `ln N/M` is repainted on every scroll frame: don't traverse the whole document each time.
let lineCountText = "";
let lineCountValue = 1;
function totalLines(text: string) {
  if (text !== lineCountText) {
    lineCountText = text;
    lineCountValue = lineStarts(text).length;
  }
  return lineCountValue;
}

export function updateStatusPosition() {
  let text = "";

  if (editor) {
    const state = editor.view.state;
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    text = `${line.number}:${head - line.from + 1}`;
  } else if (active && editable) {
    const total = totalLines(active.draft);
    const line = currentSourceLine() ?? 1;
    text = `ln ${line}/${total}`;
  }

  if (statusPosition.textContent !== text) statusPosition.textContent = text;

  const tasks =
    !editor && active && editable && taskCounts.total > 0
      ? `${taskCounts.done}/${taskCounts.total}`
      : "";
  setText(statusTasks, tasks);
}

export function paintVimStatus() {
  if (!editor) {
    statusVim.textContent = "";
    return;
  }

  const status = editor.vimStatus();
  setText(statusMode, vimModeLabel(status.mode));
  if (statusMode.dataset.mode !== status.mode) statusMode.dataset.mode = status.mode;
  setText(statusVim, vimStatusText(status));
  updateStatusPosition();
}

export function renderStatus() {
  const tab = active;
  const mode = editor ? editor.vimStatus().mode : tab ? "view" : "index";
  setText(statusMode, editor ? vimModeLabel(mode) : tab ? "View" : "Index");
  if (statusMode.dataset.mode !== mode) statusMode.dataset.mode = mode;
  setText(
    statusVim,
    editor ? vimStatusText(editor.vimStatus()) : !active ? listNav.pending : viewNav.pending,
  );
  setText(statusPath, tab ? tab.path : "");
  statusDirty.hidden = !tab?.dirty;

  let state = "Ready";
  let tone: StatusTone = "ok";
  let message = "";

  if (loading) {
    state = "Loading";
  } else if (tab) {
    if (tab.conflict === "changed") {
      state = "Conflict";
      tone = "warn";
      message = "The file changed on disk.";
    } else if (tab.conflict === "deleted") {
      state = "File deleted";
      tone = "error";
      message = "The file no longer exists.";
    } else if (tab.error) {
      state = "Error";
      tone = "error";
      message = tab.error;
    } else if (tab.dirty) {
      state = "Unsaved";
      tone = "warn";
    } else {
      state = "Saved";
    }
  }

  if (transient) {
    message = transient.message;
    tone = transient.tone;
  }

  setText(statusState, state);
  if (statusState.dataset.tone !== tone) statusState.dataset.tone = tone;
  setText(statusMessage, message);
  if (statusMessage.dataset.tone !== tone) statusMessage.dataset.tone = tone;
  if (statusMessage.title !== message) statusMessage.title = message;

  updateStatusPosition();
  renderStatusActions(tab ? statusActionsFor(tab) : []);
}

export function setTheme() {
  editor?.setDark(isDark(config, themePreference.matches));
}

themePreference.addEventListener("change", setTheme);

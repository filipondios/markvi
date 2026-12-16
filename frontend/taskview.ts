// Task checkboxes of the rendered view.

import { renderMarkdown } from "./render.ts";
import { toggleTask } from "./tasks.ts";
import { content, element } from "./dom.ts";
import { type Tab, active, editable, editor } from "./state.ts";
import { trackDraft } from "./backup.ts";
import { currentBlock, invalidateBlocks } from "./reading.ts";
import { notify, setTaskCounts, updateStatusPosition } from "./status.ts";
import { syncTabState, updateChrome } from "./tabs.ts";

let save: (tab: Tab) => Promise<boolean> = async () => false;
/** Saving is owned by `editing.ts`, which registers it (this module must not import it). */
export function setTaskSaver(saver: (tab: Tab) => Promise<boolean>) {
  save = saver;
}

// Checkboxes of the rendered view: checked / total.
export let taskCounts = { done: 0, total: 0 };

export function taskBoxOf(target: EventTarget | null) {
  if (!(target instanceof HTMLInputElement) || target.type !== "checkbox") return null;
  return target.closest("li.task") ? target : null;
}

function refreshTaskCounts() {
  const boxes = content.querySelectorAll<HTMLInputElement>('li.task input[type="checkbox"]');
  let done = 0;
  boxes.forEach((box) => {
    if (box.checked) done++;
  });
  taskCounts = { done, total: boxes.length };
  setTaskCounts(done, boxes.length);
}

/** Paints the rendered view with active checkboxes. */
export function paintView(tab: Tab) {
  content.replaceChildren(renderMarkdown(tab.draft, tab.path, { interactive: true }));
  refreshTaskCounts();
}

/** Toggles the checkbox of line `item` and saves it with the tab's ETag. */
export async function commitTask(item: HTMLElement) {
  const tab = active;
  if (!tab || editor || !editable) return;

  const line = Number(item.dataset.line);
  const box = item.querySelector<HTMLInputElement>('input[type="checkbox"]');
  const result = Number.isInteger(line) ? toggleTask(tab.draft, line) : null;
  if (!result) {
    // The view and the text don't match: it's repainted from the draft.
    notify("Could not toggle the task", "warn", 2500);
    paintView(tab);
    invalidateBlocks();
    updateStatusPosition();
    return;
  }

  const wasDirty = tab.dirty;
  tab.draft = result.text;
  tab.dirty = tab.draft !== tab.raw;
  if (box) box.checked = result.checked;
  refreshTaskCounts();
  updateChrome();
  syncTabState();
  trackDraft(tab);

  // With unsaved changes nothing is written: everything else would be saved too.
  if (wasDirty) {
    notify("Task updated. You have unsaved changes: :w to save", "warn", 3000);
    return;
  }
  await save(tab);
}

/** `x`: toggles the task under the reading cursor. */
export function toggleSelectedTask() {
  const element = currentBlock()?.element;
  const item = element
    ? (element.closest<HTMLElement>("li.task") ?? element.querySelector<HTMLElement>(":scope > li.task"))
    : null;
  if (!item) {
    notify("No task at the cursor", "warn", 2000);
    return;
  }
  void commitTask(item);
}

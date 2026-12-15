// Editor sessions (enter and leave) and saving, reloading and recovering a tab's content.

import { lineAtOffset, lineStarts } from "./lines.ts";
import { renderMarkdown } from "./render.ts";
import { fileUrl } from "./shared/paths.ts";
import { ApiError, api } from "./api.ts";
import type { EditorExitOptions } from "./editor.ts";
import { content, element, statusVim } from "./dom.ts";
import {
  type Tab,
  active,
  config,
  editable,
  editor,
  nextRequest,
  request,
  setEditable,
  setEditor,
  setLoading,
  viewNav,
} from "./state.ts";
import { trackDraft } from "./backup.ts";
import {
  invalidateBlocks,
  readingCursor,
  referenceY,
  repainted,
  scrollToSourceLine,
  updateReadingIndicator,
} from "./reading.ts";
import { clearSearch, closeHints } from "./findbar.ts";
import { describeSaveError } from "./saveerror.ts";
import { notify, paintVimStatus, setTheme } from "./status.ts";
import { paintView, setTaskSaver } from "./taskview.ts";
import { persistTabs, renderTabs, syncTabState, updateChrome } from "./tabs.ts";
import type { FileCommand } from "./excommands.ts";

type EditorModule = typeof import("./editor.ts");
let editorModule: EditorModule | undefined;
let editorLoading: Promise<EditorModule> | undefined;
let vimStatusTimer: ReturnType<typeof setInterval> | undefined;

// Navigation and file commands are owned by other modules; they register here so
// this module does not have to import them (which would close an import cycle).
interface NavigationActions {
  loadFile: (path: string) => Promise<{ text: string; etag?: string }>;
  renderErrorState: (
    title: string,
    message: string,
    actionLabel: string,
    action: () => void,
  ) => HTMLElement;
  showTab: (tab: Tab) => Promise<void>;
  switchTab: (delta: number) => void;
}
let navigation: NavigationActions | undefined;
export function setNavigationActions(actions: NavigationActions) {
  navigation = actions;
}

let editorCommand: (command: FileCommand) => void = () => {};
export function setEditorCommandHandler(handler: (command: FileCommand) => void) {
  editorCommand = handler;
}

/** Loads CodeMirror + Vim only once and applies the user configuration. */
export function loadEditorModule() {
  editorLoading ??= import("./editor.ts").then(
    (module) => {
      module.setEditorDefaults(config.editor);
      const failures = module.applyVimMappings(config.vimMappings);
      for (const failure of failures) console.warn(`markvi config: ${failure}`);
      if (failures.length > 0) notify(`Config: ${failures[0]}`, "warn", 10000);
      editorModule = module;
      return module;
    },
    (error: unknown) => {
      editorLoading = undefined;
      throw error;
    },
  );
  return editorLoading;
}
export function leaveEditor() {
  if (vimStatusTimer !== undefined) {
    clearInterval(vimStatusTimer);
    vimStatusTimer = undefined;
  }
  statusVim.textContent = "";
  if (!editor || !active) return;
  active.cursor = editor.view.state.selection.main.head;
  active.draft = editor.view.state.doc.toString();
  active.dirty = active.draft !== active.raw;
  editor.destroy();
  setEditor(undefined);
  content.classList.remove("editing");
}

export function enterEditor(tab: Tab, options: { cursor?: number; screenY?: number } = {}) {
  if (tab !== active || editor || !editable || !tab.loaded || tab.error) return;

  const wasView = tab.mode === "view";
  // From the view, the reading position (or the selection) takes precedence, not the saved
  // cursor from the last edit. A double click can set both things.
  const cursor = options.cursor ?? (wasView ? readingCursor(tab) : tab.cursor);
  const screenY = options.screenY ?? (wasView ? referenceY() : undefined);

  // Without the module (nothing has requested it yet) it waits for it to arrive and retries with
  // the same position; the rest of the entry (state, DOM) happens on that retry.
  if (!editorModule) {
    if (tab.mode === "edit") content.replaceChildren();
    loadEditorModule().then(
      () => enterEditor(tab, { cursor, screenY }),
      (error: unknown) =>
        notify(`Could not load the editor: ${error instanceof Error ? error.message : error}`, "error", 5000),
    );
    return;
  }

  tab.mode = "edit";
  if (wasView) tab.scroll = scrollY;
  if (!tab.dirty) tab.draft = tab.raw;
  tab.cursor = cursor;

  const host = element("div", "", "editor-host");
  clearSearch();
  closeHints();
  viewNav.reset();
  content.replaceChildren(host);
  content.classList.add("editing");
  invalidateBlocks();
  setEditor(
    editorModule.createEditor(host, tab.draft, {
      cursor,
      screenY,
      onChange(value) {
        tab.draft = value;
        tab.dirty = value !== tab.raw;
        updateChrome();
        syncTabState();
        trackDraft(tab);
      },
      onSave: () => saveDraft(tab),
      onExit: (options) => exitEditor(tab, options),
      onMessage: (message) => notify(message, "warn", 0),
      hasChanges: () => tab.dirty,
      onNextTab: () => queueMicrotask(() => navigation?.switchTab(1)),
      onPreviousTab: () => queueMicrotask(() => navigation?.switchTab(-1)),
      onCommand: (command) => editorCommand(command),
    }),
  );

  updateReadingIndicator();
  setTheme();
  updateChrome();
  syncTabState();
  persistTabs();
  vimStatusTimer = setInterval(paintVimStatus, 100);
}

// Saves of the same tab are queued: a second `:w` launched before
// the first finishes would use an old etag (If-Match) and fail with a conflict.
const saveQueue = new WeakMap<Tab, Promise<unknown>>();

export function saveDraft(tab: Tab, options: { force?: boolean } = {}): Promise<boolean> {
  const previous = saveQueue.get(tab) ?? Promise.resolve();
  const run = previous.then(() => writeDraft(tab, options));
  saveQueue.set(
    tab,
    run.catch(() => undefined),
  );
  return run;
}

async function writeDraft(tab: Tab, options: { force?: boolean } = {}) {
  if (tab !== active) return false;

  const text = editor ? editor.view.state.doc.toString() : tab.draft;
  tab.draft = text;
  const savedRaw = tab.raw;
  const savedCursor = editor?.view.state.selection.main.head;
  const savedEtag = tab.etag;
  if (savedCursor !== undefined) tab.cursor = savedCursor;

  const headers: Record<string, string> = { "Content-Type": "text/plain; charset=utf-8" };
  if (tab.etag && !options.force) headers["If-Match"] = tab.etag;

  try {
    const response = await api(fileUrl(tab.path), {
      method: "PUT",
      headers,
      body: text,
    });

    // It is only discarded if another flow (reload from disk, recreateTab...) advanced the
    // buffer while the request was in flight. Comparing `raw` with `text` here
    // was the bug: with unsaved changes they always differ and it exited without updating
    // raw/dirty/etag, leaving "Unsaved" and a stale If-Match.
    if (tab.raw !== savedRaw || tab.etag !== savedEtag) return true;

    const responseEtag = response.headers.get("etag") ?? savedEtag;
    tab.raw = text;
    // If an already-dirty draft was saved (e.g. forced), compare
    // the current text with the sent snapshot and preserve any new edit.
    tab.dirty = tab.draft !== text;
    tab.etag = responseEtag;
    if (tab.draft === text) tab.conflict = undefined;
    tab.loaded = true;
    tab.error = undefined;

    updateChrome();
    syncTabState();
    persistTabs();
    if (tab === active) notify("Saved to disk", "ok", 2500);
    return true;
  } catch (error) {
    if (tab.raw !== savedRaw || tab.etag !== savedEtag) {
      // Another save/edit already advanced this buffer while the request was failing.
      return false;
    }
    handleSaveError(tab, error);
    return false;
  }
}

// Writes the current content even if the file no longer exists on disk.
export async function recreateTab(tab: Tab) {
  const text = tab === active && editor ? editor.view.state.doc.toString() : tab.draft;

  try {
    const response = await api(`${fileUrl(tab.path)}&create=1`, {
      method: "PUT",
      headers: { "Content-Type": "text/plain; charset=utf-8" },
      body: text,
    });

    tab.raw = text;
    tab.draft = text;
    tab.dirty = false;
    tab.loaded = true;
    tab.error = undefined;
    tab.conflict = undefined;
    tab.etag = response.headers.get("etag") ?? undefined;

    if (tab === active) {
      if (editor) {
        editor.setDoc(text);
      } else {
        setEditable(true);
        clearSearch();
        content.replaceChildren(renderMarkdown(tab.draft, tab.path));
        repainted();
      }
      updateChrome();
      renderTabs();
    } else {
      syncTabState();
    }

    persistTabs();
    notify("File recreated", "ok", 2500);
    return true;
  } catch (error) {
    handleSaveError(tab, error);
    return false;
  }
}

function handleSaveError(tab: Tab, error: unknown) {
  const failure = describeSaveError(error);
  if (failure.conflict) tab.conflict = failure.conflict;
  if (failure.forgetEtag) tab.etag = undefined;
  notify(failure.message, failure.tone, 0);

  if (tab === active) editor?.view.focus();
  updateChrome();
  syncTabState();
}

export async function reloadTab(tab: Tab, options: { discard?: boolean } = {}) {
  if (tab.dirty && !options.discard) return false;

  // If the active tab had a load in progress, this reload takes precedence: the
  // previous request is invalidated so it doesn't paint old content when it arrives.
  const id = tab === active ? nextRequest() : undefined;

  try {
    const file = await navigation!.loadFile(tab.path);
    if (id !== undefined && id !== request) return false;

    // The user may have resumed editing while the request was in flight.
    // Don't overwrite the new draft; if the disk still matches the last save we only
    // refresh its ETag, and if it diverges from both contents we mark a conflict.
    if (tab.dirty && !options.discard) {
      if (file.text === tab.raw) {
        tab.etag = file.etag;
      } else if (file.text === tab.draft) {
        // The disk already contains exactly the most recent draft. Sync
        // state without dispatching the document to the editor again.
        tab.raw = file.text;
        tab.etag = file.etag;
        tab.dirty = false;
        tab.conflict = undefined;
        tab.loaded = true;
        tab.error = undefined;
        persistTabs();
        if (tab === active) updateChrome();
        syncTabState();
        return true;
      } else {
        tab.conflict = "changed";
        if (tab === active) {
          notify("The file changed on disk. You have unsaved changes.", "warn", 0);
          updateChrome();
        }
        syncTabState();
      }
      return false;
    }

    // fs.watch also notifies our own writes. Avoid even
    // repainting the view/editor when the content didn't change.
    if (file.text === tab.raw && !options.discard && tab.loaded) {
      tab.etag = file.etag;
      if (tab === active) updateChrome();
      return true;
    }

    tab.raw = file.text;
    tab.draft = file.text;
    tab.dirty = false;
    // Without the new ETag, the next save (or marking a task) would conflict.
    tab.etag = file.etag;
    tab.loaded = true;
    tab.error = undefined;
    tab.conflict = undefined;

    if (tab === active) {
      if (editor) {
        editor.setDoc(tab.draft);
      } else {
        setEditable(true);
        const scroll = scrollY;
        clearSearch();
        paintView(tab);
        scrollTo(0, scroll);
        repainted();
      }
      setLoading(false);
      updateChrome();
      renderTabs();
    } else {
      syncTabState();
    }

    persistTabs();
    notify(
      options.discard ? "Changes discarded and file reloaded" : "Reloaded from disk",
      "ok",
      2500,
    );
    return true;
  } catch (error) {
    const missing = error instanceof ApiError && error.status === 404;
    const message = error instanceof Error ? error.message : String(error);
    tab.etag = undefined;

    if (missing) {
      tab.conflict = "deleted";
      if (!tab.dirty) {
        tab.loaded = false;
        tab.error = "File not found.";
        if (tab === active && !editor) {
          clearSearch();
          content.replaceChildren(
            navigation!.renderErrorState(
              "Could not reload the file",
              tab.error,
              "Retry",
              () => void reloadTab(tab, { discard: true }),
            ),
          );
          setEditable(false);
        }
      }
      if (tab === active) notify("The file was deleted on disk.", "error", 0);
    } else if (tab === active) {
      notify(`Could not reload: ${message}`, "error", 0);
    }

    if (tab === active) setLoading(false);
    updateChrome();
    syncTabState();
    return false;
  }
}

export function discardChanges(tab: Tab) {
  const wasDeleted = tab.conflict === "deleted";
  if (tab === active && editor) leaveEditor();

  tab.mode = "view";
  tab.draft = tab.raw;
  tab.dirty = false;
  tab.conflict = undefined;

  if (wasDeleted) {
    tab.loaded = false;
    tab.etag = undefined;
    tab.error = "File not found.";
  }

  if (tab === active) {
    setEditable(!wasDeleted);
    clearSearch();
    if (wasDeleted) content.replaceChildren(element("p", tab.error!, "error"));
    else content.replaceChildren(renderMarkdown(tab.draft, tab.path));
    repainted();
    updateChrome();
    renderTabs();
  } else {
    syncTabState();
  }

  persistTabs();
  notify("Changes discarded", "ok", 2500);
}

async function exitEditor(tab: Tab, options: EditorExitOptions = {}) {
  if (tab !== active || !editor) return;

  if (options.save) {
    const saved = await saveDraft(tab);
    if (!saved || tab !== active || !editor) return;
  }

  tab.mode = "view";
  leaveEditor();

  if (options.discard) {
    const hadChanges = tab.dirty;
    tab.draft = tab.raw;
    tab.dirty = false;
    if (hadChanges) notify("Changes discarded", "ok", 2500);
    if (tab.conflict) {
      persistTabs();
      await reloadTab(tab, { discard: true });
      return;
    }
  }

  persistTabs();
  const line = lineAtOffset(lineStarts(tab.draft), Math.min(tab.cursor, tab.draft.length));
  await navigation!.showTab(tab);
  scrollToSourceLine(line);
}

setTaskSaver(saveDraft);

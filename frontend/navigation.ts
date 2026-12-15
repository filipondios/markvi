// Showing the index or a file in a tab, history/URL handling and reaction to disk events.

import { ApiError, api, getTree } from "./api.ts";
import { EVENTS_URL, fileUrl, viewUrl } from "./shared/paths.ts";
import { createDocs } from "./index/model.ts";
import { reconcileIndexState } from "./index/state.ts";
import { type IndexList, type ListEntry, createIndexList } from "./index/list.ts";
import { type IndexPreview, createIndexPreview } from "./index/preview.ts";
import type { ListCommand } from "./index/navigation.ts";
import { type DiskEvent, createEventHub } from "./events.ts";
import { content, element } from "./dom.ts";
import {
  type Tab,
  active,
  editor,
  indexState,
  listNav,
  nextRequest,
  request,
  setActive,
  setEditable,
  setLoading,
  tabs,
  viewNav,
} from "./state.ts";
import { announceRecovery, drafts, recoverDraft } from "./backup.ts";
import { cursorForLine, repainted, scrollToSourceLine } from "./reading.ts";
import { clearSearch, closeHints, closePrompt } from "./findbar.ts";
import { refreshWikiFiles, scheduleWikiRefresh, wikiFiles } from "./wikilinks.ts";
import { notify, setStatusActions, type StatusAction } from "./status.ts";
import { recent, setOpenInNewTab, takeJump, visit } from "./history.ts";
import { paintView } from "./taskview.ts";
import {
  currentPath,
  ensureTab,
  findTab,
  persistTabs,
  renderTabs,
  resetTab,
  setTabNavigation,
  syncTabState,
  updateChrome,
} from "./tabs.ts";
import {
  discardChanges,
  enterEditor,
  leaveEditor,
  recreateTab,
  reloadTab,
  saveDraft,
  setNavigationActions,
} from "./editing.ts";

/** Conflict/error buttons shown in the status bar for a tab. */
function statusActionsFor(tab: Tab): StatusAction[] {
  if (tab.conflict === "changed") {
    return [
      { label: "Reload", run: () => void reloadTab(tab, { discard: true }) },
      { label: "Overwrite", run: () => void saveDraft(tab, { force: true }) },
    ];
  }
  if (tab.conflict === "deleted") {
    const actions: StatusAction[] = [{ label: "Recreate file", run: () => void recreateTab(tab) }];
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

// Wire the modules that must not import this one (the chrome and the editor).
setStatusActions(statusActionsFor);
setTabNavigation({ switchTab, switchTo, closeTab });
setNavigationActions({ loadFile, renderErrorState, showTab, switchTab });
setOpenInNewTab(openInNewTab);

export let indexList: IndexList | null = null;
let indexPreview: IndexPreview | null = null;

export function renderErrorState(
  title: string,
  message: string,
  actionLabel: string,
  action: () => void,
) {
  const wrapper = element("div", "", "state state-error");
  wrapper.append(element("h2", title));
  wrapper.append(element("p", message, "muted"));
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = actionLabel;
  button.addEventListener("click", action);
  wrapper.append(button);
  return wrapper;
}

/** List entries: open tabs as recent + all documents. */
function indexEntries(files: readonly string[]): ListEntry[] {
  const entries: ListEntry[] = tabs.map((tab) => ({ path: tab.path, recent: true }));
  for (const doc of createDocs(files)) entries.push({ path: doc.path });
  return entries;
}

export function runIndexCommand(command: ListCommand) {
  if (!indexList) return;
  switch (command.type) {
    case "move":
      indexList.move(command.count);
      return;
    case "top":
      indexList.top();
      return;
    case "bottom":
      indexList.bottom();
      return;
    case "filter":
      indexList.openFilter();
      return;
    case "open":
      indexList.open();
      return;
    case "cancel":
      indexList.cancel();
      return;
  }
}

export async function loadFile(path: string) {
  const response = await api(fileUrl(path));
  return { text: await response.text(), etag: response.headers.get("etag") ?? undefined };
}

/** Adapter for the selectors: they only want the text, not the ETag. */
export async function readText(path: string) {
  return (await loadFile(path)).text;
}

export function pushUrl(url: URL | string) {
  const next = typeof url === "string" ? new URL(url, location.origin) : url;
  if (next.href === location.href) return;
  history.pushState(null, "", next);
}

export function replaceUrl(url: URL | string) {
  const next = typeof url === "string" ? new URL(url, location.origin) : url;
  if (next.href === location.href) return;
  history.replaceState(null, "", next);
}

function storeActiveState() {
  if (!active) return;
  if (editor) {
    active.cursor = editor.view.state.selection.main.head;
    active.draft = editor.view.state.doc.toString();
    active.dirty = active.draft !== active.raw;
  } else {
    active.scroll = scrollY;
  }
}

export function scrollToHash() {
  const encoded = location.hash.slice(1);
  let id = encoded;
  try {
    id = decodeURIComponent(encoded);
  } catch {
    // An invalid fragment simply doesn't match any heading.
  }
  const target = id ? content.querySelector(`#${CSS.escape(id)}`) : null;
  if (target) target.scrollIntoView();
  else scrollTo(0, 0);
}

export async function showIndex() {
  const id = nextRequest();
  if (editor) leaveEditor();
  setActive(null);
  setEditable(false);
  viewNav.reset();
  listNav.reset();
  closeHints();
  closePrompt();
  content.classList.remove("editing");
  setLoading(true);
  updateChrome();
  renderTabs();

  let nodes: Node;
  try {
    const files = await getTree();
    reconcileIndexState(indexState, files);
    indexPreview ??= createIndexPreview();
    indexList ??= createIndexList({
      state: indexState,
      onOpen: openInCurrentTab,
      onSelect: (path) => void indexPreview?.show(path),
    });
    // The preview lives inside the index: it disappears with it when opening a doc.
    indexList.element.append(indexPreview.element);
    indexList.setEntries(indexEntries(files));
    nodes = indexList.element;
  } catch (error) {
    nodes = renderErrorState(
      "Could not load the index",
      error instanceof Error ? error.message : String(error),
      "Retry",
      () => void showIndex(),
    );
  }
  if (id !== request) return;

  setLoading(false);
  content.replaceChildren(nodes);
  scrollTo(0, 0);
  // If there's a focused element (returning from a document), keep it in view.
  indexList?.reveal();
  clearSearch();
  repainted();
  updateChrome();
}

export async function showTab(tab: Tab, scroll?: number) {
  const id = nextRequest();
  if (editor) leaveEditor();
  setActive(tab);
  // The shown document becomes the index selection.
  indexState.selectedPath = tab.path;
  setEditable(false);
  viewNav.reset();
  closeHints();
  closePrompt();
  content.classList.remove("editing");
  updateChrome();
  renderTabs();

  if (!tab.loaded) {
    setLoading(true);
    updateChrome();
    try {
      const file = await loadFile(tab.path);
      if (id !== request) return;
      tab.raw = file.text;
      tab.etag = file.etag;
      if (!tab.dirty) tab.draft = file.text;
      tab.loaded = true;
      tab.error = undefined;
      tab.conflict = undefined;
      // First load of the session: there may be a draft that was lost.
      if (!tab.dirty) await recoverDraft(tab, file);
    } catch (error) {
      if (id !== request) return;
      tab.error = error instanceof Error ? error.message : String(error);
      tab.loaded = false;
      tab.etag = undefined;
      if (error instanceof ApiError && error.status === 404) tab.conflict = "deleted";
    } finally {
      if (id === request) setLoading(false);
    }
  }

  if (id !== request) return;

  // [[wiki]] links are resolved on paint: the file list is needed.
  if (wikiFiles === null && !tab.error) {
    await refreshWikiFiles();
    if (id !== request) return;
  }

  if (tab.error) {
    clearSearch();
    content.replaceChildren(
      renderErrorState(
        "Could not open the file",
        tab.error,
        "Retry",
        () => void showTab(tab),
      ),
    );
    setEditable(false);
    repainted();
    updateChrome();
    renderTabs();
    return;
  }

  setEditable(true);
  visit(tab.path);
  announceRecovery(tab);
  const jump = takeJump(tab.path);
  if (tab.mode === "edit") {
    if (jump) tab.cursor = cursorForLine(tab.draft, jump);
    enterEditor(tab);
    return;
  }

  paintView(tab);
  clearSearch();
  updateChrome();
  renderTabs();

  if (scroll !== undefined) scrollTo(0, scroll);
  else if (location.hash && currentPath() === tab.path) scrollToHash();
  else scrollTo(0, tab.scroll);
  repainted();
  if (jump) scrollToSourceLine(jump);
}

export function switchTo(tab: Tab, url: URL | string = viewUrl(tab.path)) {
  if (tab === active) {
    if (!tab.loaded) void showTab(tab);
    return;
  }

  storeActiveState();
  if (editor) leaveEditor();
  setActive(tab);
  pushUrl(url);
  persistTabs();
  renderTabs();
  void showTab(tab);
}

export function openInNewTab(path: string, url: URL | string = viewUrl(path)) {
  const tab = ensureTab(path);
  if (tab === active) {
    pushUrl(url);
    if (!tab.loaded) {
      void showTab(tab);
    } else if (!editor && location.hash) {
      scrollToHash();
    }
    return;
  }
  switchTo(tab, url);
}

export function openInCurrentTab(path: string, url: URL | string = viewUrl(path)) {
  const existing = findTab(path);
  if (existing) {
    openInNewTab(path, url);
    return;
  }
  if (!active) {
    openInNewTab(path, url);
    return;
  }
  if (
    active.dirty &&
    !confirm("You have unsaved changes. Discard them and open the file in this tab?")
  ) {
    editor?.view.focus();
    return;
  }

  if (editor) leaveEditor();
  resetTab(active);
  active.path = path;
  pushUrl(url);
  persistTabs();
  renderTabs();
  void showTab(active);
}

export function switchTab(delta: number) {
  if (tabs.length === 0) return;
  const index = active ? tabs.indexOf(active) : delta > 0 ? -1 : 0;
  const next = tabs[(index + delta + tabs.length) % tabs.length];
  if (next) switchTo(next);
}

export function closeTab(tab: Tab, options: { force?: boolean } = {}) {
  const index = tabs.indexOf(tab);
  if (index < 0) return;

  const wasActive = tab === active;
  if (wasActive) storeActiveState();
  if (
    tab.dirty &&
    !options.force &&
    !confirm(`"${tab.path}" has unsaved changes. Close the tab and discard them?`)
  ) {
    if (wasActive) editor?.view.focus();
    return;
  }

  if (wasActive && editor) leaveEditor();

  tabs.splice(index, 1);
  drafts.clear(tab.path);
  persistTabs();

  if (!wasActive) {
    renderTabs();
    return;
  }

  setActive(null);
  const next = tabs[index] ?? tabs[index - 1];
  if (next) {
    setActive(next);
    replaceUrl(viewUrl(next.path));
    renderTabs();
    void showTab(next);
  } else {
    replaceUrl(new URL("/", location.origin));
    renderTabs();
    void showIndex();
  }
}

export function goIndex() {
  if (currentPath() === null) return;
  storeActiveState();
  if (editor) leaveEditor();
  setActive(null);
  pushUrl(new URL("/", location.origin));
  persistTabs();
  renderTabs();
  void showIndex();
}

export function restoreFromUrl() {
  const path = currentPath();

  if (path === null) {
    storeActiveState();
    if (editor) leaveEditor();
    setActive(null);
    persistTabs();
    renderTabs();
    void showIndex();
    return;
  }

  const tab = ensureTab(path);
  if (tab === active) {
    if (!tab.loaded) {
      void showTab(tab);
    } else if (!editor) {
      if (location.hash) scrollToHash();
      else scrollTo(0, tab.scroll);
    }
    return;
  }

  storeActiveState();
  if (editor) leaveEditor();
  setActive(tab);
  persistTabs();
  renderTabs();
  void showTab(tab);
}

let indexRefreshTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleIndexRefresh() {
  if (indexRefreshTimer !== undefined) return;
  indexRefreshTimer = setTimeout(() => {
    indexRefreshTimer = undefined;
    void refreshIndex();
  }, 200);
}

async function refreshIndex() {
  if (active) return;

  try {
    const files = await getTree();

    // Identity by normalized path (not by visible text or order):
    // avoids unnecessary refreshes and rebuilds from nested basenames.
    const tree = new Set(createDocs(files).map((doc) => doc.path));
    const shown = [...content.querySelectorAll<HTMLAnchorElement>(".files a")].map(
      (link) => link.dataset.path ?? "",
    );
    if (shown.length === tree.size && shown.every((path) => tree.has(path))) {
      return;
    }

    reconcileIndexState(indexState, files);
    const scroll = scrollY;
    indexList?.setEntries(indexEntries(files));
    scrollTo(0, scroll);
    repainted();
    notify("Index updated", "ok", 2000);
  } catch {
    // If the tree fails, the previous index is kept.
  }
}

async function handleDiskChange(event: DiskEvent) {
  if (!active) scheduleIndexRefresh();
  if (event.type === "delete" || (wikiFiles !== null && !wikiFiles.has(event.path))) {
    scheduleWikiRefresh();
  }

  const affected = tabs.filter(
    (tab) => tab.path === event.path && (tab.loaded || tab === active),
  );

  for (const tab of affected) {
    if (tab.dirty) {
      // An event may be only a permission or date change: the content
      // is compared with the last save before declaring a conflict.
      let type = event.type;
      if (type === "change") {
        const current = await loadFile(tab.path).catch(() => null);
        if (current) {
          // The event may come from our own save in progress: if the
          // disk already has the current draft, there's no conflict.
          if (current.text === tab.raw || current.text === tab.draft) continue;
        } else {
          type = "delete";
        }
      }

      tab.conflict = type === "delete" ? "deleted" : "changed";
      if (type === "delete") tab.etag = undefined;
      if (tab === active) {
        notify(
          type === "delete"
            ? "The file was deleted on disk. You have unsaved changes."
            : "The file changed on disk. You have unsaved changes.",
          "warn",
          0,
        );
        updateChrome();
      }
      syncTabState();
      continue;
    }

    await reloadTab(tab);
  }
}

// Only one browser window keeps the SSE stream open and distributes
// events to the others (see events.ts): the limit of 6 connections per server
// blocked the seventh window.
export function connectEvents() {
  createEventHub({
    url: EVENTS_URL,
    onEvent: (event) => void handleDiskChange(event),
    onResync(full) {
      // On connect (or reconnect) the index is checked: some event may have been lost
      // between the initial load and the opening of the stream.
      if (!active) void refreshIndex();
      if (!full) return;

      // Reconnection, or this window inherited the stream from another that closed: the
      // events from that interval were lost. Open files are checked
      // against the disk (with no changes nothing is repainted; see `reloadTab`).
      scheduleWikiRefresh();
      for (const tab of tabs) {
        if (tab.loaded) void handleDiskChange({ type: "change", path: tab.path });
      }
    },
  });
}

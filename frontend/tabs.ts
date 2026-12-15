// Tabs: creation, persistence in `localStorage` and the tab bar.

import { VIEW_PREFIX, viewUrl } from "./shared/paths.ts";
import { parseStoredTabs, serializeTabs, tabLabels, type TabMode } from "./tabstore.ts";
import { element, tabBar } from "./dom.ts";
import { type Tab, active, tabs } from "./state.ts";
import { trackDraft } from "./backup.ts";
import { renderStatus, syncLayoutMetrics } from "./status.ts";

interface TabNavigation {
  switchTab: (delta: number) => void;
  switchTo: (tab: Tab) => void;
  closeTab: (tab: Tab) => void;
}
let navigation: TabNavigation | undefined;
/** Switching/closing tabs is owned by `navigation.ts`, which registers it here. */
export function setTabNavigation(actions: TabNavigation) {
  navigation = actions;
}

const STORAGE_KEY = "markvi:tabs";
export function switchTabBy(direction: 1 | -1, count?: number) {
  if (tabs.length === 0) return;

  if (count === undefined) {
    navigation?.switchTab(direction);
    return;
  }

  if (direction > 0) {
    const tab = tabs[Math.min(tabs.length, Math.max(1, count)) - 1];
    if (tab) navigation?.switchTo(tab);
    return;
  }

  const index = active ? tabs.indexOf(active) : 0;
  const target = ((index - count) % tabs.length + tabs.length) % tabs.length;
  const tab = tabs[target];
  if (tab) navigation?.switchTo(tab);
}

export function goHistory(direction: 1 | -1) {
  if (direction < 0) history.back();
  else history.forward();
}

export function pathFromUrl(url: URL) {
  if (!url.pathname.startsWith(VIEW_PREFIX)) return null;
  const encoded = url.pathname.slice(VIEW_PREFIX.length);
  if (!encoded) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

export function currentPath() {
  return pathFromUrl(new URL(location.href));
}

export function findTab(path: string) {
  return tabs.find((tab) => tab.path === path);
}

function createTab(path: string, mode: TabMode = "view"): Tab {
  const tab: Tab = {
    path,
    mode,
    raw: "",
    draft: "",
    dirty: false,
    scroll: 0,
    cursor: 0,
    loaded: false,
  };
  tabs.push(tab);
  persistTabs();
  return tab;
}

export function ensureTab(path: string) {
  return findTab(path) ?? createTab(path);
}

export function resetTab(tab: Tab) {
  tab.mode = "view";
  tab.raw = "";
  tab.draft = "";
  tab.dirty = false;
  tab.scroll = 0;
  tab.cursor = 0;
  tab.loaded = false;
  tab.error = undefined;
}

export function persistTabs() {
  // Almost every transition (save, discard, reload, close) ends here: each
  // tab's backup is kept in sync with its state.
  for (const tab of tabs) trackDraft(tab);
  try {
    const stored = tabs.map((tab) => ({ path: tab.path, mode: tab.mode }));
    localStorage.setItem(STORAGE_KEY, serializeTabs(stored));
  } catch {
    // If localStorage isn't available, tabs stay in memory.
  }
}

export function restoreTabs() {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return;
  }

  for (const entry of parseStoredTabs(raw)) {
    if (findTab(entry.path)) continue;
    tabs.push({
      path: entry.path,
      mode: entry.mode,
      raw: "",
      draft: "",
      dirty: false,
      scroll: 0,
      cursor: 0,
      loaded: false,
    });
  }
}

export function renderTabs() {
  tabBar.hidden = tabs.length === 0;
  const fragment = document.createDocumentFragment();
  const labels = tabLabels(tabs.map((tab) => tab.path));

  tabs.forEach((tab, index) => {
    const item = element("div", "", "tab");
    item.dataset.path = tab.path;
    item.classList.toggle("is-active", tab === active);
    item.classList.toggle("is-dirty", tab.dirty);
    item.classList.toggle("is-conflict", !!tab.conflict);

    const link = document.createElement("a");
    link.className = "tab-link";
    link.href = viewUrl(tab.path);
    link.textContent = labels[index] ?? tab.path;
    link.title = tab.path;
    link.setAttribute("role", "tab");
    link.setAttribute("aria-selected", String(tab === active));
    link.addEventListener("click", (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigation?.switchTo(tab);
    });

    const close = document.createElement("button");
    close.className = "tab-close";
    close.type = "button";
    close.textContent = "×";
    close.title = `Close ${tab.path}`;
    close.setAttribute("aria-label", `Close ${tab.path}`);
    close.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      navigation?.closeTab(tab);
    });

    item.append(link, close);
    fragment.append(item);
  });

  tabBar.replaceChildren(fragment);
  syncLayoutMetrics();
}

export function syncTabState() {
  for (const item of tabBar.querySelectorAll<HTMLElement>(".tab")) {
    const tab = item.dataset.path ? findTab(item.dataset.path) : undefined;
    if (!tab) continue;
    item.classList.toggle("is-active", tab === active);
    item.classList.toggle("is-dirty", tab.dirty);
    item.classList.toggle("is-conflict", !!tab.conflict);
    item.querySelector(".tab-link")?.setAttribute("aria-selected", String(tab === active));
  }
}

export function updateChrome() {
  const tab = active;
  document.title = tab ? `${tab.dirty ? "● " : ""}${tab.path} · markvi` : "markvi";
  renderStatus();
}

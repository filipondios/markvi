// Creating, renaming and deleting files, and the `:` commands that do it.

import { MOVE_URL, fileUrl, normalizeNewPath, viewUrl } from "./shared/paths.ts";
import { type FileCommand, type FileCommandName, parseExCommand } from "./excommands.ts";
import { fuzzySearch } from "./fuzzy.ts";
import { ApiError, api } from "./api.ts";
import { removeRecent, renameRecent } from "./recent.ts";
import type { ViewCommand } from "./viewnav.ts";
import { statusVim } from "./dom.ts";
import { active, configWarnings, editor, loadedConfig, viewNav } from "./state.ts";
import {
  goBottom,
  goTop,
  halfPage,
  invalidateBlocks,
  moveBlock,
  moveHeading,
} from "./reading.ts";
import { clearSearch, nextMatch, openHints, openPrompt, setExRunner } from "./findbar.ts";
import { listFiles } from "./wikilinks.ts";
import { errorText, notify } from "./status.ts";
import { alternateFile, recent, saveRecent, setRecent } from "./history.ts";
import { paintView, toggleSelectedTask } from "./taskview.ts";
import {
  findTab,
  goHistory,
  persistTabs,
  renderTabs,
  switchTabBy,
  syncTabState,
  updateChrome,
} from "./tabs.ts";
import { saveDraft, setEditorCommandHandler } from "./editing.ts";
import { closeTab, openInCurrentTab, openInNewTab, replaceUrl, switchTo } from "./navigation.ts";

export async function createFile(path: string, target: "new" | "current") {
  let created = true;
  try {
    await api(fileUrl(path), {
      method: "POST",
      headers: { "Content-Type": "text/plain; charset=utf-8" },
      body: "",
    });
    notify(`Created ${path}`, "ok", 2500);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409)) {
      notify(errorText(error), "error", 3500);
      return;
    }
    created = false;
    notify(`${path} already exists`, "warn", 2500);
  }

  if (target === "current") openInCurrentTab(path);
  else openInNewTab(path);

  // A newly created file is empty: it opens directly for writing.
  const tab = findTab(path);
  if (created && tab && !tab.dirty) tab.mode = "edit";
}

async function moveActive(input: string) {
  const tab = active;
  if (!tab) {
    notify("No file to rename", "warn", 2500);
    return;
  }

  const dest = normalizeNewPath(input);
  if (!dest) {
    notify(input.trim() ? "Invalid file name" : "Missing new name", "warn", 3000);
    return;
  }
  if (dest === tab.path) return;
  if (findTab(dest)) {
    notify(`${dest} is already open`, "warn", 3000);
    return;
  }
  if (tab.dirty) {
    notify("Save your changes before renaming (:w)", "warn", 3000);
    return;
  }

  // The tab is renamed before the request: disk events for the
  // old file no longer find it and don't treat it as deleted.
  const from = tab.path;
  tab.path = dest;
  renderTabs();
  updateChrome();

  try {
    await api(MOVE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: dest }),
    });
  } catch (error) {
    tab.path = from;
    renderTabs();
    updateChrome();
    notify(
      error instanceof ApiError && error.status === 409 ? `${dest} already exists` : errorText(error),
      "error",
      3500,
    );
    return;
  }

  setRecent(renameRecent(recent, from, dest));
  saveRecent();
  if (tab === active) {
    replaceUrl(viewUrl(dest));
    // Relative links and images are resolved from the new folder.
    if (!editor) {
      const y = scrollY;
      paintView(tab);
      scrollTo(0, y);
      invalidateBlocks();
    }
  }
  persistTabs();
  renderTabs();
  updateChrome();
  syncTabState();
  notify(`Renamed to ${dest}`, "ok", 2500);
}

async function removeActive(input: string, force: boolean) {
  const tab = active;
  if (!tab) {
    notify("No file to delete", "warn", 2500);
    return;
  }
  if (input.trim() && normalizeNewPath(input) !== tab.path) {
    notify(":rm only deletes the current file", "warn", 3000);
    return;
  }
  if (!force && !confirm(`Delete "${tab.path}" from disk? This cannot be undone.`)) {
    editor?.view.focus();
    return;
  }

  const path = tab.path;
  const headers: Record<string, string> = {};
  if (tab.etag && !force && !tab.conflict) headers["If-Match"] = tab.etag;

  try {
    await api(fileUrl(path), { method: "DELETE", headers });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 409 || error.status === 412)) {
      notify("The file changed on disk. Use :rm! to delete it anyway.", "warn", 0);
    } else {
      notify(errorText(error), "error", 3500);
    }
    return;
  }

  setRecent(removeRecent(recent, path));
  saveRecent();
  closeTab(tab, { force: true });
  notify(`Deleted ${path}`, "ok", 3000);
}

const fileCommands: Record<FileCommandName, (command: FileCommand) => void> = {
  edit: (command) => void openPath(command.arg),
  mv: (command) => void moveActive(command.arg),
  rm: (command) => void removeActive(command.arg, command.force),
};

export function runFileCommand(command: FileCommand) {
  fileCommands[command.name](command);
}

/**
 * `:e name`: opens the file. Without `.md` or `/` it is searched fuzzily and only
 * created if there are no matches; with `.md` or `/` the name is exact.
 */
async function openPath(input: string) {
  const text = input.trim();
  if (!text) {
    notify("Missing file name", "warn", 2500);
    return;
  }
  if (text === "#") {
    await alternateFile();
    return;
  }

  const path = normalizeNewPath(text);
  if (!path) {
    notify("Invalid file name", "warn", 3000);
    return;
  }

  const existing = findTab(path);
  if (existing) {
    switchTo(existing);
    return;
  }

  let files: string[];
  try {
    files = await listFiles();
  } catch (error) {
    notify(errorText(error), "error", 3000);
    return;
  }

  if (files.includes(path)) {
    openInCurrentTab(path);
    return;
  }

  const exact = text.toLowerCase().endsWith(".md") || text.includes("/");
  if (!exact) {
    const [best] = fuzzySearch(path, files);
    if (best) {
      openInCurrentTab(best.path);
      return;
    }
  }

  await createFile(path, "current");
}

export async function runEx(input: string) {
  const parsed = parseExCommand(input);
  if (!parsed) {
    notify(`Unknown command: ${input.trim()}`, "error", 3000);
    return;
  }
  const { name, argument, force } = parsed;

  switch (name) {
    case "edit":
      await openPath(argument);
      return;
    case "config":
      notify(
        loadedConfig.exists
          ? `Config: ${loadedConfig.path}${configWarnings.length > 0 ? ` (${configWarnings.length} warning${configWarnings.length === 1 ? "" : "s"})` : ""}`
          : `No config file. Create ${loadedConfig.path || "~/.config/markvi/config.toml"}`,
        "ok",
        6000,
      );
      return;
    case "mv":
      await moveActive(argument);
      return;
    case "rm":
      await removeActive(argument, force);
      return;
    case "quit":
      if (!active) return;
      closeTab(active, { force });
      return;
    case "write":
      if (!active) return;
      if (!active.dirty) {
        notify("No changes to save", "ok", 2000);
        return;
      }
      await saveDraft(active);
      return;
    case "wq":
      if (!active) return;
      if (active.dirty && !(await saveDraft(active))) return;
      closeTab(active, { force: true });
      return;
    default:
      notify(`Unknown command: ${input.trim()}`, "error", 3000);
  }
}

export function runViewCommand(command: ViewCommand) {
  switch (command.type) {
    case "moveBlock":
      moveBlock(command.count);
      return;
    case "halfPage":
      halfPage(command.direction);
      return;
    case "top":
      goTop(command.count);
      return;
    case "bottom":
      goBottom(command.count);
      return;
    case "heading":
      moveHeading(command.direction, command.count);
      return;
    case "search":
      openPrompt("search", command.direction);
      return;
    case "nextMatch":
      nextMatch(command.direction, command.count);
      return;
    case "hints":
      openHints();
      return;
    case "tab":
      switchTabBy(command.direction, command.count);
      return;
    case "history":
      goHistory(command.direction);
      return;
    case "toggleTask":
      toggleSelectedTask();
      return;
    case "alternate":
      void alternateFile();
      return;
    case "ex":
      openPrompt("ex");
      return;
    case "cancel":
      clearSearch();
      return;
  }
}

export function paintViewPending() {
  if (editor) return;
  statusVim.textContent = viewNav.pending;
}

// The editor and the view prompt must not import this module; register here.
setEditorCommandHandler(runFileCommand);
setExRunner((input) => void runEx(input));

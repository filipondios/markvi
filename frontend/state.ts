// State shared by the whole app: configuration, open tabs and the active one. It imports
// no other app module, so any of them can read it while it is being evaluated.

// Types only: CodeMirror and Vim weigh more than half the bundle and aren't needed
// to read. The module is loaded with `loadEditorModule` (first use or idle slot).
import type { EditorSession } from "./editor.ts";
import { applyAppearance, loadClientConfig } from "./config.ts";
import { createIndexState } from "./index/state.ts";
import { createListNav } from "./index/navigation.ts";
import { setRenderOptions } from "./render.ts";
import type { TabMode } from "./tabstore.ts";

// User configuration (~/.config/markvi/config.toml). Applied before
// creating anything: theme, font, options and editor mappings.
export const loadedConfig = await loadClientConfig();
export const config = loadedConfig.config;
export const configWarnings = [...loadedConfig.warnings];
applyAppearance(config);
setRenderOptions(config.render);

/** Is this the leader key? (AltGr counts as Ctrl+Alt: it isn't discarded.) */
export function isLeaderKey(event: KeyboardEvent) {
  if (event.key !== config.leader || event.metaKey) return false;
  return !event.ctrlKey || event.altKey;
}

export type Mode = TabMode;

export interface Tab {
  path: string;
  mode: Mode;
  /** Last content saved to disk. */
  raw: string;
  /** Current content; can differ from `raw` if there are unsaved changes. */
  draft: string;
  dirty: boolean;
  /** Scroll of the rendered view. */
  scroll: number;
  /** Editor cursor. */
  cursor: number;
  loaded: boolean;
  error?: string;
  /** ETag of the on-disk content; detects external changes on save. */
  etag?: string;
  /** The file changed or disappeared on disk while there were local changes. */
  conflict?: "changed" | "deleted";
  /** Draft recovered from a previous session, pending a warning to the user. */
  recovered?: { at: number; stale: boolean };
}

// Shared state of the index (view, selection, focus, filter, expansion)
// and its pieces: keyboard machine and list view.
export let indexState = createIndexState();
export const listNav = createListNav();

export const tabs: Tab[] = [];
export let active: Tab | null = null;
export let request = 0;
export let editor: EditorSession | undefined;
export let editable = false;

export let loading = false;

// Shared state is written only through these setters: an imported binding cannot be
// reassigned from another module.
export function setActive(tab: Tab | null) {
  active = tab;
}
export function setEditor(session: EditorSession | undefined) {
  editor = session;
}
export function setEditable(value: boolean) {
  editable = value;
}
export function setLoading(value: boolean) {
  loading = value;
}
/** A new navigation: the previous one's asynchronous results are discarded. */
export function nextRequest() {
  return ++request;
}

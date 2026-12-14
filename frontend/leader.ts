// Leader key: shortcut table, which-key hint and the actions the shortcuts run.

import { LEADER_ACTIONS, type LeaderAction } from "./shared/configdefaults.ts";
import { keyLabel } from "./config.ts";
import { createLeader } from "./keys.ts";
import { element, whichKey } from "./dom.ts";
import { active, config } from "./state.ts";
import { alternateFile, recent } from "./history.ts";
import { runEx } from "./files.ts";
import { closeTab } from "./navigation.ts";
import { backlinks, finder, grep, recents, toc } from "./panels.ts";

let whichKeyTimer: ReturnType<typeof setTimeout> | undefined;

export function hideWhichKey() {
  if (whichKeyTimer !== undefined) {
    clearTimeout(whichKeyTimer);
    whichKeyTimer = undefined;
  }
  whichKey.hidden = true;
}

function paintWhichKey() {
  const actions = leader.available();
  if (actions.length === 0) {
    hideWhichKey();
    return;
  }

  const pending = leader.pending;
  const fragment = document.createDocumentFragment();
  for (const action of actions) {
    const row = element("div", "", "which-key-row");
    const key = element("kbd", keyLabel(action.keys[pending.length] ?? ""), "which-key-key");
    const label = element("span", action.label ?? action.keys.join(""), "which-key-label");
    row.append(key, label);
    fragment.append(row);
  }
  whichKey.replaceChildren(fragment);
  whichKey.hidden = false;
}

export function scheduleWhichKey() {
  if (whichKeyTimer !== undefined) clearTimeout(whichKeyTimer);
  whichKeyTimer = setTimeout(() => {
    whichKeyTimer = undefined;
    if (leader.active) paintWhichKey();
  }, 300);
}

const leaderRunners: Record<LeaderAction, { label: string; run: () => void }> = {
  find: { label: "Find file", run: () => finder.open() },
  grep: { label: "Search text", run: () => grep.open() },
  recent: { label: "Recent files", run: () => recents.open() },
  alternate: { label: "Alternate file", run: () => void alternateFile() },
  toc: {
    label: "Table of contents",
    run: () => {
      if (active) toc.open();
    },
  },
  backlinks: {
    label: "Backlinks",
    run: () => {
      if (active) backlinks.open();
    },
  },
  close: {
    label: "Close tab",
    run: () => {
      if (active) closeTab(active);
    },
  },
};

// Shortcuts come from the configuration (already merged with the built-in ones). An
// action that starts with `:` runs that ex command.
export const leader = createLeader(
  config.leaderBindings.flatMap(({ keys, action }) => {
    if (action.startsWith(":")) {
      const command = action.slice(1).trim();
      return [{ keys, label: action, run: () => void runEx(command) }];
    }
    const runner = (LEADER_ACTIONS as readonly string[]).includes(action)
      ? leaderRunners[action as LeaderAction]
      : undefined;
    return runner ? [{ keys, label: runner.label, run: runner.run }] : [];
  }),
  { timeout: 0, onCancel: hideWhichKey },
);

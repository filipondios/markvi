// DOM elements of the page shell (index.html) and the two overlays created at startup.

export const content = document.querySelector<HTMLElement>("#content")!;
export const tabBar = document.querySelector<HTMLElement>("#tabs")!;
export const bar = document.querySelector<HTMLElement>("#bar")!;
export const statusBar = document.querySelector<HTMLElement>("#status")!;
export const statusMode = document.querySelector<HTMLElement>("#status-mode")!;
export const statusPath = document.querySelector<HTMLElement>("#status-path")!;
export const statusDirty = document.querySelector<HTMLElement>("#status-dirty")!;
export const statusVim = document.querySelector<HTMLElement>("#status-vim")!;
export const statusState = document.querySelector<HTMLElement>("#status-state")!;
export const statusMessage = document.querySelector<HTMLElement>("#status-message")!;
export const statusTasks = document.querySelector<HTMLElement>("#status-tasks")!;
export const statusPosition = document.querySelector<HTMLElement>("#status-position")!;
export const statusActions = document.querySelector<HTMLElement>("#status-actions")!;
export const promptBar = document.querySelector<HTMLElement>("#prompt")!;
export const promptPrefix = document.querySelector<HTMLElement>("#prompt-prefix")!;
export const promptInput = document.querySelector<HTMLInputElement>("#prompt-input")!;
export const themePreference = matchMedia("(prefers-color-scheme: dark)");

export const readingMarker = document.createElement("span");
readingMarker.className = "reading-marker";
readingMarker.textContent = "▸";
readingMarker.setAttribute("aria-hidden", "true");
document.body.append(readingMarker);

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, className?: string) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  return el;
}

export const whichKey = element("div", "", "which-key");
whichKey.hidden = true;
whichKey.setAttribute("role", "status");
whichKey.setAttribute("aria-live", "polite");
document.body.append(whichKey);

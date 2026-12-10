// Preview of the document selected in the index: fixed square window in the
// bottom-right corner. It renders with the same pipeline as the main view
// (without interaction). The element lives inside the index, so it disappears
// with it when a document is opened.

import { api } from "../api.ts";
import { fileUrl } from "../shared/paths.ts";
import { renderMarkdown } from "../render.ts";

export interface IndexPreview {
  readonly element: HTMLElement;
  show(path: string | null): void;
}

export function createIndexPreview(): IndexPreview {
  const root = document.createElement("aside");
  root.className = "index-preview";
  root.hidden = true;
  const body = document.createElement("div");
  body.className = "index-preview-body";
  root.append(body);

  let current: string | null = null;
  let token = 0;

  return {
    element: root,

    async show(path) {
      // Same selection already on screen: do not redo the fetch.
      if (path === current && !root.hidden) return;
      current = path;
      const ticket = ++token;
      if (path === null) {
        root.hidden = true;
        body.replaceChildren();
        return;
      }
      root.hidden = false;
      body.replaceChildren("Loading…");
      try {
        const response = await api(fileUrl(path));
        if (ticket !== token) return; // a newer selection arrived
        const fragment = renderMarkdown(await response.text(), path);
        if (ticket !== token) return;
        body.replaceChildren(fragment);
        body.scrollTop = 0;
      } catch {
        if (ticket !== token) return;
        body.replaceChildren("Preview unavailable.");
      }
    },
  };
}

// Index keyboard state machine, independent of `viewnav.ts`
// (which remains dedicated to the open document). It receives keys and returns
// commands: the DOM and the filter live in `list.ts`, so this is tested without a browser.

import { createCountState, isPlainControl, isPlainKey, type ViewKey } from "../keynav.ts";

export type { ViewKey } from "../keynav.ts";

export type ListCommand =
  | { type: "move"; count: number }
  | { type: "top" }
  | { type: "bottom" }
  | { type: "filter" }
  | { type: "open" }
  | { type: "cancel" };

export interface ListNav {
  /** Pending text for the status bar, e.g. `5` or `g`. */
  readonly pending: string;
  handle(input: ViewKey): ListCommand | undefined;
  reset(): void;
}

export function createListNav(): ListNav {
  const state = createCountState();

  return {
    get pending() {
      return state.pending;
    },

    reset: () => state.reset(),

    handle(input) {
      const { key } = input;
      if (!isPlainKey(input)) return undefined;

      // Ctrl combinations (half page, history…) belong to the document:
      // they do not apply here and the pending prefix is discarded.
      if (isPlainControl(input)) {
        state.reset();
        return undefined;
      }

      // A pending prefix consumes the next key, even if it is a digit.
      if (state.prefix) {
        state.reset();
        return key === "g" ? { type: "top" } : undefined;
      }

      if (state.digit(key)) return undefined;

      const n = state.take();

      switch (key) {
        case "g":
          state.setPrefix("g");
          return undefined;
        case "j":
          state.reset();
          return { type: "move", count: n ?? 1 };
        case "k":
          state.reset();
          return { type: "move", count: -(n ?? 1) };
        case "G":
          state.reset();
          return { type: "bottom" };
        case "/":
          state.reset();
          return { type: "filter" };
        case "Enter":
          state.reset();
          return { type: "open" };
        case "Escape":
          state.reset();
          return { type: "cancel" };
        default:
          state.reset();
          return undefined;
      }
    },
  };
}

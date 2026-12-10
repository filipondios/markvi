// Status bar text for the Vim editor. It is separated from CodeMirror so
// it can be tested without the DOM.

export interface VimStatus {
  /** Mode reported by the library: normal, insert, visual, visual line… */
  mode: string;
  /** Half-typed command, e.g. `d`, `2` or `"a`. */
  pending: string;
  /** Register of the macro being recorded, if any. */
  recording?: string;
}

export function vimModeLabel(mode: string): string {
  switch (mode) {
    case "normal":
      return "NORMAL";
    case "insert":
      return "INSERT";
    case "replace":
      return "REPLACE";
    case "visual":
      return "VISUAL";
    case "visual line":
      return "V-LINE";
    case "visual block":
      return "V-BLOCK";
    default:
      return mode.toUpperCase();
  }
}

export function vimStatusText(status: VimStatus): string {
  return [status.pending, status.recording && `recording @${status.recording}`]
    .filter(Boolean)
    .join(" ");
}

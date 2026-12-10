// Task checkboxes (`- [ ]` / `- [x]`) in the source Markdown. They are pure
// functions: the view decides which line to touch and here only the text is edited.

import { lineStarts } from "./lines.ts";

// List marker (with indentation and quote prefixes) followed by `[ ]`, `[x]` or
// `[X]`. After the bracket there must be a space or end of line, as in GFM.
const TASK_LINE = /^(\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])\](?=\s|$)/;

export interface TaskChange {
  /** Full document with the checkbox already changed. */
  text: string;
  /** State of the checkbox after the change. */
  checked: boolean;
}

function lineBounds(source: string, line: number): { from: number; to: number } | null {
  const starts = lineStarts(source);
  if (!Number.isInteger(line) || line < 1 || line > starts.length) return null;
  const from = starts[line - 1]!;
  const next = source.indexOf("\n", from);
  return { from, to: next < 0 ? source.length : next };
}

/** `true` / `false` according to that line's checkbox, or `null` if it is not a task. */
export function taskState(source: string, line: number): boolean | null {
  const bounds = lineBounds(source, line);
  if (!bounds) return null;
  const match = TASK_LINE.exec(source.slice(bounds.from, bounds.to));
  return match ? match[2] !== " " : null;
}

/**
 * Checks or unchecks the task on `line` (1-based). Without `checked` it inverts it.
 * Returns `null` if the line does not contain a checkbox.
 */
export function toggleTask(source: string, line: number, checked?: boolean): TaskChange | null {
  const bounds = lineBounds(source, line);
  if (!bounds) return null;

  const match = TASK_LINE.exec(source.slice(bounds.from, bounds.to));
  if (!match) return null;

  const next = checked ?? match[2] === " ";
  const at = bounds.from + match[1]!.length;
  return { text: `${source.slice(0, at)}${next ? "x" : " "}${source.slice(at + 1)}`, checked: next };
}

import { expect, test } from "bun:test";
import { vimModeLabel, vimStatusText } from "./vimui.ts";

test("translates Vim modes to the status bar", () => {
  expect(vimModeLabel("normal")).toBe("NORMAL");
  expect(vimModeLabel("insert")).toBe("INSERT");
  expect(vimModeLabel("replace")).toBe("REPLACE");
  expect(vimModeLabel("visual")).toBe("VISUAL");
  expect(vimModeLabel("visual line")).toBe("V-LINE");
  expect(vimModeLabel("visual block")).toBe("V-BLOCK");
});

test("shows the pending command and the macro in progress", () => {
  // `mode` does not affect the text (it is painted elsewhere): these cases cover
  // pending and recording, which are vimStatusText's responsibility.
  expect(vimStatusText({ mode: "normal", pending: "" })).toBe("");
  expect(vimStatusText({ mode: "insert", pending: "d" })).toBe("d");
  expect(vimStatusText({ mode: "visual", pending: "", recording: "q" })).toBe("recording @q");
  expect(vimStatusText({ mode: "normal", pending: '"a', recording: "q" })).toBe('"a recording @q');
});

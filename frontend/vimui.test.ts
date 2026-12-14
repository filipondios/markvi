import { expect, test } from "bun:test";
import { vimStatusText } from "./vimui.ts";

test("shows the pending command and the macro in progress", () => {
  // `mode` does not affect the text (it is painted elsewhere): these cases cover
  // pending and recording, which are vimStatusText's responsibility.
  expect(vimStatusText({ mode: "normal", pending: "" })).toBe("");
  expect(vimStatusText({ mode: "insert", pending: "d" })).toBe("d");
  expect(vimStatusText({ mode: "visual", pending: "", recording: "q" })).toBe("recording @q");
  expect(vimStatusText({ mode: "normal", pending: '"a', recording: "q" })).toBe('"a recording @q');
});

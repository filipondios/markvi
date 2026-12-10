import { expect, test } from "bun:test";
import { taskState, toggleTask } from "./tasks.ts";

const doc = [
  "# Tasks", //                    1
  "", //                          2
  "- [ ] first", //               3
  "- [x] second", //              4
  "  - [ ] nested", //            5
  "* [X] uppercase", //           6
  "1. [ ] numbered", //           7
  "2) [x] with parentheses", //   8
  "> - [ ] in a quote", //        9
  "> > * [x] nested quote", //   10
  "- normal text", //            11
  "- [] without space", //       12
  "- [ ]attached", //            13
  "\t- [ ] with tab", //         14
].join("\n");

test("taskState distinguishes checked, unchecked and not a task", () => {
  expect(taskState(doc, 3)).toBe(false);
  expect(taskState(doc, 4)).toBe(true);
  expect(taskState(doc, 6)).toBe(true);
  expect(taskState(doc, 1)).toBeNull();
  expect(taskState(doc, 11)).toBeNull();
  expect(taskState(doc, 12)).toBeNull();
  expect(taskState(doc, 13)).toBeNull();
});

test("toggleTask flips the checkbox and leaves the rest intact", () => {
  const result = toggleTask(doc, 3);
  expect(result?.checked).toBe(true);
  const lines = result!.text.split("\n");
  expect(lines[2]).toBe("- [x] first");
  expect(lines.filter((_, index) => index !== 2)).toEqual(
    doc.split("\n").filter((_, index) => index !== 2),
  );

  expect(toggleTask(doc, 4)?.text.split("\n")[3]).toBe("- [ ] second");
  expect(toggleTask(doc, 6)?.text.split("\n")[5]).toBe("* [ ] uppercase");
});

test("toggleTask supports indentation, numbered lists, quotes and tabs", () => {
  expect(toggleTask(doc, 5)?.text.split("\n")[4]).toBe("  - [x] nested");
  expect(toggleTask(doc, 7)?.text.split("\n")[6]).toBe("1. [x] numbered");
  expect(toggleTask(doc, 8)?.text.split("\n")[7]).toBe("2) [ ] with parentheses");
  expect(toggleTask(doc, 9)?.text.split("\n")[8]).toBe("> - [x] in a quote");
  expect(toggleTask(doc, 10)?.text.split("\n")[9]).toBe("> > * [ ] nested quote");
  expect(toggleTask(doc, 14)?.text.split("\n")[13]).toBe("\t- [x] with tab");
});

test("with explicit `checked` it does not flip: it sets the state", () => {
  expect(toggleTask(doc, 3, true)?.text.split("\n")[2]).toBe("- [x] first");
  expect(toggleTask(doc, 4, true)?.text).toBe(doc);
  expect(toggleTask(doc, 4, true)?.checked).toBe(true);
  expect(toggleTask(doc, 4, false)?.text.split("\n")[3]).toBe("- [ ] second");
});

test("returns null if the line is not a task or does not exist", () => {
  expect(toggleTask(doc, 1)).toBeNull();
  expect(toggleTask(doc, 11)).toBeNull();
  expect(toggleTask(doc, 12)).toBeNull();
  expect(toggleTask(doc, 0)).toBeNull();
  expect(toggleTask(doc, 999)).toBeNull();
  expect(toggleTask(doc, 1.5)).toBeNull();
});

test("keeps CRLF line endings", () => {
  const crlf = "- [ ] one\r\n- [x] two\r\n";
  expect(toggleTask(crlf, 1)?.text).toBe("- [x] one\r\n- [x] two\r\n");
  expect(toggleTask(crlf, 2)?.text).toBe("- [ ] one\r\n- [ ] two\r\n");
  expect(taskState(crlf, 2)).toBe(true);
});

test("works on the last line without a trailing newline and with Unicode text before", () => {
  const source = "ñandú ✓\n- [ ] last";
  expect(toggleTask(source, 2)?.text).toBe("ñandú ✓\n- [x] last");
});

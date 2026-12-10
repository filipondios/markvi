import { expect, test } from "bun:test";
import { createViewNav } from "./viewnav.ts";

const press = (nav: ReturnType<typeof createViewNav>, ...keys: string[]) =>
  keys.map((key) => nav.handle({ key }));

test("accumulates counters and shows them as pending", () => {
  const nav = createViewNav();
  expect(nav.handle({ key: "5" })).toBeUndefined();
  expect(nav.pending).toBe("5");
  expect(nav.handle({ key: "j" })).toEqual({ type: "moveBlock", count: 5 });
  expect(nav.pending).toBe("");
});

test("j and k move blocks, with and without a count", () => {
  const nav = createViewNav();
  expect(nav.handle({ key: "j" })).toEqual({ type: "moveBlock", count: 1 });
  expect(nav.handle({ key: "k" })).toEqual({ type: "moveBlock", count: -1 });
  expect(press(nav, "1", "0", "j")).toEqual([undefined, undefined, { type: "moveBlock", count: 10 }]);
});

test("gg and G go to the start and the end, and accept a count", () => {
  const nav = createViewNav();
  expect(press(nav, "g", "g")).toEqual([undefined, { type: "top", count: undefined }]);
  expect(press(nav, "3", "g", "g")).toEqual([
    undefined,
    undefined,
    { type: "top", count: 3 },
  ]);
  expect(nav.handle({ key: "G" })).toEqual({ type: "bottom", count: undefined });
  expect(press(nav, "4", "G")).toEqual([undefined, { type: "bottom", count: 4 }]);
});

test("gt and gT change tab, with a count", () => {
  const nav = createViewNav();
  expect(press(nav, "g", "t")).toEqual([undefined, { type: "tab", direction: 1, count: undefined }]);
  expect(press(nav, "2", "g", "T")).toEqual([
    undefined,
    undefined,
    { type: "tab", direction: -1, count: 2 },
  ]);
});

test("]] and [[ jump headings, with a count", () => {
  const nav = createViewNav();
  expect(press(nav, "]", "]")).toEqual([undefined, { type: "heading", direction: 1, count: 1 }]);
  expect(press(nav, "2", "[", "[")).toEqual([
    undefined,
    undefined,
    { type: "heading", direction: -1, count: 2 },
  ]);
});

test("Ctrl-d, Ctrl-u, Ctrl-o and Ctrl-i", () => {
  const nav = createViewNav();
  expect(nav.handle({ key: "d", ctrl: true })).toEqual({ type: "halfPage", direction: 1 });
  expect(nav.handle({ key: "u", ctrl: true })).toEqual({ type: "halfPage", direction: -1 });
  expect(nav.handle({ key: "o", ctrl: true })).toEqual({ type: "history", direction: -1 });
  expect(nav.handle({ key: "i", ctrl: true })).toEqual({ type: "history", direction: 1 });
});

test("search, matches, hints and ex commands", () => {
  const nav = createViewNav();
  expect(nav.handle({ key: "/" })).toEqual({ type: "search", direction: 1 });
  expect(nav.handle({ key: "?" })).toEqual({ type: "search", direction: -1 });
  expect(nav.handle({ key: "n" })).toEqual({ type: "nextMatch", direction: 1, count: 1 });
  expect(press(nav, "3", "N")).toEqual([
    undefined,
    { type: "nextMatch", direction: -1, count: 3 },
  ]);
  expect(nav.handle({ key: "f" })).toEqual({ type: "hints" });
  expect(nav.handle({ key: ":" })).toEqual({ type: "ex" });
  expect(nav.handle({ key: "Escape" })).toEqual({ type: "cancel" });
});

test("a pending sequence consumes the key and discards the counter", () => {
  const nav = createViewNav();
  expect(nav.handle({ key: "g" })).toBeUndefined();
  expect(nav.pending).toBe("g");
  expect(nav.handle({ key: "x" })).toBeUndefined();
  expect(nav.pending).toBe("");

  expect(press(nav, "5", "g", "0")).toEqual([undefined, undefined, undefined]);
  expect(nav.pending).toBe("");
});

test("0 only counts inside a number and unknown keys reset", () => {
  const nav = createViewNav();
  expect(nav.handle({ key: "0" })).toBeUndefined();
  expect(nav.pending).toBe("");
  expect(press(nav, "1", "0", "k")).toEqual([undefined, undefined, { type: "moveBlock", count: -10 }]);

  expect(nav.handle({ key: "5" })).toBeUndefined();
  expect(nav.handle({ key: "z" })).toBeUndefined();
  expect(nav.pending).toBe("");
});

test("ignores Meta and Alt", () => {
  const nav = createViewNav();
  expect(nav.handle({ key: "j", meta: true })).toBeUndefined();
  expect(nav.handle({ key: "j", alt: true })).toBeUndefined();
  expect(nav.pending).toBe("");
});

test("AltGr is not confused with Ctrl or Alt", () => {
  const nav = createViewNav();
  expect(nav.handle({ key: "]", alt: true, ctrl: true, altGraph: true })).toBeUndefined();
  expect(nav.pending).toBe("]");
  expect(nav.handle({ key: "]", alt: true, ctrl: true, altGraph: true })).toEqual({
    type: "heading",
    direction: 1,
    count: 1,
  });
});

test("x toggles the task under the cursor and discards the pending counter", () => {
  const nav = createViewNav();
  expect(nav.handle({ key: "x" })).toEqual({ type: "toggleTask" });
  expect(press(nav, "3", "x")).toEqual([undefined, { type: "toggleTask" }]);
  expect(nav.pending).toBe("");
});

test("x after a pending prefix toggles nothing", () => {
  const nav = createViewNav();
  expect(press(nav, "g", "x")).toEqual([undefined, undefined]);
  expect(nav.pending).toBe("");
});

test("Ctrl-^ and Ctrl-6 request the alternate file", () => {
  const nav = createViewNav();
  expect(nav.handle({ key: "^", ctrl: true })).toEqual({ type: "alternate" });
  expect(nav.handle({ key: "6", ctrl: true })).toEqual({ type: "alternate" });
  // Without Ctrl they are normal keys: `6` is a counter and `^` does nothing.
  expect(nav.handle({ key: "^" })).toBeUndefined();
  expect(nav.handle({ key: "6" })).toBeUndefined();
  expect(nav.pending).toBe("6");
});

import { expect, test } from "bun:test";
import { createListNav } from "./navigation.ts";

const nav = createListNav();
const key = (key: string, extra: Record<string, boolean> = {}) =>
  nav.handle({ key, ...extra });

test("j/k move with a count and without one", () => {
  expect(key("3")).toBeUndefined();
  expect(key("j")).toEqual({ type: "move", count: 3 });
  expect(key("k")).toEqual({ type: "move", count: -1 });
  expect(key("0")).toBeUndefined(); // a lone `0` is not a command
  expect(key("1")).toBeUndefined();
  expect(key("0")).toBeUndefined();
  expect(key("k")).toEqual({ type: "move", count: -10 });
});

test("gg and G go to the extremes and the g prefix does not conflict", () => {
  expect(key("g")).toBeUndefined();
  expect(nav.pending).toBe("g");
  expect(key("g")).toEqual({ type: "top" });

  // `g` + another key is consumed and cancels the prefix; nothing fires.
  expect(key("g")).toBeUndefined();
  expect(key("x")).toBeUndefined();
  expect(nav.pending).toBe("");

  expect(key("G")).toEqual({ type: "bottom" });
});

test("/ filters, Enter opens and Esc cancels", () => {
  expect(key("/")).toEqual({ type: "filter" });
  expect(key("Enter")).toEqual({ type: "open" });
  expect(key("Escape")).toEqual({ type: "cancel" });
});

test("keys with modifiers pass through without being consumed and clear the pending state", () => {
  expect(key("2")).toBeUndefined();
  expect(key("d", { ctrl: true })).toBeUndefined();
  expect(nav.pending).toBe("");
  expect(key("j", { meta: true })).toBeUndefined();
  expect(key("j", { alt: true })).toBeUndefined();
  // AltGr counts as such: `j` with AltGraph is still a move.
  expect(key("j", { alt: true, altGraph: true })).toEqual({ type: "move", count: 1 });
});

test("reset clears any pending state", () => {
  key("5");
  key("g");
  expect(nav.pending).toBe("5g");
  nav.reset();
  expect(nav.pending).toBe("");
  expect(key("j")).toEqual({ type: "move", count: 1 });
});

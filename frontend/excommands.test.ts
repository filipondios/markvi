import { expect, test } from "bun:test";
import { parseExCommand, parseForce } from "./excommands.ts";

test("canonical aliases shared by editor and view", () => {
  expect(parseExCommand("e notes")).toEqual({
    name: "edit",
    argument: "notes",
    force: false,
  });
  expect(parseExCommand("mv! old new")).toEqual({
    name: "mv",
    argument: "old new",
    force: true,
  });
  expect(parseExCommand("delete thing.md!")?.name).toBe("rm");
  expect(parseExCommand("x")?.name).toBe("wq");
  expect(parseExCommand("nonexistent")).toBeUndefined();
});

test("! attached to the command or at the end of the argument", () => {
  expect(parseForce("!")).toEqual({ force: true, argument: "" });
  expect(parseForce("! foo")).toEqual({ force: true, argument: "foo" });
  expect(parseForce("foo!")).toEqual({ force: true, argument: "foo" });
  expect(parseForce("foo bar")).toEqual({ force: false, argument: "foo bar" });
});

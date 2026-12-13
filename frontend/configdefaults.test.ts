import { expect, test } from "bun:test";
import fixtures from "../tests/fixtures/core.json";
import { defaultConfig, type Config } from "./shared/configdefaults.ts";
import { fileUrl, viewUrl } from "./shared/paths.ts";

// The Rust fixture `default-config` is the reference: the frontend copy is generated
// from the same function, and this test fails if the generated file goes stale.
test("defaultConfig equals the default config of the Rust core", () => {
  const cases = (fixtures as { cases: { id: string; output: unknown }[] }).cases;
  const expected = cases.find((entry) => entry.id === "default-config")!.output as Config;
  expect(defaultConfig()).toEqual(expected);
});

test("defaultConfig returns an independent copy", () => {
  const config = defaultConfig();
  config.editor.number = false;
  config.leaderBindings.pop();
  expect(defaultConfig().editor.number).toBe(true);
  expect(defaultConfig().leaderBindings).toHaveLength(7);
});

test("URL helpers use the generated constants", () => {
  expect(fileUrl("a b/c.md")).toBe("/api/file?path=a%20b%2Fc.md");
  expect(viewUrl("a b/c.md")).toBe("/view/a%20b/c.md");
});

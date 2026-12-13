import { expect, test } from "bun:test";
import fixtures from "../../tests/fixtures/core.json";
import { isCaseSensitive } from "./case.ts";
import { isMarkdownPath, isSafePath, normalizePath } from "./paths.ts";
import { joinRelative, matchWikiLink, wikiStartRegExp } from "./wiki.ts";

// The same fixtures that `tests/core_cases.rs` runs against the Rust core. These are the
// functions that exist on both sides; the rest of the fixtures (`resolve`, `wikiLinks`,
// `hash`) belong to the server only. `defaultConfig` is checked in `configdefaults.test.ts`.
interface Case {
  id: string;
  fn: string;
  args: unknown[];
  output: unknown;
}

const parseWikiLink = (inner: string) => {
  const match = wikiStartRegExp().exec(`[[${inner}]]`);
  return match ? matchWikiLink(match) : null;
};

const implementations: Record<string, (...args: never[]) => unknown> = {
  isCaseSensitive,
  normalizePath,
  isMarkdownPath,
  isSafePath,
  joinRelative,
  parseWikiLink,
};

const cases = (fixtures as { cases: Case[] }).cases.filter((entry) => entry.fn in implementations);

test("every function shared with Rust has fixtures", () => {
  expect(new Set(cases.map((entry) => entry.fn))).toEqual(new Set(Object.keys(implementations)));
});

for (const entry of cases) {
  test(`${entry.fn}: ${entry.id}`, () => {
    const run = implementations[entry.fn] as (...args: unknown[]) => unknown;
    expect(run(...entry.args)).toEqual(entry.output);
  });
}

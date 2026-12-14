import { expect, test } from "bun:test";
import { createLinkCache } from "./linkcache.ts";

function fakeServer() {
  const calls: { from: string; targets: readonly string[] }[] = [];
  let release: (() => void) | null = null;
  let hold = false;
  const resolve = async (from: string, targets: readonly string[]) => {
    calls.push({ from, targets });
    if (hold) await new Promise<void>((done) => (release = done));
    return targets.map((target) => (target === "missing" ? null : `${target}.md`));
  };
  return {
    calls,
    resolve,
    holdNext() {
      hold = true;
    },
    finish() {
      hold = false;
      release?.();
    },
  };
}

test("asks only for unknown targets, without repeating them", async () => {
  const server = fakeServer();
  const cache = createLinkCache(server.resolve);
  expect(cache.get("a.md", "Note")).toBeUndefined();

  expect(await cache.load("a.md", ["Note", "Note", "missing"])).toBe(true);
  expect(server.calls).toEqual([{ from: "a.md", targets: ["Note", "missing"] }]);
  expect(cache.get("a.md", "Note")).toBe("Note.md");
  expect(cache.get("a.md", "missing")).toBeNull();

  await cache.load("a.md", ["Note", "Other"]);
  expect(server.calls[1]).toEqual({ from: "a.md", targets: ["Other"] });
  await cache.load("a.md", ["Note"]);
  expect(server.calls).toHaveLength(2);
});

test("the answer depends on the file where the link is written", async () => {
  const server = fakeServer();
  const cache = createLinkCache(server.resolve);
  await cache.load("a.md", ["Note"]);
  expect(cache.get("b.md", "Note")).toBeUndefined();
});

test("invalidate forgets everything", async () => {
  const server = fakeServer();
  const cache = createLinkCache(server.resolve);
  await cache.load("a.md", ["Note"]);
  cache.invalidate();
  expect(cache.get("a.md", "Note")).toBeUndefined();
});

test("an answer that arrives after an invalidation is dropped", async () => {
  const server = fakeServer();
  const cache = createLinkCache(server.resolve);
  server.holdNext();
  const loading = cache.load("a.md", ["Note"]);
  cache.invalidate();
  server.finish();
  expect(await loading).toBe(false);
  expect(cache.get("a.md", "Note")).toBeUndefined();
});

test("a response with another length is an error and caches nothing", async () => {
  const cache = createLinkCache(async () => ["x.md"]);
  await expect(cache.load("a.md", ["A", "B"])).rejects.toThrow();
  expect(cache.get("a.md", "A")).toBeUndefined();
});

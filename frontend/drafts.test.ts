import { expect, test } from "bun:test";
import {
  DRAFT_PREFIX,
  createDraftStore,
  decideRecovery,
  holdWindowLock,
  isWindowAlive,
  parseDraft,
  serializeDraft,
  type DraftProblem,
  type DraftStorage,
  type StoredDraft,
  type WindowLocks,
} from "./drafts.ts";

class FakeStorage implements DraftStorage {
  data = new Map<string, string>();
  writes = 0;
  failWrites = 0;
  get length() {
    return this.data.size;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.failWrites > 0) {
      this.failWrites--;
      throw new Error("QuotaExceededError");
    }
    this.writes++;
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

/** Manual clock and timers. */
function clock() {
  let time = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => time,
    setTimer: (run: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { at: time + ms, run });
      return id;
    },
    clearTimer: (handle: unknown) => void timers.delete(handle as number),
    advance(ms: number) {
      time += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= time) {
          timers.delete(id);
          timer.run();
        }
      }
    },
    pending: () => timers.size,
  };
}

function setup(owner = "w1", extra: { maxChars?: number; ttlMs?: number } = {}) {
  const storage = new FakeStorage();
  const time = clock();
  const problems: [DraftProblem, string][] = [];
  const store = createDraftStore(storage, {
    owner,
    debounceMs: 500,
    now: time.now,
    setTimer: time.setTimer,
    clearTimer: time.clearTimer,
    onProblem: (problem, path) => problems.push([problem, path]),
    ...extra,
  });
  return { storage, time, store, problems };
}

const key = (path: string) => `${DRAFT_PREFIX}${path}`;
const draft = (over: Partial<StoredDraft> = {}): StoredDraft => ({
  text: "text",
  base: '"abc"',
  owner: "w1",
  at: 1,
  ...over,
});

// --- Serialization -------------------------------------------------------------------

test("serializeDraft and parseDraft are inverses", () => {
  const original = draft({ text: "line 1\nñ 😀\n", base: null });
  expect(parseDraft(serializeDraft(original))).toEqual(original);
});

test("parseDraft discards corrupt content, from another version or with wrong types", () => {
  expect(parseDraft(null)).toBeNull();
  expect(parseDraft("")).toBeNull();
  expect(parseDraft("not json")).toBeNull();
  expect(parseDraft("null")).toBeNull();
  expect(parseDraft("[1,2]")).toBeNull();
  const ok = JSON.parse(serializeDraft(draft()));
  expect(parseDraft(JSON.stringify({ ...ok, v: 2 }))).toBeNull();
  expect(parseDraft(JSON.stringify({ ...ok, text: 5 }))).toBeNull();
  expect(parseDraft(JSON.stringify({ ...ok, owner: undefined }))).toBeNull();
  expect(parseDraft(JSON.stringify({ ...ok, at: "yesterday" }))).toBeNull();
  expect(parseDraft(JSON.stringify({ ...ok, base: 3 }))).toBeNull();
});

// --- Decision ------------------------------------------------------------------------

test("decideRecovery: without a copy or with the owner window open does nothing", () => {
  expect(decideRecovery(null, { text: "x" }, false)).toEqual({ kind: "none" });
  expect(decideRecovery(draft(), { text: "other", etag: '"abc"' }, true)).toEqual({ kind: "none" });
});

test("decideRecovery: if the disk already has the same text the copy is discarded", () => {
  expect(decideRecovery(draft({ text: "same" }), { text: "same", etag: '"zzz"' }, false)).toEqual({
    kind: "discard",
  });
});

test("decideRecovery: with the disk unchanged it recovers without conflict", () => {
  expect(
    decideRecovery(draft({ text: "mine", base: '"abc"', at: 42 }), { text: "disk", etag: '"abc"' }, false),
  ).toEqual({ kind: "restore", text: "mine", stale: false, at: 42 });
});

test("decideRecovery: if the disk changed, or the base was unknown, it recovers as a conflict", () => {
  const changed = decideRecovery(draft({ base: '"abc"' }), { text: "other", etag: '"new"' }, false);
  expect(changed).toMatchObject({ kind: "restore", stale: true });
  const unknown = decideRecovery(draft({ base: null }), { text: "other", etag: '"new"' }, false);
  expect(unknown).toMatchObject({ kind: "restore", stale: true });
  const noEtag = decideRecovery(draft({ base: '"abc"' }), { text: "other" }, false);
  expect(noEtag).toMatchObject({ kind: "restore", stale: true });
});

// --- Store ---------------------------------------------------------------------------

test("save waits for the milliseconds without changes to pass and writes only the last version", () => {
  const { storage, time, store } = setup();
  store.save("a.md", "one", '"e1"');
  time.advance(300);
  store.save("a.md", "one two", '"e1"');
  time.advance(300);
  store.save("a.md", "one two three", '"e1"');
  expect(storage.writes).toBe(0);

  time.advance(500);
  expect(storage.writes).toBe(1);
  expect(store.load("a.md")).toMatchObject({ text: "one two three", base: '"e1"', owner: "w1" });
});

test("flush writes what is pending now and does not repeat identical writes", () => {
  const { storage, time, store } = setup();
  store.save("a.md", "x", null);
  store.save("b.md", "y", null);
  store.flush();
  expect(storage.writes).toBe(2);
  expect(time.pending()).toBe(0);

  store.save("a.md", "x", null);
  store.flush();
  time.advance(1000);
  expect(storage.writes).toBe(2);
});

test("clear deletes its own copy and cancels what is pending", () => {
  const { storage, time, store } = setup();
  store.save("a.md", "x", null);
  store.clear("a.md");
  time.advance(1000);
  expect(storage.data.size).toBe(0);
  expect(storage.writes).toBe(0);

  store.save("b.md", "y", null);
  store.flush();
  expect(storage.data.has(key("b.md"))).toBe(true);
  store.clear("b.md");
  expect(storage.data.has(key("b.md"))).toBe(false);
});

test("clear does not touch another window's copies; remove does", () => {
  const { storage, store } = setup("w1");
  storage.data.set(key("foreign.md"), serializeDraft(draft({ owner: "w2", text: "from another window" })));

  store.clear("foreign.md");
  expect(storage.data.has(key("foreign.md"))).toBe(true);

  store.remove("foreign.md");
  expect(storage.data.has(key("foreign.md"))).toBe(false);
});

test("a window that recovers another window's copy becomes its owner", () => {
  const { storage, store } = setup("w2");
  storage.data.set(key("a.md"), serializeDraft(draft({ owner: "w1", text: "old" })));

  store.save("a.md", "old + changes", '"abc"');
  store.flush();
  expect(store.load("a.md")).toMatchObject({ owner: "w2", text: "old + changes" });

  store.clear("a.md");
  expect(storage.data.has(key("a.md"))).toBe(false);
});

test("load ignores unreadable copies", () => {
  const { storage, store } = setup();
  storage.data.set(key("broken.md"), "{no json");
  expect(store.load("broken.md")).toBeNull();
  expect(store.load("no-exists.md")).toBeNull();
});

test("sweep deletes expired and unreadable ones and respects the rest", () => {
  const { storage, time, store } = setup("w1", { ttlMs: 10_000 });
  const t = time.now();
  storage.data.set(key("old.md"), serializeDraft(draft({ at: t - 20_000 })));
  storage.data.set(key("recent.md"), serializeDraft(draft({ at: t - 1_000 })));
  storage.data.set(key("broken.md"), "garbage");
  storage.data.set("markvi:tabs", '{"tabs":[]}');
  storage.data.set("other-app:draft:x", "not mine");

  store.sweep();
  expect([...storage.data.keys()].sort()).toEqual(
    [key("recent.md"), "markvi:tabs", "other-app:draft:x"].sort(),
  );
});

test("a text that is too large is not copied, warns only once and removes the previous copy", () => {
  const { storage, time, store, problems } = setup("w1", { maxChars: 10 });
  store.save("a.md", "short", null);
  store.flush();
  expect(storage.data.has(key("a.md"))).toBe(true);

  store.save("a.md", "x".repeat(50), null);
  store.save("a.md", "x".repeat(60), null);
  time.advance(1000);
  expect(storage.data.has(key("a.md"))).toBe(false);
  expect(problems).toEqual([["too-large", "a.md"]]);
});

test("if the quota is full it frees expired copies and retries; if it still fails it warns", () => {
  const { storage, time, store, problems } = setup("w1", { ttlMs: 10_000 });
  storage.data.set(key("old.md"), serializeDraft(draft({ at: time.now() - 20_000 })));

  storage.failWrites = 1; // the first write fails, the retry works
  store.save("a.md", "x", null);
  store.flush();
  expect(storage.data.has(key("a.md"))).toBe(true);
  expect(storage.data.has(key("old.md"))).toBe(false);
  expect(problems).toEqual([]);

  storage.failWrites = 2; // the retry fails too
  store.save("b.md", "y", null);
  expect(() => store.flush()).not.toThrow();
  expect(storage.data.has(key("b.md"))).toBe(false);
  expect(problems).toEqual([["quota", "b.md"]]);
});

test("without storage everything is empty operations", () => {
  const store = createDraftStore(null, { owner: "w1" });
  store.save("a.md", "x", null);
  store.flush();
  store.clear("a.md");
  store.remove("a.md");
  store.sweep();
  expect(store.load("a.md")).toBeNull();
});

// --- Open windows -----------------------------------------------------------------

function fakeLocks(held: string[] = []) {
  const requested: string[] = [];
  const locks: WindowLocks = {
    request(name) {
      requested.push(name);
      held.push(name);
      return new Promise(() => {});
    },
    async query() {
      return { held: held.map((name) => ({ name })) };
    },
  };
  return { locks, requested, held };
}

test("holdWindowLock takes a lock with the window identifier", async () => {
  const { locks, requested } = fakeLocks();
  holdWindowLock("abc", locks);
  expect(requested).toEqual(["markvi-window-abc"]);
  expect(await isWindowAlive("abc", locks)).toBe(true);
  expect(await isWindowAlive("other", locks)).toBe(false);
});

test("isWindowAlive answers no if there is no Web Locks or it fails", async () => {
  expect(await isWindowAlive("x", null)).toBe(false);
  expect(await isWindowAlive("x", undefined)).toBe(false);
  const broken: WindowLocks = {
    request: () => new Promise(() => {}),
    query: () => Promise.reject(new Error("SecurityError")),
  };
  expect(await isWindowAlive("x", broken)).toBe(false);
  expect(() => holdWindowLock("x", null)).not.toThrow();
});

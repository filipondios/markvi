import { describe, expect, test } from "bun:test";
import { createLeader, isModifierKey } from "./keys.ts";

describe("createLeader", () => {
  test("ignores keys if the leader has not been pressed", () => {
    const leader = createLeader([{ keys: ["f"], run: () => {} }], { timeout: 0 });
    expect(leader.active).toBe(false);
    expect(leader.feed("f")).toBe("ignored");
  });

  test("runs a single-key action", () => {
    let calls = 0;
    const leader = createLeader([{ keys: ["f"], run: () => calls++ }], { timeout: 0 });

    leader.start();
    expect(leader.active).toBe(true);
    expect(leader.feed("f")).toBe("handled");
    expect(calls).toBe(1);
    expect(leader.active).toBe(false);
  });

  test("supports multi-key sequences", () => {
    const calls: string[] = [];
    const leader = createLeader(
      [
        { keys: ["g", "t"], run: () => calls.push("gt") },
        { keys: ["g", "d"], run: () => calls.push("gd") },
        { keys: ["f"], run: () => calls.push("f") },
      ],
      { timeout: 0 },
    );

    leader.start();
    expect(leader.feed("g")).toBe("pending");
    expect(leader.active).toBe(true);
    expect(leader.feed("t")).toBe("handled");
    expect(calls).toEqual(["gt"]);
  });

  test("an unknown sequence cancels the leader", () => {
    let calls = 0;
    const leader = createLeader([{ keys: ["f"], run: () => calls++ }], { timeout: 0 });

    leader.start();
    expect(leader.feed("x")).toBe("miss");
    expect(leader.active).toBe(false);
    expect(leader.feed("f")).toBe("ignored");
    expect(calls).toBe(0);
  });

  test("cancel() forgets the pending sequence", () => {
    const leader = createLeader([{ keys: ["f"], run: () => {} }], { timeout: 0 });

    leader.start();
    leader.cancel();
    expect(leader.active).toBe(false);
    expect(leader.feed("f")).toBe("ignored");
  });

  test("the sequence expires after the timeout", async () => {
    const leader = createLeader([{ keys: ["f"], run: () => {} }], { timeout: 5 });

    leader.start();
    expect(leader.active).toBe(true);
    await Bun.sleep(20);
    expect(leader.active).toBe(false);
  });

  test("timeout 0 keeps the leader active until cancel or resolve", async () => {
    const leader = createLeader([{ keys: ["f"], run: () => {} }], { timeout: 0 });
    leader.start();
    await Bun.sleep(30);
    expect(leader.active).toBe(true);
    expect(leader.feed("f")).toBe("handled");
    expect(leader.active).toBe(false);
  });

  test("identifies modifiers to ignore them during the leader", () => {
    const modifiers = [
      "Shift", "Control", "Alt", "AltGraph", "Meta", "OS", "Super", "Hyper",
      "Fn", "CapsLock", "NumLock", "ScrollLock",
    ];
    for (const key of modifiers) expect(isModifierKey(key)).toBe(true);
    for (const key of [" ", "Escape", "f", "ArrowDown"]) {
      expect(isModifierKey(key)).toBe(false);
    }

    // The app discards these modifiers before feeding the leader; if one were
    // removed from the list, the exhaustive assertion above would catch it.
    const leader = createLeader([{ keys: ["f"], run: () => {} }], { timeout: 0 });
    leader.start();
    expect(leader.feed("f")).toBe("handled");
  });

  test("exposes the pending sequence and the continuations", () => {
    const leader = createLeader(
      [
        { keys: ["g", "t"], label: "Next tab", run: () => {} },
        { keys: ["g", "d"], label: "Definition", run: () => {} },
        { keys: ["f"], label: "Search", run: () => {} },
      ],
      { timeout: 0 },
    );

    leader.start();
    expect(leader.pending).toEqual([]);
    expect(leader.available().map((action) => action.label)).toEqual([
      "Next tab",
      "Definition",
      "Search",
    ]);

    leader.feed("g");
    expect(leader.pending).toEqual(["g"]);
    expect(leader.available().map((action) => action.label)).toEqual([
      "Next tab",
      "Definition",
    ]);
  });

  test("onCancel is called on cancel, miss or run", () => {
    let cancels = 0;
    const leader = createLeader([{ keys: ["f"], run: () => {} }], {
      timeout: 0,
      onCancel: () => cancels++,
    });

    leader.start();
    leader.cancel();
    expect(cancels).toBe(1);

    leader.start();
    leader.feed("x");
    expect(cancels).toBe(2);

    leader.start();
    leader.feed("f");
    expect(cancels).toBe(3);
  });
});

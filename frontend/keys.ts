// Leader key with sequences: press the leader (`space`), then one or
// more keys. Each action is identified by its sequence, e.g. `["f"]`
// for `space + f` or `["g", "t"]` for `space + g + t`.

export interface LeaderAction {
  /** Keys that follow the leader. */
  keys: readonly string[];
  /** Text for the which-key panel. */
  label?: string;
  run: () => void;
}

export interface LeaderOptions {
  /** Milliseconds before forgetting the pending sequence. `0` disables it. */
  timeout?: number;
  /** Called when the sequence is cancelled (timeout, miss, or executed action). */
  onCancel?: () => void;
}

export type LeaderFeedResult = "pending" | "handled" | "miss" | "ignored";

/** Modifier keys alone must not cancel a leader sequence. */
export function isModifierKey(key: string) {
  return [
    "Shift",
    "Control",
    "Alt",
    "AltGraph",
    "Meta",
    "OS",
    "Super",
    "Hyper",
    "Fn",
    "CapsLock",
    "NumLock",
    "ScrollLock",
  ].includes(key);
}

export interface Leader {
  readonly active: boolean;
  /** Pending sequence, without the leader key. */
  readonly pending: readonly string[];
  start(): void;
  cancel(): void;
  /** Processes a pressed key while the leader is active. */
  feed(key: string): LeaderFeedResult;
  /** Actions that continue the pending sequence. */
  available(): readonly LeaderAction[];
}

const sameSequence = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, index) => key === b[index]);

export function createLeader(actions: readonly LeaderAction[], options: LeaderOptions = {}): Leader {
  const timeout = options.timeout ?? 800;
  let sequence: string[] | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cancel = () => {
    const wasActive = sequence !== null;
    sequence = null;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (wasActive) options.onCancel?.();
  };

  const arm = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = timeout > 0 ? setTimeout(cancel, timeout) : undefined;
  };

  return {
    get active() {
      return sequence !== null;
    },

    get pending() {
      return sequence ? [...sequence] : [];
    },

    start() {
      sequence = [];
      arm();
    },

    cancel,

    available() {
      const current = sequence;
      if (current === null) return [];
      return actions.filter(
        (action) =>
          action.keys.length > current.length &&
          sameSequence(action.keys.slice(0, current.length), current),
      );
    },

    feed(key) {
      if (sequence === null) return "ignored";
      const next = [...sequence, key];
      sequence = next;

      const exact = actions.find((action) => sameSequence(action.keys, next));
      if (exact) {
        cancel();
        exact.run();
        return "handled";
      }

      const isPrefix = actions.some(
        (action) =>
          action.keys.length > next.length &&
          sameSequence(action.keys.slice(0, next.length), next),
      );
      if (isPrefix) {
        arm();
        return "pending";
      }

      cancel();
      return "miss";
    },
  };
}

// Disk events (SSE) shared between browser windows.
//
// Each `EventSource` takes one of the 6 HTTP/1.1 connections the browser
// allows per server: with 6 windows open, the seventh (and all of its `fetch`
// requests) is left waiting. That is why only ONE window, the leader, opens the stream and
// relays the events to the others through a `BroadcastChannel`.
//
// The leader is chosen with Web Locks: the browser releases the lock only when that
// window closes or is discarded, and then the next one in the queue takes over.
// Without Web Locks or without BroadcastChannel a stream of its own is opened, and this
// window is always the leader.

import type { DiskEvent as WireDiskEvent } from "./generated/DiskEvent.ts";

/** `resync` travels as its own SSE event, never as the data of a message. */
export type DiskEventType = Exclude<WireDiskEvent["type"], "resync">;

export type DiskEvent = Omit<WireDiskEvent, "type"> & { type: DiskEventType };

export interface LockManagerLike {
  request(
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown) => Promise<void> | void,
  ): Promise<unknown>;
  request(name: string, callback: (lock: unknown) => Promise<void> | void): Promise<unknown>;
}

export interface ChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export interface SourceLike {
  addEventListener(
    type: "open" | "message" | "resync",
    listener: (event: { data?: string }) => void,
  ): void;
  close(): void;
}

export interface EventHubOptions {
  url: string;
  /** A file changed or disappeared on disk. */
  onEvent(event: DiskEvent): void;
  /**
   * Some event may have been missed and the state must be reviewed. `full` is
   * `false` on the first connection (refreshing the index is enough) and `true` when
   * reconnecting or inheriting the stream from another window (also review the tabs).
   */
  onResync(full: boolean): void;
  /** Browser dependencies, replaceable in tests. */
  locks?: LockManagerLike | null;
  createChannel?: ((name: string) => ChannelLike) | null;
  createSource?: (url: string) => SourceLike;
}

export interface EventHub {
  /** Is this the window that has the stream open? */
  readonly leader: boolean;
  close(): void;
}

const CHANNEL_NAME = "markvi-events";
const LOCK_NAME = "markvi-events-leader";

type Relay = { kind: "event"; event: DiskEvent } | { kind: "resync" };

/** Validates a received event (from the server or another window). */
export function parseDiskEvent(value: unknown): DiskEvent | null {
  if (!value || typeof value !== "object") return null;
  const { type, path } = value as { type?: unknown; path?: unknown };
  if ((type !== "change" && type !== "delete") || typeof path !== "string") return null;
  return { type, path };
}

function parseRelay(value: unknown): Relay | null {
  if (!value || typeof value !== "object") return null;
  const message = value as { kind?: unknown; event?: unknown };
  if (message.kind === "resync") return { kind: "resync" };
  if (message.kind === "event") {
    const event = parseDiskEvent(message.event);
    return event ? { kind: "event", event } : null;
  }
  return null;
}

export function createEventHub(options: EventHubOptions): EventHub {
  const locks =
    options.locks !== undefined
      ? options.locks
      : ((globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks ?? null);
  const makeChannel =
    options.createChannel !== undefined
      ? options.createChannel
      : typeof BroadcastChannel === "function"
        ? (name: string): ChannelLike => new BroadcastChannel(name) as unknown as ChannelLike
        : null;
  const makeSource =
    options.createSource ?? ((url: string): SourceLike => new EventSource(url) as unknown as SourceLike);

  let closed = false;
  let leader = false;
  let source: SourceLike | undefined;
  let release: (() => void) | undefined;
  let channel: ChannelLike | null = null;

  const hub: EventHub = {
    get leader() {
      return leader;
    },
    close() {
      closed = true;
      leader = false;
      source?.close();
      source = undefined;
      release?.();
      release = undefined;
      if (channel) channel.onmessage = null;
      channel?.close();
      channel = null;
    },
  };

  // Opens the server stream and distributes it: to this window directly and to the rest
  // through the channel (the sender does not receive its own messages).
  function openStream(takeover: boolean) {
    if (closed) return;
    leader = true;
    let opened = false;
    const stream = makeSource(options.url);
    source = stream;

    const relay = (message: Relay) => {
      try {
        channel?.postMessage(message);
      } catch {
        // A closed channel must not break the stream of its own.
      }
    };

    // On connecting (or reconnecting) the state is reviewed: some event may have been
    // missed between the initial load and the opening of the stream, during a
    // reconnection, or while no window had the stream.
    stream.addEventListener("open", () => {
      const full = opened || takeover;
      opened = true;
      options.onResync(full);
      if (full) relay({ kind: "resync" });
    });

    // The server warns that the event buffer overflowed: something changed
    // without the notice arriving, so the full state must be reviewed.
    stream.addEventListener("resync", () => {
      if (closed) return;
      options.onResync(true);
      relay({ kind: "resync" });
    });

    stream.addEventListener("message", (message) => {
      let raw: unknown;
      try {
        raw = JSON.parse(message.data ?? "");
      } catch {
        return;
      }
      const event = parseDiskEvent(raw);
      if (!event) return;
      options.onEvent(event);
      relay({ kind: "event", event });
    });
  }

  if (!locks || !makeChannel) {
    openStream(false);
    return hub;
  }

  channel = makeChannel(CHANNEL_NAME);
  channel.onmessage = (message) => {
    const relay = parseRelay(message.data);
    if (!relay) return;
    // The leader distributes its own events: whatever arrives through the channel is foreign.
    if (relay.kind === "event") options.onEvent(relay.event);
    else options.onResync(true);
  };

  // First it tries to take the lock without waiting: if it is free this window is
  // the first leader. If not, it queues and, when its turn comes, it inherits the stream
  // (`takeover`) without knowing which events happened in between.
  const hold = (takeover: boolean) => (): Promise<void> => {
    if (closed) return Promise.resolve();
    openStream(takeover);
    // The lock is held while the promise is pending.
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  };

  const acquire = async () => {
    try {
      let granted = false;
      await locks.request(LOCK_NAME, { ifAvailable: true }, (lock) => {
        if (!lock) return;
        granted = true;
        return hold(false)();
      });
      if (granted || closed) return;
      await locks.request(LOCK_NAME, hold(true));
    } catch {
      // Web Locks did not work: a stream of its own is opened instead of being left without notices.
      if (!closed && !source) openStream(false);
    }
  };
  void acquire();

  return hub;
}

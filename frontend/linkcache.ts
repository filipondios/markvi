// Cache of resolved links. The server is the only one that knows how to resolve a
// link (`POST /api/resolve`); this only avoids asking again for what it already
// answered, until the set of files changes.

export type ResolveFn = (
  from: string,
  targets: readonly string[],
) => Promise<readonly (string | null)[]>;

const MAX_ENTRIES = 5000;

export function createLinkCache(resolve: ResolveFn) {
  let cache = new Map<string, string | null>();
  let generation = 0;
  const key = (from: string, target: string) => `${from}\0${target}`;

  return {
    /** The answer for a link; `undefined` if it was not asked yet. */
    get(from: string, target: string): string | null | undefined {
      return cache.get(key(from, target));
    },

    /**
     * Asks for the targets that are not known. `false` if the cache was invalidated
     * while waiting: the answers are dropped and the caller must ask again.
     */
    async load(from: string, targets: readonly string[]): Promise<boolean> {
      const unknown = [...new Set(targets)].filter((target) => !cache.has(key(from, target)));
      if (unknown.length === 0) return true;
      const started = generation;
      const answers = await resolve(from, unknown);
      if (started !== generation) return false;
      if (answers.length !== unknown.length) throw new Error("Unexpected resolve response.");
      if (cache.size + unknown.length > MAX_ENTRIES) cache = new Map();
      unknown.forEach((target, index) => cache.set(key(from, target), answers[index] ?? null));
      return true;
    },

    /** The set of files changed: what was answered may not be true anymore. */
    invalidate() {
      generation++;
      cache = new Map();
    },
  };
}

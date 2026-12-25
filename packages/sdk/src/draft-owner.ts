import type { StoragePlugin } from '@ua/core';

/** `in-use`: someone else owns the draft. `unsupported`: this page cannot find out, as on plain http. */
export type Refusal = 'in-use' | 'unsupported';
type Release = () => Promise<void>;

/** Reopening waits this long for a store that hangs, then goes on without the draft. */
const TURN_LIMIT_MS = 30_000;

/** Claims on stores that only the holder of the object can reach, so the page is enough. */
const claimedHere = new WeakMap<StoragePlugin, Set<string>>();

function claimHere(store: StoragePlugin, scopeKey: string): Release | Refusal {
  const keys = claimedHere.get(store) ?? new Set<string>();
  claimedHere.set(store, keys);
  if (keys.has(scopeKey)) return 'in-use';
  keys.add(scopeKey);
  return async () => void keys.delete(scopeKey);
}

/** Never waits for another owner: whoever comes second opens without the draft. */
async function claim(store: StoragePlugin, scopeKey: string): Promise<Release | Refusal> {
  const { storeName = store.id } = store;
  if (storeName === null) return claimHere(store, scopeKey);
  // Missing on plain http pages and in older browsers.
  const locks = navigator.locks as LockManager | null | undefined;
  if (!locks) return 'unsupported';
  return new Promise((resolve) => {
    // In a function of its own, because sandboxed pages throw right away.
    const request = (async () =>
      locks.request(`pinmark-draft:${storeName}:${scopeKey}`, { ifAvailable: true }, (lock) => {
        if (!lock) return resolve('in-use');
        return new Promise<void>((free) => {
          resolve(async () => {
            free();
            await request;
          });
        });
      }))();
    request.catch(() => resolve('unsupported'));
  });
}

function atMost(work: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void work.finally(() => clearTimeout(timer)).then(resolve, () => resolve());
  });
}

/**
 * The one place that decides who may touch a stored draft. An annotator owns the draft of a store and
 * scope key from before it is read until its last write is through; everyone else goes without.
 * Nothing is shared, so nothing has to be merged.
 */
export function createDraftOwner() {
  /** What the open layer uses. */
  let current: { scopeKey: string; claimed: Promise<Release | Refusal> } | null = null;
  /** Uses that end, by key. */
  const turns = new Map<string, Promise<void>>();
  const writes = new Map<string, Set<Promise<unknown>>>();

  return {
    /**
     * Resolves to null for the owner. Waits for the last use of the same draft by this annotator, so
     * that closing and opening again does not lock itself out.
     */
    async take(store: StoragePlugin, scopeKey: string, signal: AbortSignal): Promise<Refusal | null> {
      await turns.get(scopeKey);
      signal.throwIfAborted();
      const claimed = claim(store, scopeKey);
      current = { scopeKey, claimed };
      const result = await claimed;
      signal.throwIfAborted();
      return typeof result === 'function' ? null : result;
    },

    /**
     * Ends the use by the open layer. `written` resolves when that layer writes no more. The draft
     * stays taken until then, however long a store hangs.
     */
    giveBack(written: () => Promise<void>): void {
      if (!current) return;
      const { scopeKey, claimed } = current;
      current = null;
      const freed = (async () => {
        const release = await claimed;
        if (typeof release !== 'function') return;
        await written();
        // A plugin may still be writing although its host has given up on it.
        await Promise.allSettled(writes.get(scopeKey) ?? []);
        await release();
      })();
      const turn = atMost(freed, TURN_LIMIT_MS);
      turns.set(scopeKey, turn);
      void turn.then(() => {
        if (turns.get(scopeKey) === turn) turns.delete(scopeKey);
      });
    },

    /** Resolves when all uses that end by now have ended. */
    settled: (): Promise<void> => Promise.all(turns.values()).then(() => undefined),

    /** Told about every call that changes the store, by the wrapper around the plugin. */
    track<T>(scopeKey: string, work: Promise<T>): Promise<T> {
      const running = writes.get(scopeKey) ?? new Set();
      writes.set(scopeKey, running.add(work));
      const done = () => {
        running.delete(work);
        if (running.size === 0 && writes.get(scopeKey) === running) writes.delete(scopeKey);
      };
      work.then(done, done);
      return work;
    },
  };
}

export type DraftOwner = ReturnType<typeof createDraftOwner>;

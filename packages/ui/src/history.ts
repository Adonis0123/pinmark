const LIMIT = 100;
const DEFAULT_COALESCE_MS = 600;

export type History<T> = {
  /** `state` is what a later undo returns to. */
  push(state: T): void;
  /** Replaces the top undo snapshot in place (or pushes if empty) and clears redo. */
  replaceTop(state: T): void;
  /**
   * Pushes `state` unless the immediately preceding coalesced edit had the same `key` within
   * `windowMs`, keeping the original pre-burst snapshot as one undo step.
   */
  pushCoalesced(key: string, state: T, windowMs?: number, now?: number): boolean;
  /** Transforms every stored undo/redo snapshot (e.g., remapping frame ids after a frame swap). */
  map(transform: (state: T) => T): void;
  undo(current: T): T | undefined;
  redo(current: T): T | undefined;
};

/** Undo and redo steps. States are immutable sessions that share their blobs, so they are cheap. */
export function createHistory<T>(): History<T> {
  let past: T[] = [];
  let future: T[] = [];
  let coalesced: { key: string; at: number } | null = null;

  return {
    push(state: T): void {
      past = [...past, state].slice(-LIMIT);
      future = [];
      coalesced = null;
    },
    replaceTop(state: T): void {
      if (past.length === 0) past = [state];
      else past = [...past.slice(0, -1), state];
      future = [];
      coalesced = null;
    },
    pushCoalesced(
      key: string,
      state: T,
      windowMs: number = DEFAULT_COALESCE_MS,
      now: number = Date.now(),
    ): boolean {
      if (
        coalesced !== null &&
        coalesced.key === key &&
        past.length > 0 &&
        now - coalesced.at <= windowMs
      ) {
        coalesced = { key, at: now };
        future = [];
        return false;
      }
      past = [...past, state].slice(-LIMIT);
      future = [];
      coalesced = { key, at: now };
      return true;
    },
    map(transform: (state: T) => T): void {
      past = past.map(transform);
      future = future.map(transform);
    },
    undo(current: T): T | undefined {
      coalesced = null;
      const target = past.pop();
      if (target !== undefined) future.push(current);
      return target;
    },
    redo(current: T): T | undefined {
      coalesced = null;
      const target = future.pop();
      if (target !== undefined) past.push(current);
      return target;
    },
  };
}

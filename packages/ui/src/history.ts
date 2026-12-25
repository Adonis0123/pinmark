const LIMIT = 100;

/** Undo and redo steps. States are immutable sessions that share their blobs, so they are cheap. */
export function createHistory<T>() {
  let past: T[] = [];
  let future: T[] = [];
  return {
    /** `state` is what a later undo returns to. */
    push(state: T): void {
      past = [...past, state].slice(-LIMIT);
      future = [];
    },
    undo(current: T): T | undefined {
      const target = past.pop();
      if (target !== undefined) future.push(current);
      return target;
    },
    redo(current: T): T | undefined {
      const target = future.pop();
      if (target !== undefined) past.push(current);
      return target;
    },
  };
}

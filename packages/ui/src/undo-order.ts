/** A change beside the text, such as an image that was added. */
export type Step = {
  undo(): void;
  redo(): void;
  /** Nothing is left of it, so it is passed over. */
  isVoid?(): boolean;
};

export type Direction = 'undo' | 'redo';

/** Typing of one kind in a row, from the text before it to the text after it. */
type Run = { kind: string; start: string; end: string; isJoined: boolean };

const kindOf = (inputType: string): string => {
  if (inputType.startsWith('delete')) return 'delete';
  return /Paste|Drop|Replacement/.test(inputType) ? inputType : 'typing';
};
const merges = (kind: string): boolean => kind === 'typing' || kind === 'delete';

/**
 * Puts the browser's own undo steps for text and the steps of other parts into one order. The
 * browser does not tell how it groups typing, so its position is read from the text it returns to.
 */
export function createUndoOrder() {
  // The next one to take back or to repeat is the last one of its list.
  const done: Array<Run | Step> = [];
  let undone: Array<Run | Step> = [];
  /** The browser stopped in the middle of the run on top of `done`. */
  let isInside = false;
  let isOpen = false;
  let joinsNextPaste = false;
  /** What the browser was asked for and has not answered yet. */
  let asked: Run | null = null;
  const isRun = (entry: Run | Step | undefined): entry is Run => entry !== undefined && 'kind' in entry;

  function undid(text: string): void {
    for (let i = done.length - 1; i >= 0; i -= 1) {
      const entry = done[i];
      if (!isRun(entry)) break;
      if (entry.start !== text) continue;
      undone.push(...done.splice(i).reverse());
      isInside = false;
      const partner = done.at(-1);
      if (!entry.isJoined || !partner || isRun(partner)) return;
      partner.undo();
      undone.push(partner);
      done.pop();
      return;
    }
    isInside = isRun(done.at(-1));
  }

  function redid(text: string): void {
    const top = done.at(-1);
    if (isInside && isRun(top) && top.end === text) {
      isInside = false;
      return;
    }
    for (let i = undone.length - 1; i >= 0; i -= 1) {
      const entry = undone[i];
      if (!isRun(entry)) break;
      if (entry.end !== text) continue;
      done.push(...undone.splice(i).reverse());
      isInside = false;
      return;
    }
    if (!isInside && isRun(undone.at(-1))) {
      done.push(undone.pop()!);
      isInside = true;
    }
  }

  return {
    /** The text changed by typing, pasting or deleting. */
    typed(inputType: string, start: string, end: string): void {
      const kind = kindOf(inputType);
      const top = done.at(-1);
      undone = [];
      asked = null;
      if (isInside && isRun(top)) top.end = start;
      isInside = false;
      if (isOpen && isRun(top) && top.kind === kind) top.end = end;
      else done.push({ kind, start, end, isJoined: joinsNextPaste && kind === 'insertFromPaste' });
      joinsNextPaste = false;
      isOpen = merges(kind);
    },
    /** The browser took text back or repeated it. */
    travelled(direction: Direction, text: string): void {
      asked = null;
      isOpen = false;
      if (direction === 'undo') undid(text);
      else redid(text);
    },
    add(step: Step): void {
      undone = [];
      isInside = false;
      isOpen = false;
      done.push(step);
    },
    /** The text that is about to be pasted came together with the newest step. */
    joinPaste: () => void (joinsNextPaste = true),
    size: () => done.length,
    /**
     * Does the next step. `text`: the browser has to do it (or the rest of it). `empty`: there is
     * nothing left, and the browser must not go on, because its next step belongs to something else.
     */
    next(direction: Direction): 'done' | 'text' | 'empty' {
      const [from, to] = direction === 'undo' ? [done, undone] : [undone, done];
      if (direction === 'redo' && isInside) return 'text';
      for (;;) {
        const entry = from.at(-1);
        if (!entry) return 'empty';
        if (isRun(entry)) {
          if (asked !== entry) {
            asked = entry;
            return 'text';
          }
          // Asked before and nothing happened: the browser has lost this one.
          asked = null;
          isInside = false;
          from.pop();
          continue;
        }
        from.pop();
        if (entry.isVoid?.()) continue;
        to.push(entry);
        entry[direction]();
        const after = from.at(-1);
        return direction === 'redo' && isRun(after) && after.isJoined ? 'text' : 'done';
      }
    },
  };
}

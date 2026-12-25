/** On the page, because every entry of this package and every copy of it is a bundle of its own. */
const KEY = Symbol.for('pinmark.fullscreen-layer');
type Page = { [KEY]?: { container: Node } | undefined };
const page = globalThis as Page;

export const ALREADY_OPEN =
  'Another annotator is already open and covers the page. Close it before opening the next one';

/** An annotator whose surroundings were taken out of the page cannot be closed by the user. */
export const isPageCovered = (): boolean => page[KEY]?.container.isConnected === true;

/** Marks the page as covered until the returned function runs. */
export function coverPage(container: Node): () => void {
  const mine = { container };
  page[KEY] = mine;
  return () => {
    if (page[KEY] === mine) page[KEY] = undefined;
  };
}

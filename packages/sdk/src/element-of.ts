/**
 * The element behind a target, which may be wrapped as `{ element, blob }`. By property instead of
 * `instanceof`: elements of a same-origin iframe belong to another realm.
 */
export function elementOf(target: unknown): Element | undefined {
  const isElement = (value: unknown): value is Element =>
    typeof value === 'object' && value !== null && (value as Node).nodeType === 1;
  if (isElement(target)) return target;
  if (typeof target !== 'object' || target === null || !('element' in target)) return undefined;
  return isElement(target.element) ? target.element : undefined;
}

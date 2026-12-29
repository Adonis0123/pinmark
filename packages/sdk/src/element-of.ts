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

function isDocumentNode(value: unknown): value is Document {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Node).nodeType === 9 &&
    'documentElement' in value
  );
}

export type PageTargetLike =
  | Document
  | {
      kind: 'page';
      engine?: 'display-media' | 'snapdom';
      document?: Document;
      live?: boolean;
    };

/** Structural check for a page capture target (`Document` or `{ kind: 'page', ... }`). */
export function isPageTargetLike(target: unknown): target is PageTargetLike {
  if (isDocumentNode(target)) return true;
  if (typeof target !== 'object' || target === null || !('kind' in target)) return false;
  if ((target as { kind: unknown }).kind !== 'page') return false;
  const obj = target as { engine?: unknown; document?: unknown; live?: unknown };
  if (obj.engine !== undefined && obj.engine !== 'display-media' && obj.engine !== 'snapdom') {
    return false;
  }
  if (obj.document !== undefined && !isDocumentNode(obj.document)) return false;
  if (obj.live !== undefined && typeof obj.live !== 'boolean') return false;
  return true;
}

/** The `Document` targeted by a `PageTarget`, or `undefined` for non-page targets. */
export function pageDocumentOf(target: unknown): Document | undefined {
  if (!isPageTargetLike(target)) return undefined;
  if (isDocumentNode(target)) return target;
  return target.document ?? (typeof document !== 'undefined' ? document : undefined);
}

/** True for a key that belongs to an input method. Safari reports its final Enter as 229 only. */
export const isImeKey = (event: KeyboardEvent): boolean =>
  event.isComposing || event.keyCode === 229 || event.key === 'Process';

/** Follows the compositions of one field. The result is true while one runs or has just ended. */
export function watchComposition(field: HTMLElement, signal: AbortSignal): () => boolean {
  let isRunning = false;
  let hasJustEnded = false;
  const end = () => {
    if (!isRunning) return;
    isRunning = false;
    // Safari sends `compositionend` before the key that caused it, in the same task (WebKit 317127).
    hasJustEnded = true;
    setTimeout(() => (hasJustEnded = false));
  };
  field.addEventListener('compositionstart', () => (isRunning = true), { signal });
  field.addEventListener('compositionend', end, { signal });
  // Losing the focus ends a composition, but not every browser says so. Enter must keep working.
  field.addEventListener('blur', end, { signal });
  return () => isRunning || hasJustEnded;
}

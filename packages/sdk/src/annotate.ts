import type { Annotator, AnnotatorTarget, CreateAnnotatorOptions } from './browser-annotator.js';
import { createAnnotator, keepsHistory } from './browser-annotator.js';
import type { CloseReason } from './create-annotator.js';
import { elementOf, pageDocumentOf } from './element-of.js';

export type AnnotateOptions = Omit<CreateAnnotatorOptions, 'openOnPaste'>;

/** By element or document, because every call may bring a new wrapper around the same target. */
const running = new Map<unknown, Promise<CloseReason>>();

/**
 * Opens an annotator on the target and resolves once it is closed and cleaned up: `sent` or
 * `dismissed`. What was sent goes to `onSend`.
 */
export function annotate(
  target: AnnotatorTarget,
  options: AnnotateOptions = {},
): Promise<CloseReason> {
  // A double click on the button must not stack two layers on the same image or page.
  const picture = elementOf(target) ?? pageDocumentOf(target) ?? target;
  const current = running.get(picture);
  if (current) return current;
  let annotator: Annotator | undefined;
  const run = new Promise<CloseReason>((resolve, reject) => {
    annotator = createAnnotator({
      ...options,
      // Only the built-in history is known to outlive this call. With it, the annotator decides.
      confirmClose: options.confirmClose ?? (keepsHistory(options) ? undefined : true),
      onClose: (reason) => {
        resolve(reason);
        options.onClose?.(reason);
      },
    });
    annotator.open(target).catch(reject);
  }).finally(() => {
    running.delete(picture);
    return annotator?.destroy();
  });
  running.set(picture, run);
  return run;
}

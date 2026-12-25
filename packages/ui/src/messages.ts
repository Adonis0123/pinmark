import type { OutputDelivery } from '@ua/core';
import { HiddenPictureError, isPinmarkError } from '@ua/core';
import { ClipboardUnavailableError } from './clipboard.js';
import { PixelsUnavailableError, UnusablePayloadError } from './payload.js';
import type { Strings } from './strings.js';
import { ownWords, wordingFor } from './wording.js';

function causes(error: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let e = error; e !== undefined && e !== null && chain.length < 8; ) {
    chain.push(e);
    e = e instanceof Error ? e.cause : undefined;
  }
  return chain;
}

const isUndrawable = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'IMAGE_UNREADABLE';

/** The site refuses the pixels, as opposed to pixels that were read and then could not be drawn. */
function isRefused(error: unknown): boolean {
  // The database and the clipboard have security errors of their own.
  const isAboutPicture =
    !isPinmarkError(error, 'STORAGE') &&
    !(isPinmarkError(error, 'OUTPUT') && 'phase' in error && error.phase === 'deliver');
  return causes(error).some(
    (e) =>
      e instanceof Error &&
      ((e.name === 'SecurityError' && isAboutPicture) ||
        (isUndrawable(e) && !('reason' in e && e.reason === 'decode'))),
  );
}

/** What `ImageRequestError` says about a request that gets the same answer every time. */
const lostRequest = (error: unknown): Error | undefined =>
  causes(error).find(
    (e): e is Error =>
      e instanceof Error &&
      e.name === 'ImageRequestError' &&
      'canRetry' in e &&
      e.canRetry === false,
  );

const wordsOf = (error: unknown, strings: Strings): string | undefined =>
  error instanceof Error && 'wordings' in error ? ownWords(error.wordings, strings) : undefined;

/**
 * Why the picture cannot be had, also not on another try: `reason` is the end of a sentence, `text`
 * a whole message. Null for every failure that may pass.
 */
export function outOfReach(
  error: unknown,
  strings: Strings,
): { reason: string; text: string } | null {
  const words = strings.errors;
  if (isRefused(error)) return { reason: words.blockedReason, text: words.pixelsBlocked };
  const lost = lostRequest(error);
  if (lost) {
    const message = wordsOf(lost, strings) ?? lost.message;
    return { reason: words.lostReason(message), text: words.lost(message) };
  }
  if (!causes(error).some((e) => e instanceof PixelsUnavailableError)) return null;
  return { reason: words.missingReason, text: words.pixelsMissing };
}

/**
 * The cause, as a part of a sentence. Messages in code are English, so there the root says most. In
 * any other language the nearest cause to it that has words of its own is better than a quote.
 */
function detailOf(chain: readonly unknown[], strings: Strings): string {
  const root = chain.at(-1);
  const message = root instanceof Error ? root.message : '';
  const translated =
    strings.language === 'en'
      ? wordsOf(root, strings)
      : chain
          .map((e) => wordsOf(e, strings) ?? (isUndrawable(e) ? strings.errors.undrawn : undefined))
          .findLast((words) => words !== undefined);
  const detail = translated ?? message;
  return detail === '' ? '' : strings.errors.detail(detail);
}

/**
 * One sentence on what happened and one on what the user can do. `delivery` is what the output that
 * failed declares.
 */
export function describeError(
  error: unknown,
  strings: Strings,
  options: { pixelsMissing?: boolean; delivery?: OutputDelivery | undefined } = {},
): string {
  const words = strings.errors;
  const chain = causes(error);
  const lost = outOfReach(error, strings);
  if (lost) return lost.text;
  if (chain.some((e) => e instanceof ClipboardUnavailableError)) {
    return words.noClipboard;
  }
  const hidden = chain.find((e) => e instanceof HiddenPictureError);
  if (hidden) return words.hiddenPicture(hidden.seq);
  const unusable = chain.find((e) => e instanceof UnusablePayloadError);
  // Outputs leave a picture out when its pixels cannot be read, instead of failing.
  if (unusable && options.pixelsMissing) return words.pixelsMissing;
  if (unusable) return words[unusable.reason];
  const delivering = isPinmarkError(error, 'OUTPUT') && 'phase' in error && error.phase === 'deliver';
  if (isPinmarkError(error, 'REDACTION')) {
    return words.redaction;
  }
  if (isPinmarkError(error, 'STORAGE')) {
    return words.storage;
  }
  const root = chain.at(-1);
  const detail = detailOf(chain, strings);
  const refused = root instanceof DOMException && root.name === 'NotAllowedError';
  if (delivering) {
    const { delivery } = options;
    const copies = delivery === 'clipboard' || delivery === 'clipboard-and-download';
    if (copies && !(navigator.clipboard as Clipboard | undefined)) {
      return words.noClipboardHere;
    }
    if (copies && refused) return words.clipboardRefused;
    return wordingFor(delivery, strings).failed(detail);
  }
  if (refused) return words.clipboardRefused;
  return words.other(detail);
}

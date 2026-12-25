import type { OutputPlugin, Wordings } from '@ua/core';
import { OutputError } from '@ua/core';

export const SEND_OUTPUT_ID = 'host-callback';
const LABELS: Wordings = { en: 'Numbered image and text', zh: '标号图和文字' };
const STILL_SENDING: Wordings = {
  en: 'The last one is still being sent',
  zh: '上一次还在发送',
};

/** What the user sent, after redaction: the same content that the preview showed. */
export type SendResult = {
  /**
   * Markdown: every comment with its position, then facts about the page and browser in a block
   * marked as untrusted data.
   */
  text: string;
  /**
   * PNG of the picture with the numbered marks, hidden areas blacked out. Null when its pixels
   * cannot be had: the site that hosts the image does not allow reading them, or no longer has it.
   */
  image: Blob | null;
  /** Reference images the user added to comments. `text` refers to them by `filename`. */
  attachments: Array<{ filename: string; blob: Blob }>;
};

export type SendContext = {
  /** Aborts when the user leaves or the annotator is closed before the callback is done. */
  signal: AbortSignal;
};

/**
 * True when the browser keeps the pixels from the page, or the server will not send them next time
 * either. Every other failure may be gone on the next try, so the user has to hear about it.
 */
function isOutOfReach(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'SecurityError') return true;
  // `ImageRequestError` of `@ua/plugins-builtin`, for the same reason as below.
  if (error.name === 'ImageRequestError') return 'canRetry' in error && error.canRetry === false;
  // `ImageUnreadableError` of `@ua/browser`, which the custom entry must not load.
  if (!('code' in error) || error.code !== 'IMAGE_UNREADABLE') return false;
  return !('reason' in error && error.reason === 'decode');
}

/** Hands a delivery to the page instead of the clipboard. A rejection keeps the annotations. */
export function createSendOutput(
  onSend: (result: SendResult, context: SendContext) => unknown,
): OutputPlugin {
  /** Until the callback is over, even when nobody waits for it any more. */
  let pending = false;
  /** Why the last picture is missing. The payload has no field for it. */
  let imageError: unknown;
  return {
    id: SEND_OUTPUT_ID,
    kind: 'output',
    label: LABELS.en,
    labels: LABELS,
    supports: ['sdk'],
    capabilities: ['read:redacted-image'],
    async format(session, { itemIds, signal }, { text, images, attachments }) {
      imageError = undefined;
      const annotatedPng = await images.annotated().catch((error: unknown) => {
        signal.throwIfAborted();
        // The preview explains a missing image only for a picture that is known by its link.
        if (session.frames[0]?.asset.kind !== 'url' || !isOutOfReach(error)) throw error;
        imageError = error;
        return undefined;
      });
      return {
        kind: 'bundle',
        text: text.formatAnnotatedMarkdown(session, { itemIds }),
        ...(annotatedPng && { annotatedPng }),
        ...(attachments.length > 0 && { attachments: [...attachments] }),
      };
    },
    imageProblem: () => imageError,
    // The callback runs before the first await, so it may use the clipboard within the click.
    async deliver(payload, { signal }) {
      if (payload.kind !== 'bundle') {
        throw new OutputError('Expected a text and image bundle', SEND_OUTPUT_ID, 'deliver');
      }
      signal.throwIfAborted();
      if (pending) {
        const error = new OutputError(STILL_SENDING.en, SEND_OUTPUT_ID, 'deliver');
        throw Object.assign(error, { wordings: STILL_SENDING });
      }
      const attachments = (payload.attachments ?? []).map(({ filename, blob }) => ({ filename, blob }));
      pending = true;
      try {
        await onSend(
          { text: payload.text, image: payload.annotatedPng ?? null, attachments },
          { signal },
        );
      } finally {
        pending = false;
      }
      signal.throwIfAborted();
    },
  };
}

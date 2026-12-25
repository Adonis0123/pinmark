import type { ImageAsset } from '@ua/core';

export type ImageUnreadableReason = Extract<ImageAsset, { kind: 'url' }>['reason'] | 'decode';

/**
 * The pixels cannot be read, so no redrawn image exists. Offer text output instead.
 * Core reports it as the `cause` of an `OutputError` or `StorageError`.
 */
export class ImageUnreadableError extends Error {
  readonly code = 'IMAGE_UNREADABLE';
  readonly reason: ImageUnreadableReason;

  constructor(reason: ImageUnreadableReason, options?: { cause?: unknown }) {
    super(`Cannot read the image pixels (${reason})`, options);
    this.name = 'ImageUnreadableError';
    this.reason = reason;
  }
}

/** Checks `code`, so it also works when this package is bundled more than once. */
export function isImageUnreadableError(error: unknown): error is ImageUnreadableError {
  return error instanceof Error && 'code' in error && error.code === 'IMAGE_UNREADABLE';
}

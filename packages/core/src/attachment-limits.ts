import type { ValidationIssue } from './errors.js';
import { ValidationError } from './errors.js';
import { RECOGNIZED_IMAGE_TYPES } from './image-header.js';

export const MAX_ATTACHMENTS_PER_ITEM = 4;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_MIME_TYPES: readonly string[] = Object.freeze([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export type AttachmentLimits = {
  maxPerItem: number;
  /** Per image, inclusive. */
  maxBytes: number;
  mimeTypes: readonly string[];
};

export const DEFAULT_ATTACHMENT_LIMITS: Readonly<AttachmentLimits> = Object.freeze({
  maxPerItem: MAX_ATTACHMENTS_PER_ITEM,
  maxBytes: MAX_ATTACHMENT_BYTES,
  mimeTypes: ATTACHMENT_MIME_TYPES,
});

/** Defaults filled in. Rejects types whose content core cannot tell, as a claim is not evidence. */
export function resolveAttachmentLimits(
  given: Partial<AttachmentLimits> = {},
): Readonly<AttachmentLimits> {
  const limits: AttachmentLimits = {
    maxPerItem: given.maxPerItem ?? MAX_ATTACHMENTS_PER_ITEM,
    maxBytes: given.maxBytes ?? MAX_ATTACHMENT_BYTES,
    mimeTypes: given.mimeTypes ?? ATTACHMENT_MIME_TYPES,
  };
  const issues: ValidationIssue[] = [];
  if (!Number.isSafeInteger(limits.maxPerItem) || limits.maxPerItem < 0) {
    issues.push({ path: 'maxPerItem', message: 'must be a non-negative integer' });
  }
  if (!Number.isFinite(limits.maxBytes) || limits.maxBytes <= 0) {
    issues.push({ path: 'maxBytes', message: 'must be a finite number greater than 0' });
  }
  if (!limits.mimeTypes.every((mime) => RECOGNIZED_IMAGE_TYPES.includes(mime))) {
    issues.push({ path: 'mimeTypes', message: `must be among ${RECOGNIZED_IMAGE_TYPES.join(', ')}` });
  }
  if (issues.length > 0) throw new ValidationError(issues);
  return Object.freeze(limits);
}

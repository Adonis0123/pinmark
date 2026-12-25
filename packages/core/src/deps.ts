import type { AttachmentLimits } from './attachment-limits.js';

/** Inject `now` and `idGen` in tests for stable output. */
export type SessionDeps = {
  now?: () => number;
  idGen?: () => string;
  /** Pass `host.attachmentLimits` when the host was created with its own. */
  attachmentLimits?: Partial<AttachmentLimits>;
};

/** `randomUUID` is missing on plain-http pages, `getRandomValues` is not. */
export function defaultIdGen(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

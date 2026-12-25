import type { CaptureOwnership } from './types.js';

function isComplete(o: CaptureOwnership): boolean {
  return (
    typeof o.captureId === 'string' &&
    o.captureId !== '' &&
    typeof o.documentId === 'string' &&
    o.documentId !== '' &&
    Number.isInteger(o.windowId) &&
    Number.isInteger(o.tabId) &&
    Number.isInteger(o.switchCount)
  );
}

/** Missing fields count as different, so two incomplete records never match each other. */
export function isSameCaptureOwnership(before: CaptureOwnership, after: CaptureOwnership): boolean {
  return (
    isComplete(before) &&
    isComplete(after) &&
    before.captureId === after.captureId &&
    before.windowId === after.windowId &&
    before.tabId === after.tabId &&
    before.documentId === after.documentId &&
    before.switchCount === after.switchCount
  );
}

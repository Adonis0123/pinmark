import type { AnnotationFrame } from '@ua/core';

/**
 * Query and hash are left out because they often carry tokens. Images without a stable address
 * (`data:`, `blob:`, canvas) fall back to the frame id, so their drafts are never restored onto
 * a different image.
 */
export function defaultScopeKey(frame: AnnotationFrame): string {
  const { surface } = frame;
  const address = surface.kind === 'viewport' ? surface.pageUrl : surface.srcUrl;
  try {
    const url = new URL(address ?? '');
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return `${surface.kind}:${url.origin}${url.pathname}`;
    }
  } catch {
    // Not an absolute URL.
  }
  return `frame:${frame.id}`;
}

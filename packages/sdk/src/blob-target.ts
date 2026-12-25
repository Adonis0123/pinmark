/** Same shape as `MediaTarget` of `@ua/plugins-builtin`, which keeps the bytes of `blob` as is. */
export type BlobTarget = { element: HTMLImageElement; blob: Blob };

/**
 * Capture plugins measure an element, so a bare image gets one. The copy has the same bytes and
 * type but not the name of the file, which must not travel with the session. Call `release` once
 * the capture has settled.
 */
export function blobTarget(blob: Blob): { target: BlobTarget; release: () => void } {
  const element = new Image();
  const url = URL.createObjectURL(blob);
  element.src = url;
  return {
    target: { element, blob: new Blob([blob], { type: blob.type }) },
    release: () => URL.revokeObjectURL(url),
  };
}

export class ClipboardUnavailableError extends Error {
  constructor() {
    super('The clipboard is not available on this page');
    this.name = 'ClipboardUnavailableError';
  }
}

export const CLIPBOARD_STALL_MS = 4000;

/**
 * Call it directly from a click handler, with the content still pending: the write has to start
 * before the first `await`, or the user activation expires. An expired activation shows up as a
 * permission prompt and a promise that never settles, not as an error, hence `onStalled`.
 */
export function writeClipboard(
  type: 'image/png' | 'text/plain',
  content: Promise<Blob>,
  onStalled: () => void,
  stallMs = CLIPBOARD_STALL_MS,
): Promise<void> {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let contentError: { error: unknown } | undefined;
  content.then(
    () => {
      if (!settled) timer = setTimeout(onStalled, stallMs);
    },
    (error: unknown) => {
      contentError = { error };
    },
  );

  let written: Promise<void>;
  const clipboard = navigator.clipboard as Clipboard | undefined;
  if (typeof clipboard?.write !== 'function' || typeof ClipboardItem === 'undefined') {
    written = Promise.reject(new ClipboardUnavailableError());
  } else {
    try {
      written = clipboard.write([new ClipboardItem({ [type]: content })]);
    } catch (error) {
      written = Promise.reject(error);
    }
  }
  return written
    .catch((error: unknown) => {
      // The browser may report its own error for a rejected item; the cause is more useful.
      throw contentError ? contentError.error : error;
    })
    .finally(() => {
      settled = true;
      clearTimeout(timer);
    });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  // The download reads the URL after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

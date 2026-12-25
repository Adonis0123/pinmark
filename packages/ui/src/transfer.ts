/** Files of a paste or drop. Some sources fill `items` only. */
export function filesOf(data: DataTransfer | null): File[] {
  if (!data) return [];
  if (data.files.length > 0) return [...data.files];
  return [...data.items].flatMap((item) => (item.kind === 'file' ? (item.getAsFile() ?? []) : []));
}

/** First image of a paste or drop, or null when it holds none. */
export function imageFromDataTransfer(data: DataTransfer | null): File | null {
  return filesOf(data).find((file) => file.type.startsWith('image/')) ?? null;
}

export function imageFromClipboardEvent(event: ClipboardEvent): File | null {
  return imageFromDataTransfer(event.clipboardData);
}

/**
 * Copying files in a file manager also puts their names or paths on the clipboard as text. Those
 * may hold private data and were never typed, so they must not end up in a comment.
 */
export function namesOnly(text: string, files: readonly File[]): boolean {
  const lines = text.split(/[\r\n]+/).filter((line) => line.trim() !== '');
  return lines.every((line) =>
    files.some(({ name }) => {
      const last = (line.trim().split(/[\\/]/).at(-1) ?? '').normalize();
      const own = name.normalize();
      return last === own || last === encodeURIComponent(own);
    }),
  );
}

export const hasFiles = (data: DataTransfer | null): boolean =>
  data !== null && [...data.types].includes('Files');

/** True where a paste belongs to a text field. */
export function isEditable(target: EventTarget | undefined): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.matches('input, textarea, select');
}

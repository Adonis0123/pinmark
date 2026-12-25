type Mark = readonly [offset: number, bytes: string];
const SIGNATURES: ReadonlyArray<readonly [mime: string, ...marks: Mark[]]> = [
  ['image/png', [0, '\x89PNG\r\n\x1a\n']],
  ['image/jpeg', [0, '\xff\xd8\xff']],
  ['image/gif', [0, 'GIF87a']],
  ['image/gif', [0, 'GIF89a']],
  ['image/webp', [0, 'RIFF'], [8, 'WEBP']],
  ['image/avif', [4, 'ftypavif']],
];

/** Every type that `readImageMime` can tell. */
export const RECOGNIZED_IMAGE_TYPES: readonly string[] = Object.freeze([
  ...new Set(SIGNATURES.map(([mime]) => mime)),
]);

/**
 * The type that the first bytes show, whatever the blob or its file name claims. Null when they
 * match none, also when the file is cut off within them. Says nothing about the bytes after them.
 */
export async function readImageMime(blob: Blob): Promise<string | null> {
  const head = String.fromCharCode(...new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
  const found = SIGNATURES.find(([, ...marks]) =>
    marks.every(([offset, bytes]) => head.startsWith(bytes, offset)),
  );
  return found?.[0] ?? null;
}

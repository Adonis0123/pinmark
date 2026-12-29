import type {
  AnnotationSession,
  ImageAsset,
  OutputAttachment,
  OutputPayload,
  OutputPlugin,
} from '@ua/core';
import { formatItemLine, listAttachments } from '@ua/core';
import type { Strings } from './strings.js';
import { stringsFor } from './strings.js';

/** The output only holds a link, so there are no pixels to copy or save. */
export class PixelsUnavailableError extends Error {
  constructor() {
    super('The image pixels are not readable');
    this.name = 'PixelsUnavailableError';
  }
}

type Unusable = 'noText' | 'noImage' | 'notPng' | 'noTextAnywhere';

export class UnusablePayloadError extends Error {
  constructor(readonly reason: Unusable) {
    super(stringsFor('en').errors[reason]);
    this.name = 'UnusablePayloadError';
  }
}

export function textOf(payload: OutputPayload): string {
  if (payload.kind === 'text' || payload.kind === 'bundle') return payload.text;
  if (payload.kind === 'json') return JSON.stringify(payload.data, null, 2);
  throw new UnusablePayloadError('noText');
}

/** Pretty-printed JSON text and filename from a `json` output payload. */
export function jsonOf(payload: OutputPayload): { text: string; filename: string } {
  if (payload.kind === 'json') {
    return { text: JSON.stringify(payload.data, null, 2), filename: payload.filename };
  }
  throw new UnusablePayloadError('noText');
}

/**
 * Outputs to ask for the text, best first. Copying it is the one export that always has to work, so
 * it does not depend on the chosen output: a screenshot holds no text, and an output that uses the
 * network must not run for a copy.
 */
export function textSources(
  outputs: ReadonlyArray<Pick<OutputPlugin, 'id' | 'capabilities'>>,
  roles: {
    text?: string | undefined;
    send?: string | undefined;
    screenshot?: string | undefined;
    json?: string | undefined;
  },
): string[] {
  const usable = outputs
    .filter(
      ({ id, capabilities }) =>
        id !== roles.screenshot &&
        (id !== roles.json || id === roles.text) &&
        !capabilities?.includes('network'),
    )
    .map(({ id }) => id);
  const wanted = [roles.text, roles.send, 'ai-clipboard-som', 'image-edit-prompt', ...usable];
  return [...new Set(wanted.filter((id) => id !== undefined))].filter((id) => usable.includes(id));
}

function blobOf(asset: ImageAsset): Blob {
  if (asset.kind === 'url') throw new PixelsUnavailableError();
  return asset.blob;
}

/** The numbered image of a bundle, or the single image of an image payload. */
export function imageOf(payload: OutputPayload): Blob {
  if (payload.kind === 'image') return blobOf(payload.image);
  if (payload.kind === 'bundle' && payload.annotatedPng) return payload.annotatedPng;
  throw new UnusablePayloadError('noImage');
}

/** Reference images that travel with the payload, whatever its form. */
export function attachmentsOf(
  payload: OutputPayload,
): Array<Pick<OutputAttachment, 'filename' | 'blob' | 'assetId'>> {
  if (payload.kind === 'bundle') return payload.attachments ?? [];
  if (payload.kind !== 'multipart') return [];
  return payload.files.flatMap(({ assetId, filename, blob }) =>
    assetId === undefined ? [] : [{ assetId, filename, blob }],
  );
}

export function hasImage(payload: OutputPayload): boolean {
  if (payload.kind === 'text' || payload.kind === 'json') return false;
  if (payload.kind === 'multipart') return payload.files.some((file) => file.assetId === undefined);
  return payload.kind === 'image' || Boolean(payload.annotatedPng ?? payload.cleanAsset);
}

export type Picture = { blob: Blob; mime: string; numbered: boolean };

/** The picture of `payload` that `outgoing` leaves out. Null when it goes along or has no pixels. */
export function pictureLeftBehind(payload: OutputPayload, outgoing: OutputPayload): Picture | null {
  if (payload.kind !== 'bundle' || hasImage(outgoing)) return null;
  const { annotatedPng, cleanAsset } = payload;
  if (annotatedPng) return { blob: annotatedPng, mime: 'image/png', numbered: true };
  if (cleanAsset?.kind !== 'blob') return null;
  return { blob: cleanAsset.blob, mime: cleanAsset.blob.type || cleanAsset.mime, numbered: false };
}

export type TextStep = { text: string; image: Blob; attachments: OutputAttachment[] };

/** The text that `outgoing` leaves out because the clipboard takes the numbered image alone. */
export function textLeftBehind(payload: OutputPayload, outgoing: OutputPayload): TextStep | null {
  if (payload.kind !== 'bundle' || payload.text === '') return null;
  if (outgoing.kind !== 'bundle' || outgoing.text !== '' || !outgoing.annotatedPng) return null;
  const { text, attachments = [] } = payload;
  return { text, image: outgoing.annotatedPng, attachments };
}

/**
 * What did not leave. `annotations`: none of them, as with a picture alone. `comments`: the
 * annotations `seqs`, which the text does not hold. `references`: images of the annotations `seqs`.
 * `image`: the picture itself, although it could be had. With `follows` a step of its own offers it
 * right after the text, otherwise only an export has it.
 */
export type Missing =
  | { what: 'annotations' }
  | { what: 'comments'; seqs: number[] }
  | { what: 'references'; count: number; total: number; seqs: number[] }
  | { what: 'image'; follows: boolean };

/** Whether `text` holds `block` from the start of a line to the end of one. */
function hasLines(text: string, block: string): boolean {
  for (let at = text.indexOf(block); at !== -1; at = text.indexOf(block, at + 1)) {
    const end = at + block.length;
    const starts = at === 0 || text[at - 1] === '\n';
    if (starts && (end === text.length || text[end] === '\n')) return true;
  }
  return false;
}

/** As deep as core lets output data be nested. */
const MAX_DEPTH = 32;

/** What an upload says in words: its texts, and the `comment` fields that stand beside a `seq`. */
type Said = { texts: string[]; comments: Array<{ seq: unknown; comment: string }> };

/** Reads every object once and no deeper than core allows, so data that holds itself ends. */
function saidIn(value: unknown, said: Said, seen: Set<object>, depth: number): Said {
  if (typeof value !== 'object' || value === null || seen.has(value) || depth > MAX_DEPTH) return said;
  seen.add(value);
  if ('seq' in value && 'comment' in value && typeof value.comment === 'string') {
    said.comments.push({ seq: value.seq, comment: value.comment });
  }
  for (const [key, part] of Object.entries(value)) {
    // A comment is not text of the output: it may read like the line of another annotation.
    if (typeof part === 'string' && key !== 'comment') said.texts.push(part);
    else saidIn(part, said, seen, depth + 1);
  }
  return said;
}

/**
 * What the user added that `outgoing` does not contain. Numbers drawn on a picture are not the
 * comments, and a file name in the text is not the file: only the ids of the images count. Such a
 * session is not done, whatever output was used.
 *
 * A comment has left when the text holds the line that `formatItemLine` makes of its annotation,
 * with or without its reference images, or when the data of an upload or JSON export holds it as a
 * `comment` field beside the `seq` of its annotation. Core lets exactly these two forms pass
 * unchanged, and anything less would be met by a number, a word of the output itself or a
 * `REDACTED` just as well.
 */
export function missingFrom(outgoing: OutputPayload, session: AnnotationSession): Missing | null {
  if (session.items.length === 0) return null;
  if (outgoing.kind === 'image') return { what: 'annotations' };
  if ((outgoing.kind === 'text' || outgoing.kind === 'bundle') && outgoing.text === '') {
    return { what: 'annotations' };
  }
  const { texts, comments }: Said =
    outgoing.kind === 'multipart'
      ? saidIn(outgoing.metadata, { texts: [], comments: [] }, new Set(), 0)
      : outgoing.kind === 'json'
        ? saidIn(outgoing.data, { texts: [], comments: [] }, new Set(), 0)
        : { texts: [outgoing.text], comments: [] };
  const files = listAttachments(session, session.items);
  const dropped = session.items.filter((item) => {
    if (comments.some(({ seq, comment }) => seq === item.seq && comment === item.comment)) return false;
    const names = files.filter(({ seq }) => seq === item.seq).map(({ filename }) => filename);
    const lines = [formatItemLine(item), formatItemLine(item, names)];
    return !texts.some((text) => lines.some((line) => hasLines(text, line)));
  });
  if (dropped.length > 0) return { what: 'comments', seqs: dropped.map(({ seq }) => seq) };
  const carried = new Set(attachmentsOf(outgoing).map(({ assetId }) => assetId));
  const wanted = session.items.flatMap(({ seq, attachmentIds = [] }) =>
    attachmentIds.map((id) => ({ seq, id })),
  );
  const left = wanted.filter(({ id }) => !carried.has(id));
  if (left.length === 0) return null;
  const seqs = [...new Set(left.map(({ seq }) => seq))];
  return { what: 'references', count: left.length, total: wanted.length, seqs };
}

/** For a sentence that says what stayed. The picture has sentences of its own. */
export function nameOf(
  missing: Exclude<Missing, { what: 'image' }>,
  { missing: words }: Strings,
): string {
  if (missing.what === 'annotations') return words.annotations;
  if (missing.what === 'comments') return words.someAnnotations(missing.seqs);
  const { count, total, seqs } = missing;
  return count === total ? words.references : words.someReferences(count, total, seqs);
}

/** The clipboard accepts PNG only. */
export function pngOf(payload: OutputPayload): Blob {
  const blob = imageOf(payload);
  if (blob.type !== 'image/png') throw new UnusablePayloadError('notPng');
  return blob;
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'application/json': 'json',
};

export function exportFilename(
  kind: 'annotated' | 'screenshot' | 'json',
  mime: string,
  now = new Date(),
) {
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-` +
    `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  return `pinmark-${kind}-${stamp}.${EXTENSIONS[mime] ?? 'png'}`;
}

/** Names the file only: a web page never learns the folder the browser saved it to. */
export function withFileReference(markdown: string, filename: string): string {
  return `![${filename}](${filename})\n\nImage file name: ${filename}\n\n${markdown}`;
}

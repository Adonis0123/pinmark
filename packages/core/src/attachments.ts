import type { SessionDeps } from './deps.js';
import { defaultIdGen } from './deps.js';
import { assertNever, HiddenPictureError, ValidationError } from './errors.js';
import { readImageMime } from './image-header.js';
import type {
  AnnotationItem,
  AnnotationSession,
  ImageAsset,
  OutputAttachment,
  SessionAsset,
} from './types.js';
import { assertAttachments, isBlob } from './validate.js';

export type AttachmentInput = { blob: Blob; w?: number; h?: number };

async function assertContent({ blob, mime }: SessionAsset, path: string): Promise<void> {
  if ((await readImageMime(blob)) === mime) return;
  throw new ValidationError([{ path, message: `must have the content of ${mime}` }]);
}

/**
 * An asset that no session holds yet; `addItem`, `updateItem` or `addAttachment` registers it. The
 * bytes stay as they are, the name of a `File` is dropped here and never enters the session.
 * Rejects a blob whose first bytes do not fit its type.
 */
export async function createAttachment(
  input: AttachmentInput,
  deps: SessionDeps = {},
): Promise<SessionAsset> {
  const { blob: given, w, h } = input;
  if (!isBlob(given)) throw new ValidationError([{ path: 'blob', message: 'must be a Blob' }]);
  const mime = given.type.replace(/;.*$/s, '').trim().toLowerCase();
  const isPlainBlob = given.type === mime && !('name' in given);
  const asset: SessionAsset = {
    id: (deps.idGen ?? defaultIdGen)(),
    blob: isPlainBlob ? given : new Blob([given], { type: mime }),
    mime,
    origin: 'user-attachment',
    ...(w !== undefined && { w }),
    ...(h !== undefined && { h }),
    byteLength: given.size,
  };
  assertAttachments([asset], deps.attachmentLimits);
  await assertContent(asset, 'blob');
  return asset;
}

/** Reference images of one item, in order. */
export function attachmentsOf(
  session: Pick<AnnotationSession, 'assets'>,
  item: Pick<AnnotationItem, 'attachmentIds'>,
): SessionAsset[] {
  return (item.attachmentIds ?? []).map((id) => {
    const asset = Object.hasOwn(session.assets, id) ? session.assets[id] : undefined;
    if (asset) return asset;
    throw new ValidationError([{ path: 'attachmentIds', message: 'must reference an asset' }]);
  });
}

const EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg' };

function extensionOf(mime: string): string {
  return EXTENSIONS[mime] ?? mime.replace(/^image\//, '').replace(/[^a-z0-9].*$/, '');
}

/** Everything attached to `items`, named for output. To send it, use `verifyAttachments`. */
export function listAttachments(
  session: Readonly<AnnotationSession>,
  items: readonly AnnotationItem[],
): OutputAttachment[] {
  return items.flatMap((item) =>
    attachmentsOf(session, item).map(({ id, blob, mime, origin }, i) => {
      // Other origins may be pictures of the page, which have to be redrawn with their masks.
      if (origin !== 'user-attachment') {
        throw new ValidationError([{ path: 'assets', message: 'must be a user attachment' }]);
      }
      return {
        assetId: id,
        seq: item.seq,
        index: i + 1,
        blob,
        filename: `ref-${item.seq}-${i + 1}.${extensionOf(mime)}`,
      };
    }),
  );
}

const COMPARE_CHUNK = 256 * 1024;

/**
 * Compares all bytes, not digests: `crypto.subtle` is missing on plain-http pages, and a digest has
 * to read everything as well. Images of another size are settled at once, others mostly within the
 * first chunk.
 */
async function isSameContent(a: Blob, b: Blob): Promise<boolean> {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (let at = 0; at < a.size; at += COMPARE_CHUNK) {
    const [left, right] = await Promise.all(
      [a, b].map(async (blob) => new Uint8Array(await blob.slice(at, at + COMPARE_CHUNK).arrayBuffer())),
    );
    if (!left!.every((byte, i) => byte === right![i])) return false;
  }
  return true;
}

function frameBlobs(asset: ImageAsset): Blob[] {
  switch (asset.kind) {
    case 'blob':
      return [asset.blob];
    case 'url':
      return [];
    default:
      return assertNever(asset);
  }
}

/**
 * `origin` says where an asset came from, but a session read from storage can claim anything. So
 * the assets are compared with every picture of the page in the session: frames and crops. A match
 * is fine as long as nothing is hidden: people do attach the picture itself.
 */
export async function assertNoHiddenPicture(
  session: Readonly<AnnotationSession>,
  assets: readonly SessionAsset[] = Object.values(session.assets),
): Promise<void> {
  if (session.frames.every(({ redactionMasks }) => redactionMasks.length === 0)) return;
  const pictures = [
    ...session.frames.flatMap(({ asset }) => frameBlobs(asset)),
    ...session.items.flatMap(({ enrichment }) => enrichment.cropAsset?.blob ?? []),
  ];
  for (const { id, blob } of assets) {
    for (const picture of pictures) {
      if (!(await isSameContent(blob, picture))) continue;
      const owner = session.items.find(({ attachmentIds }) => attachmentIds?.includes(id));
      throw new HiddenPictureError(owner?.seq ?? null);
    }
  }
}

/** What a stored session claims about its images, checked against their content. */
export async function assertStoredAssets(session: Readonly<AnnotationSession>): Promise<void> {
  for (const asset of Object.values(session.assets)) {
    await assertContent(asset, `assets.${asset.id}.blob`);
  }
  await assertNoHiddenPicture(session);
}

const verified = new WeakSet<readonly OutputAttachment[]>();

/** True for the very list that `verifyAttachments` returned. */
export const isVerified = (list: readonly OutputAttachment[]): boolean => verified.has(list);

/**
 * The attachments of `items` that may leave. The exit takes no other list, see
 * `RedactionPolicy.attachments`. Images that no item references are not in it.
 */
export async function verifyAttachments(
  session: Readonly<AnnotationSession>,
  items: readonly AnnotationItem[],
): Promise<readonly OutputAttachment[]> {
  const assets = items.flatMap((item) => attachmentsOf(session, item));
  for (const asset of assets) await assertContent(asset, 'attachments');
  await assertNoHiddenPicture(session, assets);
  const list = Object.freeze(listAttachments(session, items).map((entry) => Object.freeze(entry)));
  verified.add(list);
  return list;
}

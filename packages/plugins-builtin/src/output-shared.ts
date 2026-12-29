import { isImageUnreadableError } from '@ua/browser';
import type {
  AnnotationSession,
  BBoxPct,
  ImageAsset,
  OutputAttachment,
  OutputHelpers,
  Wordings,
} from '@ua/core';
import { isPinmarkError, OutputError } from '@ua/core';
import { isBitmapMime } from './pixels.js';
import type { PixelResolver, SaveFile } from './ports.js';
import { ImageRequestError } from './ports.js';

const UNDRAWN: Wordings = { en: 'The image could not be drawn', zh: '图片生成失败' };
const NEEDS_IMAGE: Wordings = {
  en: 'This output needs the numbered image',
  zh: '这种输出方式需要标号图',
};
export const TEXT_NOT_COPIED: Wordings = { en: 'The text could not be copied', zh: '文字没有写进剪贴板' };
export const IMAGE_NOT_COPIED: Wordings = {
  en: 'The image could not be copied',
  zh: '图片没有写进剪贴板',
};

/** A plain string is for mistakes in code, which nobody has to translate. */
export function failure(
  reason: string | Wordings,
  pluginId: string,
  phase: 'format' | 'deliver',
  cause?: unknown,
): OutputError {
  if (typeof reason === 'string') return new OutputError(reason, pluginId, phase, { cause });
  const error = new OutputError(reason.en, pluginId, phase, { cause });
  return Object.assign(error, { wordings: reason });
}

export const WHOLE_IMAGE: BBoxPct = { x: 0, y: 0, w: 100, h: 100 };

/** Core judges a blob by its own type first; the declared one counts only when that is empty. */
export const effectiveMime = (asset: Extract<ImageAsset, { kind: 'blob' }>): string =>
  asset.blob.type || asset.mime;

/** Runs image work that must not take the text output down with it. Aborts still go through. */
export async function optionalImage<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
): Promise<{ value: T } | { error: unknown }> {
  try {
    return { value: await work() };
  } catch (error) {
    signal.throwIfAborted();
    return { error };
  }
}

/**
 * The original bytes, or the redrawn image when there are masks. Undefined when nothing may be
 * sent: core rejects the whole payload for a masked link and for formats it cannot check.
 */
export async function cleanAsset(
  session: Readonly<AnnotationSession>,
  { images }: OutputHelpers,
  resolver: PixelResolver,
  signal: AbortSignal,
): Promise<ImageAsset | undefined> {
  const frame = session.frames[0];
  if (!frame) return undefined;
  let asset = await images.outputAsset();
  if (asset.kind === 'url') asset = await resolver.resolve(asset, signal);
  return asset.kind === 'url' || isBitmapMime(effectiveMime(asset)) ? asset : undefined;
}

/**
 * The picture cannot be had, whether the site refuses the pixels or no longer has the file. As
 * opposed to a request or a drawing that may work the next time.
 */
export function isOutOfReach(error: unknown): boolean {
  if (error instanceof ImageRequestError) return !error.canRetry;
  return isImageUnreadableError(error) && error.reason !== 'decode';
}

/**
 * Stops a preview from passing off a failed drawing as a picture that cannot be had. Trying again
 * helps neither when it is out of reach nor in a host without a compositor: there the text goes alone.
 */
export function assertDrawn(pluginId: string, error: unknown): void {
  if (error === undefined || isOutOfReach(error) || isPinmarkError(error, 'PLUGIN')) return;
  throw failure(UNDRAWN, pluginId, 'format', error);
}

/** For an output that is nothing without its picture. */
export const noPicture = (pluginId: string, cause: unknown): OutputError =>
  failure(NEEDS_IMAGE, pluginId, 'format', cause);

export const outputFailure = (
  pluginId: string,
  reason: string | Wordings,
  cause?: unknown,
): OutputError => failure(reason, pluginId, 'deliver', cause);

/** Rethrows as the error type the UI shows, so that the session is kept and can be retried. */
export async function delivering<T>(
  pluginId: string,
  reason: Wordings,
  work: Promise<T>,
): Promise<T> {
  try {
    return await work;
  } catch (cause) {
    throw cause instanceof OutputError ? cause : outputFailure(pluginId, reason, cause);
  }
}

/** Starts the download before returning. */
export function saving(
  pluginId: string,
  save: () => void,
  reason: Wordings = { en: 'The image could not be saved', zh: '图片无法保存' },
): Promise<void> {
  return delivering(pluginId, reason, (async () => save())());
}

/** One field to spread, so that a payload without reference images looks as it always did. */
export const carrying = (
  attachments: readonly OutputAttachment[] | undefined,
): { attachments?: OutputAttachment[] } =>
  attachments && attachments.length > 0 ? { attachments: [...attachments] } : {};

/**
 * Reference images go to the download folder, because one clipboard entry cannot hold several
 * pictures. The text names them by the same file names.
 */
export const savingAttachments = (
  pluginId: string,
  saveFile: SaveFile,
  attachments: readonly OutputAttachment[] = [],
): Promise<void> =>
  saving(pluginId, () => attachments.forEach(({ blob, filename }) => saveFile(blob, filename)));

function formatStamp(at: number, sep: string): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  const date = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}`;
  return `${date}${sep}${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

/** Local time, no page data: file names end up in shared folders and tickets. */
export function pngFilename(at: number): string {
  return `pinmark-${formatStamp(at, '-')}.png`;
}

/** Local time in compact ISO stamp (`YYYYMMDDTHHMMSS`), safe from digit-sequence redaction. */
export function jsonFilename(at: number): string {
  return `pinmark-annotations-${formatStamp(at, 'T')}.json`;
}

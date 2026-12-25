import type { AnnotationFrame } from '@ua/core';
import { defaultScopeKey } from '@ua/ui';

export type DraftScope = {
  key: string;
  /** Opening the same picture later leads to this key again. */
  restorable: boolean;
  /** The address as it may be stored. Missing when the picture cannot be told from others by it. */
  picture?: string;
};

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * Where drafts of this picture are kept. Query and fragment can select a different image, but they
 * can hold tokens too, so only a digest of them is stored.
 */
export async function draftScopeOf(
  frame: AnnotationFrame,
  given: string | undefined,
): Promise<DraftScope> {
  const { surface } = frame;
  // Drafts are put onto a fresh frame for images only, and a video rarely stops at the same moment.
  const restorable = surface.kind === 'media' && surface.mediaType !== 'video';
  const ends = await storableEnds(frame);
  const own = `frame:${frame.id}`;
  const base = defaultScopeKey(frame);
  const isKnown = base !== own && ends !== null;
  return {
    key: given ?? (isKnown ? base + ends : own),
    restorable: restorable && (given !== undefined || isKnown),
    ...(isKnown && { picture: base.slice(`${surface.kind}:`.length) + ends }),
  };
}

/** Query and fragment of the address as a digest, or null when there is no way to hide them. */
async function storableEnds({ surface }: AnnotationFrame): Promise<string | null> {
  const address = surface.kind === 'media' ? surface.srcUrl : surface.pageUrl;
  if (address === undefined || !URL.canParse(address)) return null;
  const { search, hash } = new URL(address);
  if (search === '' && hash === '') return '';
  // Missing on plain http pages.
  const subtle = globalThis.crypto?.subtle as SubtleCrypto | undefined;
  if (!subtle) return null;
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(search + hash));
  return `?sha256=${hex(digest)}`;
}

import { attachmentsOf } from './attachments.js';
import type { SessionDeps } from './deps.js';
import { defaultIdGen } from './deps.js';
import type { ValidationIssue } from './errors.js';
import { ValidationError } from './errors.js';
import type {
  AnnotationFrame,
  AnnotationItem,
  AnnotationSession,
  AnnotationShape,
  EnvContext,
  RedactionMaskRect,
  SessionAsset,
} from './types.js';
import {
  assertAttachments,
  assertBBoxPct,
  assertEnrichment,
  assertFrame,
  assertShape,
  parseEnvContext,
  PLUGIN_ID_PATTERN,
} from './validate.js';

export { defaultIdGen } from './deps.js';
export type { SessionDeps } from './deps.js';

const clock = (deps: SessionDeps) => (deps.now ?? Date.now)();
const newId = (deps: SessionDeps) => (deps.idGen ?? defaultIdGen)();

function invalid(path: string, message: string): ValidationError {
  const issue: ValidationIssue = { path, message };
  return new ValidationError([issue]);
}

function touch(
  session: AnnotationSession,
  change: Partial<AnnotationSession>,
  deps: SessionDeps,
): AnnotationSession {
  return { ...session, ...change, revision: session.revision + 1, updatedAt: clock(deps) };
}

function requireItem(session: AnnotationSession, itemId: string): AnnotationItem {
  const item = session.items.find((i) => i.id === itemId);
  if (!item) throw invalid('itemId', 'does not exist in this session');
  return item;
}

function requireFrame(session: AnnotationSession, frameId: string): AnnotationFrame {
  const frame = session.frames.find((f) => f.id === frameId);
  if (!frame) throw invalid('frameId', 'does not exist in this session');
  return frame;
}

export function createSession(
  input: { scopeKey: string; frame: AnnotationFrame; id?: string; expiresAt?: number },
  deps: SessionDeps = {},
): AnnotationSession {
  if (input.scopeKey === '') throw invalid('scopeKey', 'must not be empty');
  assertFrame(input.frame);
  const now = clock(deps);
  return {
    id: input.id ?? newId(deps),
    scopeKey: input.scopeKey,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    ...(input.expiresAt !== undefined && { expiresAt: input.expiresAt }),
    frames: [input.frame],
    items: [],
    assets: {},
  };
}

/**
 * Registers assets and references them in one step, so that no session ever holds an image that
 * belongs to nothing, or points to one it does not hold. Assets the item no longer uses go.
 */
function withAttachments(
  session: AnnotationSession,
  item: AnnotationItem,
  attachments: readonly SessionAsset[],
  deps: SessionDeps,
): { item: AnnotationItem; assets: AnnotationSession['assets'] } {
  assertAttachments(attachments, deps.attachmentLimits);
  const { attachmentIds: previous = [], ...rest } = item;
  const assets = { ...session.assets };
  for (const id of previous) delete assets[id];
  for (const asset of attachments) {
    if (Object.hasOwn(assets, asset.id)) {
      throw invalid('attachments', 'must not belong to another annotation');
    }
    assets[asset.id] = asset;
  }
  const attachmentIds = attachments.map(({ id }) => id);
  return { item: { ...rest, ...(attachmentIds.length > 0 && { attachmentIds }) }, assets };
}

/** The new item is the last element of `items`. `frameId` defaults to the only frame. */
export function addItem(
  session: AnnotationSession,
  input: {
    shape: AnnotationShape;
    comment: string;
    frameId?: string;
    attachments?: readonly SessionAsset[];
  },
  deps: SessionDeps = {},
): AnnotationSession {
  assertShape(input.shape);
  const frameId = input.frameId ?? session.frames[0]?.id ?? '';
  requireFrame(session, frameId);
  const id = newId(deps);
  if (session.items.some((item) => item.id === id)) throw invalid('id', 'must be unique');
  const item: AnnotationItem = {
    id,
    frameId,
    seq: (session.items.at(-1)?.seq ?? 0) + 1,
    shape: input.shape,
    comment: input.comment,
    createdAt: clock(deps),
    revision: 0,
    enrichment: {},
  };
  const added = withAttachments(session, item, input.attachments ?? [], deps);
  return touch(session, { items: [...session.items, added.item], assets: added.assets }, deps);
}

/**
 * Bumps the item `revision`, so enrichment still running for the old revision is dropped: enrich
 * again afterwards. A new shape also clears the enrichment, which described another place.
 * `attachments` replaces the whole list.
 */
export function updateItem(
  session: AnnotationSession,
  itemId: string,
  change: { comment?: string; shape?: AnnotationShape; attachments?: readonly SessionAsset[] },
  deps: SessionDeps = {},
): AnnotationSession {
  const before = requireItem(session, itemId);
  const { comment, shape, attachments } = change;
  if (shape !== undefined) assertShape(shape);
  const { item, assets } = attachments
    ? withAttachments(session, before, attachments, deps)
    : { item: before, assets: session.assets };
  const next: AnnotationItem = {
    ...item,
    ...(comment !== undefined && { comment }),
    ...(shape !== undefined && { shape, enrichment: {} }),
    revision: before.revision + 1,
  };
  const items = session.items.map((other) => (other.id === itemId ? next : other));
  return touch(session, { items, assets }, deps);
}

/** Appends one image. Safe for images that finish decoding late: pass the latest session. */
export function addAttachment(
  session: AnnotationSession,
  itemId: string,
  asset: SessionAsset,
  deps: SessionDeps = {},
): AnnotationSession {
  const current = attachmentsOf(session, requireItem(session, itemId));
  return updateItem(session, itemId, { attachments: [...current, asset] }, deps);
}

export function removeAttachment(
  session: AnnotationSession,
  itemId: string,
  assetId: string,
  deps: SessionDeps = {},
): AnnotationSession {
  const current = attachmentsOf(session, requireItem(session, itemId));
  const attachments = current.filter(({ id }) => id !== assetId);
  if (attachments.length === current.length) throw invalid('assetId', 'is not attached');
  return updateItem(session, itemId, { attachments }, deps);
}

/** Renumbers the remaining items from 1 and drops the images of the removed one. */
export function removeItem(
  session: AnnotationSession,
  itemId: string,
  deps: SessionDeps = {},
): AnnotationSession {
  const { attachmentIds = [] } = requireItem(session, itemId);
  const assets = { ...session.assets };
  for (const id of attachmentIds) delete assets[id];
  const items = session.items
    .filter((item) => item.id !== itemId)
    .map((item, index) => (item.seq === index + 1 ? item : { ...item, seq: index + 1 }));
  return touch(session, { items, assets }, deps);
}

function withMasks(
  session: AnnotationSession,
  frameId: string,
  redactionMasks: RedactionMaskRect[],
): AnnotationFrame[] {
  return session.frames.map((f) => (f.id === frameId ? { ...f, redactionMasks } : f));
}

/** Also drops cached crops of that frame, which were cut before the new mask existed. */
export function addRedactionMask(
  session: AnnotationSession,
  frameId: string,
  mask: RedactionMaskRect,
  deps: SessionDeps = {},
): AnnotationSession {
  assertBBoxPct(mask);
  const frame = requireFrame(session, frameId);
  const items = session.items.map((item) => {
    if (item.frameId !== frameId || !item.enrichment.cropAsset) return item;
    return withoutCrop(item);
  });
  const frames = withMasks(session, frameId, [...frame.redactionMasks, mask]);
  return touch(session, { frames, items }, deps);
}

export function removeRedactionMask(
  session: AnnotationSession,
  frameId: string,
  index: number,
  deps: SessionDeps = {},
): AnnotationSession {
  const { redactionMasks } = requireFrame(session, frameId);
  if (redactionMasks[index] === undefined) throw invalid('index', 'no such redaction mask');
  const frames = withMasks(
    session,
    frameId,
    redactionMasks.filter((_, i) => i !== index),
  );
  return touch(session, { frames }, deps);
}

function withoutCrop(item: AnnotationItem): AnnotationItem {
  const { cropAsset: _dropped, ...enrichment } = item.enrichment;
  return { ...item, enrichment };
}

const sameIds = (a: readonly string[] = [], b: readonly string[] = []) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Undo and redo: brings back annotations, images and masks of an earlier state of the same
 * session. Counts on instead of going back to old revisions, otherwise a draft would look saved
 * and a late enrichment could land on other content. Enrichment that arrived since then is kept.
 */
export function restoreSession(
  current: AnnotationSession,
  earlier: AnnotationSession,
  deps: SessionDeps = {},
): AnnotationSession {
  if (earlier.id !== current.id) throw invalid('session', 'must be the same session');
  const frames = current.frames.map((frame) => {
    const { redactionMasks } = requireFrame(earlier, frame.id);
    return { ...frame, redactionMasks };
  });
  const remasked = new Set(
    current.frames
      .filter((frame, i) => frame.redactionMasks !== frames[i]?.redactionMasks)
      .map(({ id }) => id),
  );
  const items = earlier.items.map((item) => {
    const live = current.items.find(({ id }) => id === item.id);
    let next = item;
    if (live) {
      const isSame =
        live.comment === item.comment &&
        live.shape === item.shape &&
        sameIds(live.attachmentIds, item.attachmentIds);
      next = isSame
        ? { ...live, seq: item.seq }
        : {
            ...item,
            enrichment: live.shape === item.shape ? live.enrichment : item.enrichment,
            revision: Math.max(live.revision, item.revision) + 1,
          };
    }
    // Cut from the picture before the masks changed.
    return !live || remasked.has(item.frameId) ? withoutCrop(next) : next;
  });
  return touch(current, { frames, items, assets: earlier.assets }, deps);
}

/** Pass `undefined` to remove it. */
export function setEnvironment(
  session: AnnotationSession,
  environment: EnvContext | undefined,
  deps: SessionDeps = {},
): AnnotationSession {
  const { environment: _previous, ...rest } = session;
  const next = environment === undefined ? {} : { environment: parseEnvContext(environment) };
  return touch(rest, next, deps);
}

export type EnrichmentPatch = {
  itemId: string;
  /** `item.revision` at the time the enricher started. */
  baseRevision: number;
  pluginId: string;
  patch: Partial<AnnotationItem['enrichment']>;
};

export type ApplyEnrichmentResult =
  | { applied: true; session: AnnotationSession }
  | { applied: false; reason: 'stale' | 'item-missing'; session: AnnotationSession };

/**
 * Merges one enricher result. Extras always land in the bucket of `pluginId`: the plugin's own
 * bucket is used as is, any other key it returned is nested inside its bucket, so plugins cannot
 * overwrite each other. Returns the same session when the result is out of date.
 */
export function applyEnrichment(
  session: AnnotationSession,
  { itemId, baseRevision, pluginId, patch }: EnrichmentPatch,
  deps: SessionDeps = {},
): ApplyEnrichmentResult {
  if (!PLUGIN_ID_PATTERN.test(pluginId)) throw invalid('pluginId', 'is not a valid plugin id');
  const item = session.items.find((i) => i.id === itemId);
  if (!item) return { applied: false, reason: 'item-missing', session };
  if (item.revision !== baseRevision) return { applied: false, reason: 'stale', session };
  assertEnrichment(patch);

  const enrichment = { ...item.enrichment };
  if (patch.dom) enrichment.dom = patch.dom;
  if (patch.toDom) enrichment.toDom = patch.toDom;
  if (patch.cropAsset) enrichment.cropAsset = patch.cropAsset;
  if (patch.extras) {
    const { [pluginId]: own, ...foreign } = patch.extras;
    enrichment.extras = { ...enrichment.extras, [pluginId]: { ...foreign, ...own } };
  }
  const items = session.items.map((i) => (i.id === itemId ? { ...i, enrichment } : i));
  return { applied: true, session: touch(session, { items }, deps) };
}

import type {
  AnnotationFrame,
  AnnotationItem,
  AnnotationSession,
  DomEnrichment,
  EnricherPlugin,
  StoragePlugin,
} from '@ua/core';

/**
 * The storage as given, for this annotator alone. Core has cleaned every address by now; here a media
 * frame gets the name of its picture back that `rebase` compares, with the query as a digest. `track`
 * hears of every write.
 */
export function forAnnotator(
  plugin: StoragePlugin,
  pictureOf: (frameId: string) => string | undefined,
  track: <T>(scopeKey: string, work: Promise<T>) => Promise<T>,
): StoragePlugin {
  const named = (session: AnnotationSession): AnnotationSession => ({
    ...session,
    frames: session.frames.map((frame) => {
      if (frame.surface.kind !== 'media') return frame;
      const { srcUrl: _bare, ...surface } = frame.surface;
      const picture = pictureOf(frame.id);
      return { ...frame, surface: { ...surface, ...(picture !== undefined && { srcUrl: picture }) } };
    }),
  });
  // Written out, because a spread would lose the methods of a class.
  return {
    id: plugin.id,
    kind: plugin.kind,
    supports: plugin.supports,
    ...(plugin.capabilities && { capabilities: plugin.capabilities }),
    ...(plugin.configSchema && { configSchema: plugin.configSchema }),
    setup: (ctx) => plugin.setup?.(ctx),
    dispose: () => plugin.dispose?.(),
    saveDraft: (session, signal) =>
      track(session.scopeKey, plugin.saveDraft(named(session), signal)),
    loadDraft: (scopeKey, signal) => plugin.loadDraft(scopeKey, signal),
    clearDraft: (scopeKey) => track(scopeKey, plugin.clearDraft(scopeKey)),
    pushHistory: (session, signal) =>
      track(session.scopeKey, plugin.pushHistory(named(session), signal)),
    listHistory: (scopeKey, limit) => plugin.listHistory(scopeKey, limit),
    purgeExpired: (now) => plugin.purgeExpired(now),
  };
}

export type RestoreRules = {
  /** Address the draft must belong to, or `any` when the host named the picture itself. */
  picture: string | undefined | { any: true };
  /** Those that run now. */
  enrichers: ReadonlyArray<Pick<EnricherPlugin, 'id' | 'capabilities'>>;
  /** Whether component and source file may be collected now. */
  sourceLocation: boolean;
};

function filterDom(dom: DomEnrichment, sourceLocation: boolean): DomEnrichment {
  return dom.status !== 'matched' || sourceLocation
    ? dom
    : { ...dom, matches: dom.matches.map(({ source: _source, ...match }) => match) };
}

/** What the plugins of now could have collected. The rest came from plugins switched off since. */
function allowed(
  { dom, toDom, extras }: AnnotationItem['enrichment'],
  { enrichers, sourceLocation }: RestoreRules,
): AnnotationItem['enrichment'] {
  const mine = Object.entries(extras ?? {}).filter(([id]) => enrichers.some((one) => one.id === id));
  const next: AnnotationItem['enrichment'] = {};
  if (mine.length > 0) next.extras = Object.fromEntries(mine);
  const readsDom = enrichers.some(({ capabilities }) => capabilities?.includes('read:dom'));
  if (!readsDom) return next;
  if (dom) next.dom = filterDom(dom, sourceLocation);
  if (toDom) next.toDom = filterDom(toDom, sourceLocation);
  return next;
}

/** Puts stored annotations on the fresh frame, or null when that shows a different picture. */
export function rebase(
  draft: AnnotationSession,
  frame: AnnotationFrame,
  rules: RestoreRules,
): AnnotationSession | null {
  const old = draft.frames[0]?.surface;
  const { surface } = frame;
  if (old?.kind !== 'media' || surface.kind !== 'media') return null;
  const { picture } = rules;
  // Sizes repeat, and older versions kept all images of one path under the same key.
  const isNamed = typeof picture === 'object';
  if (!isNamed && (picture === undefined || old.srcUrl !== picture)) return null;
  const isSameShape = (['naturalW', 'naturalH', 'mediaTimeSec'] as const).every(
    (key) => old[key] === surface[key],
  );
  if (!isSameShape) return null;
  const { environment: _old, ...rest } = draft;
  return {
    ...rest,
    frames: [{ ...frame, redactionMasks: draft.frames[0]?.redactionMasks ?? [] }],
    items: draft.items.map((item) => ({
      ...item,
      frameId: frame.id,
      enrichment: allowed(item.enrichment, rules),
    })),
  };
}

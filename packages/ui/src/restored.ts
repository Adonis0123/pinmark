import type { AnnotationItem, AnnotationSession, EnricherPlugin, EnvContext } from '@ua/core';
import { setEnvironment } from '@ua/core';

/**
 * A stored session may come from a time with other settings. Drops what this host would not collect
 * now, so that switching a plugin off also covers older drafts. Returns the same session when there
 * is nothing to drop.
 */
export function withoutUncollected(
  session: AnnotationSession,
  now: {
    enrichers: ReadonlyArray<Pick<EnricherPlugin, 'id' | 'capabilities'>>;
    environment: EnvContext | undefined;
  },
): AnnotationSession {
  const ids = new Set(now.enrichers.map(({ id }) => id));
  // Items do not record which plugin looked at the page, only that one did.
  const readsDom = now.enrichers.some(({ capabilities }) => capabilities?.includes('read:dom'));
  let isChanged = false;
  const items = session.items.map((item): AnnotationItem => {
    const { dom, toDom, extras, ...rest } = item.enrichment;
    const stored = Object.entries(extras ?? {});
    const kept = stored.filter(([id]) => ids.has(id));
    const keepsDom = dom !== undefined && readsDom;
    const keepsToDom = toDom !== undefined && readsDom;
    if (
      kept.length === stored.length &&
      keepsDom === (dom !== undefined) &&
      keepsToDom === (toDom !== undefined)
    ) {
      return item;
    }
    isChanged = true;
    return {
      ...item,
      enrichment: {
        ...rest,
        ...(keepsDom && { dom }),
        ...(keepsToDom && { toDom }),
        ...(kept.length > 0 && { extras: Object.fromEntries(kept) }),
      },
    };
  });
  const next = isChanged ? { ...session, items } : session;
  const isStale = now.environment === undefined && session.environment !== undefined;
  return isStale ? setEnvironment(next, undefined) : next;
}

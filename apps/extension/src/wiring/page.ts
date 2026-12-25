import type { DomSnapshot } from '@ua/browser';
import { prepareDomSnapshot, recheckSnapshot, resolveDomAt } from '@ua/browser';
import type { PageDomPort } from '../ports.js';

const scanned = (snapshot: DomSnapshot) => {
  const { sensitiveRects, uninspectableRects } = snapshot;
  return { snapshot, sensitiveRects, uninspectableRects };
};

export const pageDom: PageDomPort<DomSnapshot> = {
  prepare: () => scanned(prepareDomSnapshot(document)),
  recheck: (snapshot) => scanned(recheckSnapshot(snapshot)),
  resolveAt: (shape, { snapshot, ...options }) => resolveDomAt(shape, snapshot, options),
};

import { assertShape } from '@ua/core';
import type { AnnotationShape, ArrowShape, DomEnrichment, Point, Rect } from '@ua/core';
import { sanitizeElementSource } from '../source/sanitize.js';
import { describeLive, describeRecorded, recordedSelector } from './describe.js';
import { chooseTarget, layersAt, mayCover, withAllHittable } from './layers.js';
import { ElementReader } from './reader.js';
import { frameHost, isCrossOriginFrame } from './sensitive.js';
import { createLocator, isRecordedAncestor, isSameRect } from './snapshot.js';
import type { DomSnapshot, SnapshotDetails } from './snapshot.js';
import {
  composedParent,
  deepElementsFromPoint,
  nthOfType,
  outermostSvg,
  rectContains,
  rectOf,
} from './tree.js';

export type ResolveDomOptions = {
  /**
   * Must take your overlay out of hit testing, call `fn` once, restore the overlay and return the
   * result. `fn` is synchronous.
   */
  withOverlayHidden?: <T>(fn: () => T) => T | Promise<T>;
  /**
   * Viewport CSS rectangle that 0..100 percent refers to. Default: the whole viewport, as for page
   * screenshots. For media pass the rendered media rectangle.
   */
  surfaceRect?: Rect;
  /**
   * Off by default. Development builds only: returns raw source information. Pass
   * `readElementSource`, or a function that calls it in the page's world and returns its result.
   * The result is treated as untrusted.
   */
  locateSource?: (element: Element) => unknown;
  document?: Document;
  signal?: AbortSignal;
};

const SOURCE_TIMEOUT_MS = 1500;
/** Exact corners lie on whatever surrounds the target, so they are moved inwards a little. */
const CORNER_INSET = 0.1;
/** Native hit testing rounds to whole CSS pixels and can return an element next to the point. */
const HIT_ROUNDING = 1;

type Hit =
  /**
   * The live element is still what the snapshot recorded. `other`: second candidate, for when the
   * layer on top and the element a click would hit differ.
   */
  | { kind: 'live'; element: Element; index: number; confidence: 'high' | 'low'; other?: Element }
  /** Only the recorded data can be trusted. */
  | { kind: 'recorded'; index: number; confidence: 'low' | 'stale' }
  | { kind: 'detached'; index: number };

type NodeState = 'same' | 'changed' | 'gone';

/** From least to most trustworthy. */
const RANK = { detached: 0, stale: 1, low: 2, high: 3 } as const;
const rankOf = (hit: Hit) => RANK[hit.kind === 'detached' ? 'detached' : hit.confidence];

function toSurfacePoint(pct: { x: number; y: number }, surface: Rect): Point {
  return {
    x: surface.x + (surface.w * pct.x) / 100,
    y: surface.y + (surface.h * pct.y) / 100,
  };
}

function samplePoints(shape: AnnotationShape, surface: Rect): Point[] {
  const at = (x: number, y: number): Point => toSurfacePoint({ x, y }, surface);
  if (shape.kind === 'pin') return [at(shape.pointPct.x, shape.pointPct.y)];
  if (shape.kind === 'arrow') return [at(shape.fromPct.x, shape.fromPct.y)];
  const { x, y, w, h } = shape.bboxPct;
  const [near, far] = [CORNER_INSET, 1 - CORNER_INSET];
  return [
    [0.5, 0.5],
    [near, near],
    [far, near],
    [near, far],
    [far, far],
  ].map(([fx, fy]) => at(x + w * fx!, y + h * fy!));
}

/** `ignored`: recorded nodes that belong to the hidden overlay, not to the page. */
function createHitTester(
  snapshot: DomSnapshot,
  doc: Document,
  reader: ElementReader,
  ignored: ReadonlySet<number>,
) {
  const { nodes } = snapshot;
  const locate = createLocator(snapshot, doc);
  const states = new Map<number, NodeState>();
  const stepKey = (parent: number, inShadow: boolean, tag: string, nth: number) =>
    `${parent}|${inShadow}|${tag}|${nth}`;
  const byStep = new Map(
    nodes.map((n, i) => [stepKey(n.parentIndex, n.inShadow === true, n.tag, n.nth), i]),
  );

  const indexOf = (element: Element): number => {
    const parent = composedParent(element);
    const parentIndex = parent ? indexOf(parent.element) : -1;
    if (parent && parentIndex < 0) return -1;
    const key = stepKey(parentIndex, parent?.inShadow ?? false, element.localName, nthOfType(element));
    return byStep.get(key) ?? -1;
  };

  const hasSameContent = (element: Element, recorded: SnapshotDetails) => {
    const facts = reader.facts(element);
    return (
      facts.id === recorded.id &&
      facts.testId === recorded.testId &&
      facts.role === recorded.role &&
      facts.ariaLabel === recorded.ariaLabel &&
      facts.fingerprint === recorded.fingerprint &&
      facts.isPrivate === recorded.isPrivate
    );
  };

  const compare = (index: number, recorded: SnapshotDetails): NodeState => {
    const element = locate(index);
    if (!element) return 'gone';
    const rect = rectOf(element);
    if (!reader.isShown(element, rect)) return 'gone';
    return isSameRect(rect, recorded.rect) && hasSameContent(element, recorded)
      ? 'same'
      : 'changed';
  };

  /** A recycled list row keeps its buttons unchanged; only the row around them gives it away. */
  const isInReusedAncestor = (index: number) => {
    for (let i = nodes[index]!.parentIndex; i >= 0; i = nodes[i]!.parentIndex) {
      const { tag, details } = nodes[i]!;
      // The page itself is never recycled, and any toast changes its text.
      if (tag === 'body') return false;
      const element = locate(i);
      if (details && element && !hasSameContent(element, details)) return true;
    }
    return false;
  };

  const stateOf = (index: number, details: SnapshotDetails): NodeState => {
    let state = states.get(index);
    if (!state) states.set(index, (state = compare(index, details)));
    return state;
  };

  /** From the node itself up to, but not including, the closest ancestor shared with `other`. */
  const branch = (index: number, other: number) => {
    const path: number[] = [];
    for (let i = index; i >= 0 && !isRecordedAncestor(nodes, i, other); i = nodes[i]!.parentIndex) {
      path.push(i);
    }
    return path;
  };

  /**
   * Whether `a` was painted above `b` in the screenshot, or undefined if that was never observed.
   * An observation about an ancestor counts for its content unless there is a closer one.
   */
  const wasAbove = (a: number, b: number): boolean | undefined => {
    if (isRecordedAncestor(nodes, b, a)) return true;
    if (isRecordedAncestor(nodes, a, b)) return false;
    const upper = branch(a, b);
    for (const lower of branch(b, a)) {
      for (const candidate of upper) {
        if (nodes[candidate]!.details?.over?.includes(lower)) return true;
        if (nodes[lower]!.details?.over?.includes(candidate)) return false;
      }
    }
    return undefined;
  };

  /** Path without positions, plus content: tells list items apart even if siblings shifted. */
  const signature = (index: number): string => {
    const parts: string[] = [];
    for (let i = index; i >= 0; i = nodes[i]!.parentIndex) {
      const { tag, details } = nodes[i]!;
      parts.push(tag, details?.id ?? '', details?.testId ?? '');
      if (i === index) parts.push(details?.ariaLabel ?? '', details?.fingerprint ?? '');
    }
    return JSON.stringify(parts);
  };

  const isUnique = (index: number) => {
    const own = signature(index);
    return nodes.every((n, i) => i === index || !n.details || signature(i) !== own);
  };

  /** Something visible here whose place in the paint order the browser does not tell. */
  const coverOf = (top: Element, point: Point, found: readonly Element[]): Element | undefined => {
    for (const [index, { details }] of nodes.entries()) {
      if (!details?.paint || ignored.has(index) || !rectContains(details.rect, point)) continue;
      const element = locate(index);
      if (!element || element === top || found.includes(element)) continue;
      if (mayCover(element, top, point, reader)) return element;
    }
    return undefined;
  };

  /** `clickable`: what plain hit testing finds. Has to run inside `withAllHittable`. */
  return (point: Point, clickable: readonly Element[]): Hit | null => {
    const layers = layersAt(doc, point, reader)
      // Can neither be clicked nor was it in the screenshot: it appeared later.
      .filter(({ element }) => {
        const isKnown = nodes[indexOf(element)]?.details !== undefined;
        return isKnown || snapshot.truncated || clickable.includes(element);
      })
      .map((layer) => {
        // It had a background then and has none now, for instance because it is fading out.
        const wasFilled = nodes[indexOf(layer.element)]?.details?.paint === 'box';
        return layer.paint === null && wasFilled ? { ...layer, paint: 'unsure' as const } : layer;
      });
    const clicked = clickable.find((element) => reader.isShown(element));
    const target = chooseTarget(clicked, layers);
    const top = target?.element;
    const found = layers.map(({ element }) => element);
    const stack = found.slice(Math.max(0, top ? found.indexOf(top) : 0));
    const recordedAt = (element: Element) => {
      const index = indexOf(element);
      const details = nodes[index]?.details;
      return details && rectContains(details.rect, point, HIT_ROUNDING)
        ? { element, index, details }
        : null;
    };
    const topRecord = top ? recordedAt(top) : null;
    const known = topRecord ?? stack.map(recordedAt).find((record) => record !== null) ?? null;

    // Something that was in the screenshot at this point is no longer there. If it was on top, the
    // live page would name whatever lay underneath it.
    const lost = nodes.flatMap(({ details }, index) => {
      if (!details?.paint || index === known?.index || ignored.has(index)) return [];
      if (!rectContains(details.rect, point)) return [];
      const state = stateOf(index, details);
      const element = locate(index);
      const isStillHere = state === 'changed' && element !== null && found.includes(element);
      return state === 'same' || isStillHere ? [] : [{ index, state }];
    });
    const covering = lost.filter(({ index }) => !known || wasAbove(index, known.index) !== false);
    if (covering.length > 0) {
      const contenders = [...covering.map(({ index }) => index), ...(known ? [known.index] : [])];
      const winner = covering.find(({ index }) =>
        contenders.every((other) => other === index || wasAbove(index, other) === true),
      );
      if (!winner) return null;
      const { index, state } = winner;
      if (state === 'changed') return { kind: 'recorded', index, confidence: 'stale' };
      return isUnique(index)
        ? { kind: 'recorded', index, confidence: 'low' }
        : { kind: 'detached', index };
    }

    if (!target || !top) return null;
    if (topRecord) {
      const { index, details } = topRecord;
      if (stateOf(index, details) !== 'same' || isInReusedAncestor(index)) {
        return { kind: 'recorded', index, confidence: 'stale' };
      }
      const other = target.other ?? coverOf(top, point, found);
      if (target.isSure && !other) {
        return { kind: 'live', element: top, index, confidence: 'high' };
      }
      const otherRecord = other && recordedAt(other);
      const isOtherSame = otherRecord && stateOf(otherRecord.index, otherRecord.details) === 'same';
      return {
        kind: 'live',
        element: top,
        index,
        confidence: 'low',
        ...(isOtherSame && { other }),
      };
    }

    // The top element was not recorded: either the budget ran out or it appeared later.
    if (snapshot.truncated) {
      let parent = composedParent(top)?.element;
      while (parent && indexOf(parent) < 0) parent = composedParent(parent)?.element;
      const container = parent && recordedAt(parent);
      if (container && stateOf(container.index, container.details) === 'same') {
        return { kind: 'live', element: top, index: -1, confidence: 'low' };
      }
    }
    if (!known) return null;
    return stateOf(known.index, known.details) === 'same'
      ? { kind: 'live', element: known.element, index: known.index, confidence: 'low' }
      : { kind: 'recorded', index: known.index, confidence: 'stale' };
  };
}

type Sample = { point: Point; hit: Hit | null };

/**
 * Most frequent target; the first sample, which is the centre, wins ties. Confidence is lost when
 * another layer lies over the winner at any of the points.
 */
function majority(samples: readonly Sample[], { nodes }: DomSnapshot): Hit | null {
  const groups = new Map<number | Element, Hit[]>();
  for (const { hit } of samples) {
    if (!hit) continue;
    const key = hit.kind === 'live' && hit.index < 0 ? hit.element : hit.index;
    groups.set(key, [...(groups.get(key) ?? []), hit]);
  }
  let group: Hit[] = [];
  for (const candidate of groups.values()) if (candidate.length > group.length) group = candidate;
  const winner = group.reduce<Hit | null>((a, b) => (a && rankOf(a) <= rankOf(b) ? a : b), null);
  if (winner?.kind !== 'live' || winner.confidence !== 'high') return winner;

  const { index } = winner;
  const rect = nodes[index]!.details!.rect;
  const isPartOf = (other: number) =>
    other === index ||
    (other >= 0 &&
      (isRecordedAncestor(nodes, index, other) || isRecordedAncestor(nodes, other, index)));
  const covered = samples.find(
    ({ point, hit }) => rectContains(rect, point) && !(hit && isPartOf(hit.index)),
  );
  if (!covered) return winner;
  const cover = covered.hit?.kind === 'live' ? covered.hit.element : undefined;
  return { ...winner, confidence: 'low', ...(cover && { other: cover }) };
}

/** Recorded nodes at any of the points that can be seen at this moment. */
function shownAt(points: readonly Point[], snapshot: DomSnapshot, doc: Document): Set<number> {
  const reader = new ElementReader();
  const locate = createLocator(snapshot, doc);
  const shown = snapshot.nodes.flatMap(({ details }, index) => {
    if (!details || !points.some((point) => rectContains(details.rect, point))) return [];
    const element = locate(index);
    return element && reader.isShown(element) ? [index] : [];
  });
  return new Set(shown);
}

function shadowRootsOf(snapshot: DomSnapshot, doc: Document): Set<ShadowRoot> {
  const locate = createLocator(snapshot, doc);
  const roots = new Set<ShadowRoot>();
  for (const { inShadow, parentIndex } of snapshot.nodes) {
    const root = inShadow && locate(parentIndex)?.shadowRoot;
    if (root) roots.add(root);
  }
  return roots;
}

function describeHit(
  hit: Hit | null,
  snapshot: DomSnapshot,
  reader: ElementReader,
): { result: DomEnrichment; element?: Element } {
  if (!hit) {
    return { result: { status: 'unavailable', reason: 'The element at this position cannot be verified' } };
  }
  const recorded = snapshot.nodes[hit.index];
  // With a second candidate it is not certain that the frame is what the user sees.
  if (hit.kind === 'live' && !hit.other && isCrossOriginFrame(hit.element)) {
    const iframeHost = frameHost(hit.element);
    return { result: { status: 'cross_origin_iframe', ...(iframeHost && { iframeHost }) } };
  }
  if (hit.kind !== 'live' && recorded?.details?.crossOriginFrame) {
    const { host: iframeHost } = recorded.details.crossOriginFrame;
    return { result: { status: 'cross_origin_iframe', ...(iframeHost && { iframeHost }) } };
  }
  if (hit.kind === 'detached') {
    return {
      result: {
        status: 'detached',
        fallbackSelector: recordedSelector(snapshot, hit.index),
        ...(recorded && { fallbackTag: recorded.tag }),
      },
    };
  }
  const confidence = snapshot.stale ? 'stale' : hit.confidence;
  const live = (element: Element) => describeLive(element, reader.facts(element), confidence);
  const matches =
    hit.kind === 'live'
      ? [hit.element, ...(hit.other ? [hit.other] : [])].map(live)
      : [describeRecorded(snapshot, hit.index, confidence)];
  return {
    result: { status: 'matched', capturedAt: snapshot.capturedAt, matches },
    ...(hit.kind === 'live' && { element: hit.element }),
  };
}

async function readSource(
  element: Element,
  locate: NonNullable<ResolveDomOptions['locateSource']>,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(resolve, SOURCE_TIMEOUT_MS, undefined);
    });
    return sanitizeElementSource(await Promise.race([locate(element), timeout]));
  } catch {
    // Optional extra; the match is useful without it.
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function resolvePointSets(
  pointSets: readonly (readonly Point[])[],
  snapshot: DomSnapshot,
  options: ResolveDomOptions,
): Promise<DomEnrichment[]> {
  const { document: doc = document, signal, locateSource } = options;
  const { withOverlayHidden = (fn) => fn() } = options;
  const allPoints = pointSets.flat();
  const shownNow = () => shownAt(allPoints, snapshot, doc);
  const shownWithOverlay = shownNow();
  const outcomes = await withOverlayHidden(() => {
    const reader = new ElementReader();
    const shownWithout = shownNow();
    const overlay = [...shownWithOverlay].filter((index) => !shownWithout.has(index));
    const hitTest = createHitTester(snapshot, doc, reader, new Set(overlay));
    const targetSets = pointSets.map((points) =>
      points.map((point) => ({
        point,
        clickable: deepElementsFromPoint(doc, point).map(outermostSvg),
      })),
    );
    const sampleSets = withAllHittable(doc, shadowRootsOf(snapshot, doc), () =>
      targetSets.map((targets) =>
        targets.map(({ point, clickable }) => ({ point, hit: hitTest(point, clickable) })),
      ),
    );
    return sampleSets.map((samples) => describeHit(majority(samples, snapshot), snapshot, reader));
  });
  signal?.throwIfAborted();
  if (!locateSource) return outcomes.map(({ result }) => result);
  const enriched = await Promise.all(
    outcomes.map(async ({ result, element }) => {
      if (!element || result.status !== 'matched') return result;
      const source = await readSource(element, locateSource);
      if (!source) return result;
      const [match, ...others] = result.matches;
      return { ...result, matches: [{ ...match!, source }, ...others] };
    }),
  );
  signal?.throwIfAborted();
  return enriched;
}

/**
 * Names the element under a pin, box or arrow start and says how far to trust it. The live page is
 * compared with the snapshot, and data of an element that was not in the screenshot is never
 * returned as a match for it. The result is plain JSON.
 *
 * `high` means that the element, or a part of it, is what is seen at that point. Where the topmost
 * visible layer is not what a click would hit, or the paint order is unknown, both are returned with
 * `low`, the visible layer first if known.
 */
export async function resolveDomAt(
  shape: AnnotationShape,
  snapshot: DomSnapshot,
  options: ResolveDomOptions = {},
): Promise<DomEnrichment> {
  assertShape(shape);
  options.signal?.throwIfAborted();
  const surface = options.surfaceRect ?? { x: 0, y: 0, ...snapshot.viewport };
  const [result] = await resolvePointSets([samplePoints(shape, surface)], snapshot, options);
  return result!;
}

/**
 * Resolves both endpoints of an arrow (`fromPct` as `dom`, `toPct` as `toDom`) in a single
 * overlay-hidden hit-test pass.
 */
export async function resolveArrowEnds(
  shape: ArrowShape,
  snapshot: DomSnapshot,
  options: ResolveDomOptions = {},
): Promise<{ dom: DomEnrichment; toDom: DomEnrichment }> {
  assertShape(shape);
  options.signal?.throwIfAborted();
  const surface = options.surfaceRect ?? { x: 0, y: 0, ...snapshot.viewport };
  const [dom, toDom] = await resolvePointSets(
    [[toSurfacePoint(shape.fromPct, surface)], [toSurfacePoint(shape.toPct, surface)]],
    snapshot,
    options,
  );
  return { dom: dom!, toDom: toDom! };
}

import { listAttachments } from './attachments.js';
import { assertNever, PluginError } from './errors.js';
import { fenceUntrusted } from './fence.js';
import { formatItemLine, formatShape } from './format.js';
import { arrowBoundsPct } from './geometry.js';
import type { RedactionRules } from './redact.js';
import { redactData } from './redact.js';
import type {
  AnnotationFrame,
  AnnotationItem,
  AnnotationSession,
  AnnotationShape,
  DomEnrichment,
  EnvContext,
  FormatOptions,
  MarkdownFormatOptions,
  SurfaceMeta,
} from './types.js';
import { ENV_CONTEXT_PLUGIN_ID, isEnvContext, isPlainObject, parseEnvContext } from './validate.js';

export const DEFAULT_MAX_MARKDOWN_BYTES = 32_768;

export const IMAGE_EDIT_PREAMBLE =
  'Image 1:\nApply only the requested edits. Preserve framing, style, lighting, and all unrelated details. Measure x rightward and y downward from the top left as percentages of the full image.';

const BOX_NOTE =
  'For boxes, x and y are the top left corner and w and h are the size, also as percentages.';

const ARROW_NOTE =
  'For arrows, from is the start point, to is the target point, Δx and Δy are the signed offsets, and dir is the compass direction (with optional bend curvature).';

const REFERENCE_NOTE =
  'Reference images are separate files, named next to the annotation they belong to. Use each one only for that annotation.';

const UTF8_ENCODER = new TextEncoder();

function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

/** File names of the reference images by `seq`. */
function referencesOf(
  session: Readonly<AnnotationSession>,
  items: readonly AnnotationItem[],
): (item: AnnotationItem) => string[] {
  const all = listAttachments(session, items);
  return ({ seq }) => all.filter((entry) => entry.seq === seq).map(({ filename }) => filename);
}

type WithRules = { rules?: Partial<RedactionRules> | undefined };

/** Items to output, in order. Undefined `itemIds` means all, an empty list means none. */
export function selectItems(
  session: Readonly<AnnotationSession>,
  itemIds?: readonly string[],
): AnnotationItem[] {
  if (itemIds === undefined) return [...session.items];
  const unknown = itemIds.filter((id) => !session.items.some((item) => item.id === id));
  if (unknown.length > 0) throw new PluginError(`Unknown annotation ids: ${unknown.join(', ')}`);
  return session.items.filter((item) => itemIds.includes(item.id));
}

/** ChatGPT-style prompt. Contains user text and coordinates only, never page content. */
export function formatImageEditPrompt(
  session: Readonly<AnnotationSession>,
  options: FormatOptions = {},
): string {
  const items = selectItems(session, options.itemIds);
  const references = referencesOf(session, items);
  return [
    IMAGE_EDIT_PREAMBLE,
    ...(items.some((item) => item.shape.kind === 'box') ? [BOX_NOTE] : []),
    ...(items.some((item) => item.shape.kind === 'arrow') ? [ARROW_NOTE] : []),
    ...(items.some((item) => references(item).length > 0) ? [REFERENCE_NOTE] : []),
    ...items.map((item) => formatItemLine(item, references(item))),
  ].join('\n');
}

function boundsOf(shape: AnnotationShape): { x: number; y: number; w: number; h: number } {
  switch (shape.kind) {
    case 'pin':
      return { ...shape.pointPct, w: 0, h: 0 };
    case 'arrow':
      return arrowBoundsPct(shape);
    case 'box':
      return shape.bboxPct;
    default:
      return assertNever(shape);
  }
}

function touchesMask(item: AnnotationItem, frame: AnnotationFrame | undefined): boolean {
  const a = boundsOf(item.shape);
  return (frame?.redactionMasks ?? []).some(
    (m) => a.x <= m.x + m.w && m.x <= a.x + a.w && a.y <= m.y + m.h && m.y <= a.y + a.h,
  );
}

/** Text under a mask would repeat in words what the mask hides in the picture. */
function withoutText(dom: DomEnrichment): DomEnrichment {
  switch (dom.status) {
    case 'matched':
      return {
        ...dom,
        matches: dom.matches.map(
          ({ textSnippet: _t, textTruncated: _tr, ariaLabel: _a, ...match }) => match,
        ),
      };
    case 'cross_origin_iframe':
    case 'detached':
    case 'unavailable':
      return dom;
    default:
      return assertNever(dom);
  }
}

function isSurfaceIncluded(surface: SurfaceMeta, hasEnvironment: boolean): boolean {
  switch (surface.kind) {
    case 'viewport':
      return hasEnvironment;
    case 'media':
      return true;
    default:
      return assertNever(surface);
  }
}

function extrasWithoutEnv(
  extras: Record<string, Record<string, unknown>> | undefined,
): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    // Has its own section. A malformed one is not printed at all: nothing tells it apart from one
    // that is no longer wanted.
    Object.entries(extras ?? {}).filter(([id]) => id !== ENV_CONTEXT_PLUGIN_ID),
  );
}

/**
 * A viewport surface holds URL, title, viewport size, resolution and DPR of the page: the same facts
 * as the environment. It is therefore printed only together with one. Whoever switches the
 * environment off gets none of them, although the session needs them to find its page again.
 */
function pageDataOf(
  session: Readonly<AnnotationSession>,
  items: readonly AnnotationItem[],
  hasEnvironment: boolean,
): Record<string, unknown> {
  const frame = session.frames[0];
  const annotations = items.flatMap((item) => {
    const { dom, toDom } = item.enrichment;
    const rest = extrasWithoutEnv(item.enrichment.extras);
    const masked = touchesMask(item, frame);
    const hasExtras = Object.keys(rest).length > 0 && !masked;
    if (!dom && !toDom && !hasExtras) return [];
    return [
      {
        seq: item.seq,
        ...(dom && { dom: masked ? withoutText(dom) : dom }),
        ...(toDom && { toDom: masked ? withoutText(toDom) : toDom }),
        ...(hasExtras && { extras: rest }),
      },
    ];
  });
  return {
    ...(frame && isSurfaceIncluded(frame.surface, hasEnvironment) && { surface: frame.surface }),
    ...(annotations.length > 0 && { annotations }),
  };
}

type Rec = Record<string, unknown>;

function mapMatches(dom: unknown, transform: (matches: Rec[]) => Rec[]): unknown {
  if (!isPlainObject(dom) || dom.status !== 'matched' || !Array.isArray(dom.matches)) return dom;
  const matches = dom.matches.filter((m): m is Rec => isPlainObject(m));
  return { ...dom, matches: transform(matches) };
}

function mapPageAnnotations(data: Rec, transform: (entry: Rec) => Rec | null): Rec {
  if (!Array.isArray(data.annotations)) return data;
  const next = data.annotations
    .filter((entry): entry is Rec => isPlainObject(entry))
    .map(transform)
    .filter((entry): entry is Rec => entry !== null);
  const { annotations: _prev, ...rest } = data;
  return next.length > 0 ? { ...rest, annotations: next } : rest;
}

function mapEntryDoms(entry: Rec, transform: (matches: Rec[]) => Rec[]): Rec {
  return {
    ...entry,
    ...(entry.dom !== undefined && { dom: mapMatches(entry.dom, transform) }),
    ...(entry.toDom !== undefined && { toDom: mapMatches(entry.toDom, transform) }),
  };
}

function capExtrasArrays(extras: unknown, limit: number): unknown {
  if (!isPlainObject(extras)) return extras;
  return Object.fromEntries(
    Object.entries(extras).map(([pluginId, bucket]) => {
      if (!isPlainObject(bucket)) return [pluginId, bucket];
      const trimmed = Object.fromEntries(
        Object.entries(bucket).map(([k, v]) => [
          k,
          Array.isArray(v) && v.length > limit ? v.slice(-limit) : v,
        ]),
      );
      return [pluginId, trimmed];
    }),
  );
}

function trimPageDataToBudget(
  pageData: Rec,
  maxBytes: number,
  renderWithPage: (pageSection: string | null) => string,
): string {
  const renderPage = (data: unknown) => `## Untrusted page data\n\n${fenceUntrusted(data)}`;
  const fits = (text: string) => utf8ByteLength(text) <= maxBytes;

  let current: Rec = pageData;
  let out = renderWithPage(renderPage(current));
  if (maxBytes === 0 || fits(out)) return out;

  // Stage 1: drop computedStyles from dom & toDom matches.
  current = mapPageAnnotations(current, (entry) =>
    mapEntryDoms(entry, (matches) =>
      matches.map(({ computedStyles: _c, ...rest }) => rest),
    ),
  );
  out = renderWithPage(renderPage(current));
  if (fits(out)) return out;

  // Stage 2: drop source.safeProps, source.propKeys, and secondary candidates.
  current = mapPageAnnotations(current, (entry) =>
    mapEntryDoms(entry, (matches) =>
      matches.slice(0, 1).map((match) => {
        if (!isPlainObject(match.source)) return match;
        const { safeProps: _sp, propKeys: _pk, ...source } = match.source;
        return { ...match, source };
      }),
    ),
  );
  out = renderWithPage(renderPage(current));
  if (fits(out)) return out;

  // Stage 3: cap array buckets in extras to the newest 3 entries.
  current = mapPageAnnotations(current, (entry) =>
    entry.extras !== undefined ? { ...entry, extras: capExtrasArrays(entry.extras, 3) } : entry,
  );
  out = renderWithPage(renderPage(current));
  if (fits(out)) return out;

  // Stage 4a: drop textSnippet (and textTruncated) from dom & toDom.
  current = mapPageAnnotations(current, (entry) =>
    mapEntryDoms(entry, (matches) =>
      matches.map(({ textSnippet: _t, textTruncated: _tr, ...rest }) => rest),
    ),
  );
  out = renderWithPage(renderPage(current));
  if (fits(out)) return out;

  // Stage 4b: drop toDom.
  current = mapPageAnnotations(current, (entry) => {
    const { toDom: _dropped, ...rest } = entry;
    return rest.dom !== undefined || rest.extras !== undefined ? rest : null;
  });
  out = renderWithPage(renderPage(current));
  if (fits(out)) return out;

  // Stage 4c: drop extras.
  current = mapPageAnnotations(current, (entry) => {
    const { extras: _dropped, ...rest } = entry;
    return rest.dom !== undefined ? rest : null;
  });
  out = renderWithPage(renderPage(current));
  if (fits(out)) return out;

  // Stage 5: replace untrusted page data with a minimal marker, or drop the section if still over.
  out = renderWithPage(renderPage({ _trimmed: true, reason: 'byte-budget' }));
  if (fits(out)) return out;

  return renderWithPage(null);
}

/** First valid environment written by the `env-context` enricher. */
export function findEnvContext(items: readonly AnnotationItem[]): EnvContext | undefined {
  return items
    .map((item) => item.enrichment.extras?.[ENV_CONTEXT_PLUGIN_ID])
    .find((bucket): bucket is EnvContext => isEnvContext(bucket));
}

/** Fenced as well: title and URL come from the page. Throws when `env` is malformed. */
export function formatEnvironment(env: EnvContext, options: WithRules = {}): string {
  const data = redactData(parseEnvContext(env), options.rules ? { rules: options.rules } : {});
  return `## Environment\n\n${fenceUntrusted(data)}`;
}

/**
 * Three separate sections: user annotations, untrusted page data, environment. The last two are left
 * out when there is nothing to put in. Page content is redacted here and once more when the payload
 * leaves through `redactOutputPayload`.
 */
export function formatAnnotatedMarkdown(
  session: Readonly<AnnotationSession>,
  options: MarkdownFormatOptions & WithRules = {},
): string {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_MARKDOWN_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    throw new RangeError(`maxBytes must be a non-negative finite number, got ${maxBytes}`);
  }
  const items = selectItems(session, options.itemIds);
  const rules = options.rules ? { rules: options.rules } : {};
  const env =
    options.environment ??
    session.environment ??
    findEnvContext(items) ??
    findEnvContext(session.items);
  const pageData = pageDataOf(session, items, env !== undefined);
  const safePageData = redactData(pageData, {
    ...rules,
    hasRedactionMasks: session.frames.some((frame) => frame.redactionMasks.length > 0),
  }) as Rec;
  const references = referencesOf(session, items);
  const annotations =
    items.length === 0
      ? 'No annotations. Screenshot only.'
      : [
          'Coordinates are percentages of the full image, measured from the top left.',
          ...(items.some((item) => item.shape.kind === 'box') ? [BOX_NOTE] : []),
          ...(items.some((item) => item.shape.kind === 'arrow') ? [ARROW_NOTE] : []),
          ...(items.some((item) => references(item).length > 0) ? [REFERENCE_NOTE] : []),
          '',
          ...items.flatMap((item) => [
            formatItemLine(item),
            ...references(item).map((name) => `   - Reference image: ${name}`),
          ]),
        ].join('\n');
  const userSection = `## User annotations\n\n${annotations}`;
  const envSection = env ? formatEnvironment(env, rules) : null;
  const renderWithPage = (pageSection: string | null) =>
    [
      userSection,
      ...(pageSection !== null ? [pageSection] : []),
      ...(envSection !== null ? [envSection] : []),
    ].join('\n\n');

  if (Object.keys(pageData).length === 0) return renderWithPage(null);
  return trimPageDataToBudget(safePageData, maxBytes, renderWithPage);
}

/**
 * Structured JSON representation of a session. Page facts and enrichments are redacted here and
 * again when leaving through `redactOutputPayload`; user comments stay verbatim.
 */
export function formatSessionJson(
  session: Readonly<AnnotationSession>,
  options: MarkdownFormatOptions & WithRules = {},
): Record<string, unknown> {
  const items = selectItems(session, options.itemIds);
  const rules = options.rules ? { rules: options.rules } : {};
  const hasRedactionMasks = session.frames.some((frame) => frame.redactionMasks.length > 0);
  const env =
    options.environment ??
    session.environment ??
    findEnvContext(items) ??
    findEnvContext(session.items);
  const frame = session.frames[0];
  const references = referencesOf(session, items);
  const redactField = (value: unknown) => redactData(value, { ...rules, hasRedactionMasks });

  const annotations = items.map((item) => {
    const refs = references(item);
    const { dom, toDom } = item.enrichment;
    const rest = extrasWithoutEnv(item.enrichment.extras);
    const masked = touchesMask(item, frame);
    const hasExtras = Object.keys(rest).length > 0 && !masked;
    return {
      seq: item.seq,
      position: formatShape(item.shape),
      shape: item.shape,
      comment: item.comment,
      ...(refs.length > 0 && { referenceImages: refs }),
      ...(dom && { dom: redactField(masked ? withoutText(dom) : dom) }),
      ...(toDom && { toDom: redactField(masked ? withoutText(toDom) : toDom) }),
      ...(hasExtras && { extras: redactField(rest) }),
    };
  });

  const surface =
    frame && isSurfaceIncluded(frame.surface, env !== undefined)
      ? redactField(frame.surface)
      : undefined;
  const environment = env ? redactData(parseEnvContext(env), rules) : undefined;

  return {
    version: 1,
    sessionId: session.id,
    createdAt: new Date(session.createdAt).toISOString(),
    annotations,
    ...(surface !== undefined && { surface }),
    ...(environment !== undefined && { environment }),
  };
}

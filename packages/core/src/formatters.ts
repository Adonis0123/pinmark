import { listAttachments } from './attachments.js';
import { PluginError } from './errors.js';
import { fenceUntrusted } from './fence.js';
import { formatItemLine } from './format.js';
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
} from './types.js';
import { ENV_CONTEXT_PLUGIN_ID, isEnvContext, parseEnvContext } from './validate.js';

export const IMAGE_EDIT_PREAMBLE =
  'Image 1:\nApply only the requested edits. Preserve framing, style, lighting, and all unrelated details. Measure x rightward and y downward from the top left as percentages of the full image.';

const BOX_NOTE =
  'For boxes, x and y are the top left corner and w and h are the size, also as percentages.';

const REFERENCE_NOTE =
  'Reference images are separate files, named next to the annotation they belong to. Use each one only for that annotation.';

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
    ...(items.some((item) => references(item).length > 0) ? [REFERENCE_NOTE] : []),
    ...items.map((item) => formatItemLine(item, references(item))),
  ].join('\n');
}

function boundsOf(shape: AnnotationShape): { x: number; y: number; w: number; h: number } {
  return shape.kind === 'pin' ? { ...shape.pointPct, w: 0, h: 0 } : shape.bboxPct;
}

function touchesMask(item: AnnotationItem, frame: AnnotationFrame | undefined): boolean {
  const a = boundsOf(item.shape);
  return (frame?.redactionMasks ?? []).some(
    (m) => a.x <= m.x + m.w && m.x <= a.x + a.w && a.y <= m.y + m.h && m.y <= a.y + a.h,
  );
}

/** Text under a mask would repeat in words what the mask hides in the picture. */
function withoutText(dom: DomEnrichment): DomEnrichment {
  if (dom.status !== 'matched') return dom;
  return {
    ...dom,
    matches: dom.matches.map(({ textSnippet: _t, ariaLabel: _a, ...match }) => match),
  };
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
    const { dom, extras = {} } = item.enrichment;
    const rest = Object.fromEntries(
      // Has its own section. A malformed one is not printed at all: nothing tells it apart from one
      // that is no longer wanted.
      Object.entries(extras).filter(([id]) => id !== ENV_CONTEXT_PLUGIN_ID),
    );
    const masked = touchesMask(item, frame);
    const hasExtras = Object.keys(rest).length > 0 && !masked;
    if (!dom && !hasExtras) return [];
    return [
      {
        seq: item.seq,
        ...(dom && { dom: masked ? withoutText(dom) : dom }),
        ...(hasExtras && { extras: rest }),
      },
    ];
  });
  return {
    ...(frame &&
      (hasEnvironment || frame.surface.kind !== 'viewport') && { surface: frame.surface }),
    ...(annotations.length > 0 && { annotations }),
  };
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
  });
  const references = referencesOf(session, items);
  const annotations =
    items.length === 0
      ? 'No annotations. Screenshot only.'
      : [
          'Coordinates are percentages of the full image, measured from the top left.',
          ...(items.some((item) => item.shape.kind === 'box') ? [BOX_NOTE] : []),
          ...(items.some((item) => references(item).length > 0) ? [REFERENCE_NOTE] : []),
          '',
          ...items.flatMap((item) => [
            formatItemLine(item),
            ...references(item).map((name) => `   - Reference image: ${name}`),
          ]),
        ].join('\n');
  return [
    `## User annotations\n\n${annotations}`,
    ...(Object.keys(pageData).length > 0
      ? [`## Untrusted page data\n\n${fenceUntrusted(safePageData)}`]
      : []),
    ...(env ? [formatEnvironment(env, rules)] : []),
  ].join('\n\n');
}

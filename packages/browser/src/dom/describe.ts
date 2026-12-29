import type { DomMatch } from '@ua/core';
import { attr, finder } from '@medv/finder';
import { TEST_ID_ATTRIBUTES } from './reader.js';
import type { ElementFacts } from './reader.js';
import type { DomSnapshot } from './snapshot.js';
import { composedParent, nthOfType } from './tree.js';

/** Not CSS: marks the step from a host into its shadow root. */
const SHADOW_STEP = ' >>> ';

const COMPUTED_STYLES = [
  'display',
  'position',
  'width',
  'height',
  'margin',
  'padding',
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-weight',
  'border-radius',
] as const;

type Confidence = DomMatch['confidence'];

const GENERATED_ID_PREFIX = /^(?::r[0-9a-z]+:|«r|radix-|mui-|headlessui-|rc[_-])/i;
const LONG_HEX = /[0-9a-f]{8,}/i;
const GENERATED_SUFFIX = /-(?:[0-9]{6,}|(?=.*[0-9])(?=.*[a-z])[0-9a-z]{6,})$/i;

/**
 * True for framework-generated or random IDs (React `:r0:`/`«r0»`, Radix, MUI, Headless UI, Antd,
 * UUIDs, long hex strings, and random alphanumeric suffixes) that are unstable across renders.
 */
export function isGeneratedId(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed === '') return true;
  return (
    GENERATED_ID_PREFIX.test(trimmed) ||
    LONG_HEX.test(trimmed) ||
    GENERATED_SUFFIX.test(trimmed)
  );
}

/** Path selector from recorded data alone. Starts at the closest ancestor with an id. */
export function recordedSelector(snapshot: DomSnapshot, index: number): string {
  const node = snapshot.nodes[index];
  if (!node) return '';
  const rawId = node.details?.id;
  const id = rawId && !isGeneratedId(rawId) ? rawId : undefined;
  if (node.parentIndex < 0) return node.tag;
  const own = id ? `#${CSS.escape(id)}` : `${CSS.escape(node.tag)}:nth-of-type(${node.nth})`;
  if (node.inShadow) return recordedSelector(snapshot, node.parentIndex) + SHADOW_STEP + own;
  // An id is unique in its tree only, so inside a shadow root the host is still needed.
  if (id) {
    const host = shadowHostIndex(snapshot, index);
    return host < 0 ? own : recordedSelector(snapshot, host) + SHADOW_STEP + own;
  }
  return `${recordedSelector(snapshot, node.parentIndex)} > ${own}`;
}

function shadowHostIndex(snapshot: DomSnapshot, index: number): number {
  for (let node = snapshot.nodes[index]; node; node = snapshot.nodes[node.parentIndex]) {
    if (node.inShadow) return node.parentIndex;
  }
  return -1;
}

const isTestId = (name: string) => (TEST_ID_ATTRIBUTES as readonly string[]).includes(name);

function shortSelector(element: Element): string | null {
  const root = element.getRootNode() as Document | ShadowRoot;
  try {
    const selector = finder(element, {
      // The declared type is too narrow: any node with `querySelectorAll` works, and a shadow
      // root has to be passed because the document cannot see into it.
      root: root as unknown as Element,
      idName: (name) => !isGeneratedId(name),
      attr: (name, value) => isTestId(name) || (name !== 'aria-label' && attr(name, value)),
      timeoutMs: 50,
      maxNumberOfPathChecks: 1000,
    });
    return root.querySelector(selector) === element ? selector : null;
  } catch {
    return null;
  }
}

function liveSelector(element: Element, fallback: () => string): string {
  const selector = shortSelector(element);
  if (selector === null) return fallback();
  const root = element.getRootNode();
  if (root.nodeType !== 11 || !('host' in root)) return selector;
  const host = (root as ShadowRoot).host;
  return liveSelector(host, () => structuralSelector(host)) + SHADOW_STEP + selector;
}

function structuralSelector(element: Element): string {
  const parent = composedParent(element);
  if (!parent) return element.localName;
  const own = `${CSS.escape(element.localName)}:nth-of-type(${nthOfType(element)})`;
  return structuralSelector(parent.element) + (parent.inShadow ? SHADOW_STEP : ' > ') + own;
}

function factFields({
  testId,
  role,
  ariaLabel,
  text,
  textTruncated,
  interactiveState,
}: ElementFacts) {
  return {
    ...(testId && { testId }),
    ...(role && { role }),
    ...(ariaLabel && { ariaLabel }),
    ...(text && { textSnippet: text }),
    ...(textTruncated && { textTruncated: true as const }),
    ...(interactiveState && Object.keys(interactiveState).length > 0 && { interactiveState }),
  };
}

export function describeRecorded(
  snapshot: DomSnapshot,
  index: number,
  confidence: Confidence,
): DomMatch {
  const node = snapshot.nodes[index]!;
  return {
    tagName: node.tag,
    cssSelector: recordedSelector(snapshot, index),
    confidence,
    ...(node.details && factFields(node.details)),
  };
}

export function describeLive(
  element: Element,
  facts: ElementFacts,
  confidence: Confidence,
): DomMatch {
  const css = getComputedStyle(element);
  const structural = () => structuralSelector(element);
  const styles = COMPUTED_STYLES.map((name) => [name, css.getPropertyValue(name)] as const);
  return {
    tagName: element.localName,
    // Attribute and class names may repeat what the private content says.
    cssSelector: facts.isPrivate ? structural() : liveSelector(element, structural),
    confidence,
    ...factFields(facts),
    computedStyles: Object.fromEntries(styles.filter(([, value]) => value !== '')),
  };
}

import { redactText } from '@ua/core';
import type { InteractiveState, Point, Rect } from '@ua/core';
import { isPrivateElement } from './privacy-predicates.js';
import {
  isCollapsed,
  isEmptyClip,
  isEmptyClipPath,
  isFilteredOut,
  isGlyphless,
  isTextWindow,
  isTransparent,
} from './style.js';
import {
  composedParent,
  flatParent,
  hidesContent,
  isElement,
  rectContains,
  rectOf,
  renderedChildren,
} from './tree.js';

/** Longest `textSnippet`. */
export const MAX_TEXT = 120;
/** Longest `testId`, `role` and `ariaLabel`. */
export const MAX_ATTRIBUTE = 120;
/** Raw text collected before running `redactText` and truncating to `MAX_TEXT`/`MAX_ATTRIBUTE`. */
export const RAW_TEXT_LIMIT = 512;
/** Nodes visited per element when collecting text. */
const TEXT_NODE_BUDGET = 400;

/** Input types whose `.value` is a static caption or choice rather than typed user data. */
const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'submit',
  'reset',
  'image',
  'checkbox',
  'radio',
  'hidden',
]);

const DISABLEABLE_TAGS = new Set([
  'button',
  'input',
  'select',
  'textarea',
  'fieldset',
  'optgroup',
  'option',
]);

export const TEST_ID_ATTRIBUTES = [
  'data-testid',
  'data-test-id',
  'data-test',
  'data-cy',
  'data-qa',
] as const;

/** Elements that are never rendered, or whose children are not what the user sees. */
const NO_TEXT = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'head',
  'textarea',
  'select',
  'title',
  'desc',
  // Their children are a fallback for browsers that lack the element.
  'canvas',
  'video',
  'audio',
  'iframe',
  'progress',
  'meter',
]);

/** Paint their whole box, or may do so without a way to find out. */
const REPLACED = new Set([
  'img',
  'svg',
  'canvas',
  'video',
  'audio',
  'iframe',
  'frame',
  'embed',
  'object',
  'input',
  'textarea',
  'select',
  'progress',
  'meter',
]);

/** Paint is looked for a little around the point, as hit testing rounds to whole pixels. */
const PAINT_SLACK = 1;

export type ElementFacts = {
  id?: string;
  testId?: string;
  role?: string;
  ariaLabel?: string;
  /** Visible text, at most 120 characters. Empty for private content. */
  text: string;
  /** True when the visible text exceeded `MAX_TEXT` after redaction or hit collection limits. */
  textTruncated?: true;
  /** Non-empty interactive state flags read from native properties and ARIA attributes. */
  interactiveState?: InteractiveState;
  /**
   * Detects reuse of the element for other content. Whole visible text when short, otherwise only
   * the element's own text, so that a ticking clock does not invalidate the page wrapper.
   */
  fingerprint: string;
  isPrivate?: true;
};

export type StyleFacts = {
  rendered: boolean;
  /** `visibility`; children can turn it on again. */
  visible: boolean;
  /** Transparent, clipped away or scaled to nothing; children cannot undo it. */
  concealed: boolean;
  /** The box is there, the content is not. */
  skipsContent: boolean;
  /** Text directly in the element is laid out but leaves no mark. */
  glyphless: boolean;
  hittable: boolean;
  inline: boolean;
  clips: boolean;
  contents: boolean;
  /** Taken out of the flow by `position`. */
  moved: boolean;
  /** `text-indent` in pixels, 0 if unknown. */
  indent: number;
};

/**
 * `solid`: something is painted at the point. `unsure`: it may be, but the browser does not tell,
 * e.g. for the box of a pseudo-element.
 */
export type Paint = 'solid' | 'unsure' | null;

/** What an element could paint: all of its box, or something somewhere in it. */
export type PaintKind = 'box' | 'content';

const shorten = (text: string, max: number) =>
  text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');

function rangeOf(node: Node): Range {
  const range = (node.ownerDocument ?? document).createRange();
  range.selectNodeContents(node);
  return range;
}

/** Left of or above the page, where no scrolling leads. */
function isOffPage(rect: Rect, doc: Document): boolean {
  const { scrollX = 0, scrollY = 0 } = doc.defaultView ?? {};
  // Pages written from right to left do scroll to the left.
  const isRtl = getComputedStyle(doc.documentElement).direction === 'rtl';
  return (!isRtl && rect.x + rect.w + scrollX <= 0) || rect.y + rect.h + scrollY <= 0;
}

type Css = CSSStyleDeclaration;

function borderWidths(css: Css): [number, number, number, number] {
  const width = (side: string) => {
    const color = css.getPropertyValue(`border-${side}-color`);
    return isTransparent(color)
      ? 0
      : Number.parseFloat(css.getPropertyValue(`border-${side}-width`)) || 0;
  };
  return [width('top'), width('right'), width('bottom'), width('left')];
}

/** Covers the box, be it with a colour, a picture or an effect on what lies behind. */
function hasFill(css: Css): boolean {
  const isSet = (name: string) => {
    const value = css.getPropertyValue(name);
    return value !== '' && value !== 'none';
  };
  if (isSet('backdrop-filter') || css.boxShadow.includes('inset')) return true;
  if (isTextWindow(css)) return false;
  const color = css.backgroundColor;
  return isSet('background-image') || (color !== '' && !isTransparent(color));
}

function hasTextWindow(element: Element): boolean {
  for (let e: Element | null = element; e; e = flatParent(e)) {
    if (isTextWindow(getComputedStyle(e))) return true;
  }
  return false;
}

function hasPaintedPseudo(element: Element): boolean {
  return ['::before', '::after'].some((name) => {
    const css = getComputedStyle(element, name);
    const content = css.getPropertyValue('content');
    if (content === '' || content === 'none' || content === 'normal') return false;
    const isHidden = css.display === 'none' || css.visibility === 'hidden' || css.opacity === '0';
    if (isHidden || isFilteredOut(css) || isEmptyClipPath(css)) return false;
    const isBlank = /^(["'])\s*\1$/.test(content);
    const hasGlyphs = !isBlank && !isGlyphless(css, () => isTextWindow(css) || hasTextWindow(element));
    return hasGlyphs || hasFill(css) || borderWidths(css).some((width) => width > 0);
  });
}

function isContentEditableElement(element: Element): boolean {
  const value = element.getAttribute('contenteditable');
  return value !== null && value.trim().toLowerCase() !== 'false';
}

function isEditableRichText(element: Element): boolean {
  for (let e: Element | undefined = element; e; e = composedParent(e)?.element) {
    const value = e.getAttribute('contenteditable');
    if (value !== null) return value.trim().toLowerCase() !== 'false';
  }
  return false;
}

const normalizeForEcho = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Drops `aria-label` when it repeats user-entered content from an editable control (e.g. a search
 * box or rich-text editor mirroring its own value into `aria-label`). Never stores the value.
 */
function echoesValue(element: Element, rawAriaLabel: string): boolean {
  let rawValue: string | undefined;
  const tag = element.localName;
  if (tag === 'input') {
    const type = element.getAttribute('type')?.trim().toLowerCase() ?? '';
    if (!NON_TEXT_INPUT_TYPES.has(type)) rawValue = (element as HTMLInputElement).value;
  } else if (tag === 'textarea') {
    rawValue = (element as HTMLTextAreaElement).value;
  } else if (isEditableRichText(element)) {
    rawValue = element.textContent ?? '';
  }
  if (rawValue === undefined) return false;
  const normalizedValue = normalizeForEcho(rawValue);
  if (normalizedValue.length < 3) return false;
  const normalizedLabel = normalizeForEcho(rawAriaLabel);
  return normalizedLabel === normalizedValue || normalizedLabel.includes(normalizedValue);
}

export function readInteractiveState(element: Element): InteractiveState | undefined {
  const state: InteractiveState = {};
  const tag = element.localName;
  const ariaBool = (name: string): boolean | undefined => {
    const value = element.getAttribute(name)?.trim().toLowerCase();
    if (value === 'true') return true;
    if (value === 'false') return false;
    return undefined;
  };
  const ariaTri = (name: string): boolean | 'mixed' | undefined => {
    const value = element.getAttribute(name)?.trim().toLowerCase();
    if (value === 'true') return true;
    if (value === 'false') return false;
    if (value === 'mixed') return 'mixed';
    return undefined;
  };

  const nativeDisabled =
    DISABLEABLE_TAGS.has(tag) && Boolean((element as HTMLButtonElement).disabled);
  if (nativeDisabled || element.hasAttribute('disabled') || ariaBool('aria-disabled') === true) {
    state.disabled = true;
  }

  if (tag === 'input') {
    const type = element.getAttribute('type')?.trim().toLowerCase();
    if (type === 'checkbox' || type === 'radio') {
      const input = element as HTMLInputElement;
      if (type === 'checkbox' && (input.indeterminate || ariaTri('aria-checked') === 'mixed')) {
        state.checked = 'mixed';
      } else {
        state.checked = Boolean(input.checked);
      }
    }
  } else {
    const checked = ariaTri('aria-checked');
    if (checked !== undefined) state.checked = checked;
  }

  const expanded = ariaBool('aria-expanded');
  if (expanded !== undefined) state.expanded = expanded;
  else if (tag === 'details') state.expanded = element.hasAttribute('open');

  const selected = ariaBool('aria-selected');
  if (selected !== undefined) state.selected = selected;
  else if (tag === 'option') state.selected = Boolean((element as HTMLOptionElement).selected);

  const pressed = ariaTri('aria-pressed');
  if (pressed !== undefined) state.pressed = pressed;

  const ariaInvalid = element.getAttribute('aria-invalid')?.trim().toLowerCase();
  if (ariaInvalid && ariaInvalid !== 'false') state.invalid = true;

  if (element.hasAttribute('required') || ariaBool('aria-required') === true) {
    state.required = true;
  }

  if (element.hasAttribute('readonly') || ariaBool('aria-readonly') === true) {
    state.readonly = true;
  }

  return Object.keys(state).length > 0 ? state : undefined;
}

export function isPrivate(element: Element): boolean {
  for (let e: Element | undefined = element; e; e = composedParent(e)?.element) {
    if (isPrivateElement(e)) return true;
  }
  return false;
}

/**
 * Reads elements during one synchronous pass. Create a new one for every pass, because computed
 * styles are cached.
 */
export class ElementReader {
  readonly #styles = new Map<Element, StyleFacts>();
  readonly #concealed = new Map<Element, boolean>();

  style(element: Element): StyleFacts {
    let facts = this.#styles.get(element);
    if (!facts) {
      const css = getComputedStyle(element);
      const contents = css.display === 'contents';
      const isPlainInline = css.display === 'inline' && !REPLACED.has(element.localName);
      facts = {
        rendered: css.display !== 'none',
        visible: css.visibility !== 'hidden' && css.visibility !== 'collapse',
        // None of these applies to an element without a box.
        concealed:
          !contents &&
          ((css.opacity !== '' && Number(css.opacity) === 0) ||
            isFilteredOut(css) ||
            isEmptyClipPath(css) ||
            isEmptyClip(css) ||
            (!isPlainInline && isCollapsed(css))),
        skipsContent:
          !contents &&
          !isPlainInline &&
          css.getPropertyValue('content-visibility') === 'hidden',
        glyphless: isGlyphless(css, () => hasTextWindow(element)),
        hittable: css.pointerEvents !== 'none',
        inline: css.display.startsWith('inline') || css.display === 'contents',
        clips: css.overflowX !== '' && css.overflowX !== 'visible',
        contents,
        moved: css.position === 'absolute' || css.position === 'fixed',
        indent: Number.parseFloat(css.getPropertyValue('text-indent')) || 0,
      };
      this.#styles.set(element, facts);
    }
    return facts;
  }

  /** Has a box, and neither `display`, `visibility` nor `opacity` hides it. */
  hasVisibleBox(element: Element, rect: Rect = rectOf(element)): boolean {
    return rect.w > 0 && rect.h > 0 && this.#passesVisibility(element);
  }

  /** Has a box and is not hidden by itself or by any ancestor. */
  isShown(element: Element, rect: Rect = rectOf(element)): boolean {
    return this.hasVisibleBox(element, rect) && !this.#isConcealed(element);
  }

  /** Like `isShown` for parts of an svg, where a straight line has a box without height. */
  isVisible(element: Element): boolean {
    return this.#passesVisibility(element) && !this.#isConcealed(element);
  }

  hasFill(element: Element): boolean {
    return hasFill(getComputedStyle(element));
  }

  #passesVisibility(element: Element): boolean {
    return element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  }

  #isConcealed(element: Element): boolean {
    let concealed = this.#concealed.get(element);
    if (concealed === undefined) {
      const parent = flatParent(element);
      concealed =
        this.style(element).concealed || (parent !== null && this.#isConcealed(parent));
      this.#concealed.set(element, concealed);
    }
    return concealed;
  }

  /** Typical "screen reader only" styling: a clipped box of one pixel, or one off the page. */
  #isVisuallyHidden(element: Element): boolean {
    const { clips, moved } = this.style(element);
    if (!clips && !moved) return false;
    const rect = rectOf(element);
    if (clips && (rect.w <= 1 || rect.h <= 1)) return true;
    return moved && rect.w > 0 && rect.h > 0 && isOffPage(rect, element.ownerDocument);
  }

  /** `text-indent` moves the text away while the box stays. */
  #isIndentedAway(text: Node, parent: Element): boolean {
    if (this.style(parent).indent === 0) return false;
    const rect = rectOf(rangeOf(text));
    if (!(rect.w > 0 && rect.h > 0)) return false;
    if (isOffPage(rect, parent.ownerDocument)) return true;
    const box = rectOf(parent);
    const isBeside = rect.x >= box.x + box.w || rect.x + rect.w <= box.x;
    return this.style(parent).clips && isBeside;
  }

  #hasOwnText(element: Element): boolean {
    const { visible, glyphless, skipsContent } = this.style(element);
    if (!visible || glyphless || skipsContent) return false;
    return [...element.childNodes].some((n) => n.nodeType === 3 && /\S/.test(n.nodeValue ?? ''));
  }

  /** What the element itself can paint, wherever that is. Undefined for a mere container. */
  paintKind(element: Element): PaintKind | undefined {
    const css = getComputedStyle(element);
    if (hasFill(css)) return 'box';
    if (element.localName === 'svg') return 'content';
    if (REPLACED.has(element.localName)) return 'box';
    const somewhere =
      borderWidths(css).some((width) => width > 0) ||
      this.#hasOwnText(element) ||
      hasPaintedPseudo(element) ||
      hidesContent(element);
    return somewhere ? 'content' : undefined;
  }

  /**
   * What the element itself paints at a point where hit testing found it. `front` is its text and
   * pseudo-elements, `box` everything behind its children.
   */
  paintAt(element: Element, point: Point, part: 'all' | 'front' | 'box' = 'all'): Paint {
    const css = getComputedStyle(element);
    const rect = rectOf(element);
    const isInside = rectContains(rect, point, PAINT_SLACK);
    if (part !== 'front' && isInside) {
      if (REPLACED.has(element.localName) || hasFill(css)) return 'solid';
      const [top, right, bottom, left] = borderWidths(css);
      const isOnBorder =
        (top > 0 && point.y <= rect.y + top + PAINT_SLACK) ||
        (bottom > 0 && point.y >= rect.y + rect.h - bottom - PAINT_SLACK) ||
        (left > 0 && point.x <= rect.x + left + PAINT_SLACK) ||
        (right > 0 && point.x >= rect.x + rect.w - right - PAINT_SLACK);
      if (isOnBorder) return 'solid';
    }
    if (part === 'box') return null;
    if (this.#hasOwnText(element)) {
      const texts = [...element.childNodes].filter((n) => n.nodeType === 3).map(rangeOf);
      const isAt = (r: DOMRect) =>
        rectContains({ x: r.x, y: r.y, w: r.width, h: r.height }, point, PAINT_SLACK);
      if (texts.some((range) => [...range.getClientRects()].some(isAt))) return 'solid';
      // Between two lines, where the reader still sees one block of text.
      if (texts.some((range) => isAt(range.getBoundingClientRect()))) return 'unsure';
    }
    // Outside its box the element answers for a `::backdrop` or for content nobody can look into.
    return !isInside || hasPaintedPseudo(element) || hidesContent(element) ? 'unsure' : null;
  }

  /** Collects raw visible text up to `RAW_TEXT_LIMIT` so callers can redact before truncating. */
  #visibleText(root: Element, options: { ownOnly: boolean }): { text: string; complete: boolean } {
    if (isEditableRichText(root)) return { text: '', complete: true };
    let text = '';
    let budget = TEXT_NODE_BUDGET;
    let hitLimit = false;
    const append = (part: string) => {
      const collapsed = part.replace(/\s+/g, ' ');
      const next = text === '' || text.endsWith(' ') ? collapsed.trimStart() : collapsed;
      if (next === '') return;
      const remaining = RAW_TEXT_LIMIT + 1 - text.length;
      if (remaining <= 0) {
        hitLimit = true;
        return;
      }
      if (next.length > remaining) {
        text += next.slice(0, remaining);
        hitLimit = true;
      } else {
        text += next;
      }
    };
    const walk = (element: Element) => {
      if (NO_TEXT.has(element.localName) || isContentEditableElement(element)) return;
      const style = this.style(element);
      if (!style.rendered || style.concealed || isPrivateElement(element)) return;
      if (this.#isVisuallyHidden(element)) return;
      if (!style.inline) append(' ');
      const isClosed = element.localName === 'details' && !element.hasAttribute('open');
      const summary = isClosed
        ? [...element.children].filter((e) => e.localName === 'summary').slice(0, 1)
        : undefined;
      for (const child of style.skipsContent ? [] : (summary ?? renderedChildren(element))) {
        if (text.length > RAW_TEXT_LIMIT || budget-- <= 0) {
          hitLimit = true;
          break;
        }
        if (child.nodeType === 3) {
          const isSeen = style.visible && !style.glyphless && !this.#isIndentedAway(child, element);
          if (isSeen) append(child.nodeValue ?? '');
        } else if (isElement(child) && !options.ownOnly) walk(child);
      }
      if (!style.inline) append(' ');
    };
    walk(root);
    text = text.trimEnd();
    if (text.length > RAW_TEXT_LIMIT) {
      text = shorten(text, RAW_TEXT_LIMIT);
      hitLimit = true;
    }
    return { text, complete: !hitLimit && budget >= 0 };
  }

  facts(element: Element): ElementFacts {
    const attribute = (name: string) => {
      const value = element.getAttribute(name)?.trim();
      return value ? shorten(value, MAX_ATTRIBUTE) : undefined;
    };
    const id = attribute('id');
    const testId = TEST_ID_ATTRIBUTES.map(attribute).find((value) => value !== undefined);
    const role = attribute('role');
    const base = { ...(id && { id }), ...(testId && { testId }), ...(role && { role }) };
    if (isPrivate(element)) return { ...base, text: '', fingerprint: '', isPrivate: true };

    const rawAria = element.getAttribute('aria-label')?.trim();
    let ariaLabel: string | undefined;
    if (rawAria && !echoesValue(element, rawAria)) {
      const redactedAria = redactText(shorten(rawAria, RAW_TEXT_LIMIT));
      if (redactedAria) ariaLabel = shorten(redactedAria, MAX_ATTRIBUTE);
    }

    const { text: rawText, complete } = this.#visibleText(element, { ownOnly: false });
    const redactedText = rawText ? redactText(rawText) : '';
    const textTruncated = redactedText.length > MAX_TEXT || !complete;
    const text = shorten(redactedText, MAX_TEXT);
    const fingerprint = !textTruncated
      ? text
      : shorten(redactText(this.#visibleText(element, { ownOnly: true }).text), MAX_TEXT);
    const interactiveState = readInteractiveState(element);
    return {
      ...base,
      ...(ariaLabel && { ariaLabel }),
      text,
      ...(textTruncated && { textTruncated: true as const }),
      ...(interactiveState && { interactiveState }),
      fingerprint,
    };
  }
}

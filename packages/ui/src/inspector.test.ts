import type { AnnotationItem, AnnotationSession } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInspectorPopover } from './inspector.js';
import { stringsFor } from './strings.js';

function makeSession(items: AnnotationItem[]): AnnotationSession {
  return {
    id: 'session-1',
    scopeKey: 'https://example.com/',
    revision: 1,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    frames: [
      {
        id: 'frame-1',
        surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 },
        asset: { kind: 'blob', blob: new Blob(['png'], { type: 'image/png' }), mime: 'image/png', source: 'original-media' },
        redactionMasks: [],
      },
    ],
    items,
    assets: {},
  };
}

function makeRichArrowItem(): AnnotationItem {
  return {
    id: 'item-1',
    frameId: 'frame-1',
    seq: 1,
    shape: { kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 80, y: 60 }, bend: 12 },
    comment: 'Move button over here',
    createdAt: 1_700_000_001_000,
    revision: 1,
    enrichment: {
      dom: {
        status: 'matched',
        capturedAt: 1_700_000_000_500,
        matches: [
          {
            tagName: 'BUTTON',
            cssSelector: 'button.submit-cta',
            confidence: 'high',
            testId: 'checkout-submit',
            role: 'button',
            ariaLabel: 'Submit order',
            interactiveState: { disabled: true, expanded: false, pressed: 'mixed' },
            computedStyles: { display: 'inline-flex', color: 'rgb(255, 255, 255)' },
            source: {
              framework: 'react',
              relativeFilePath: 'src/components/CheckoutButton.tsx',
              line: 42,
              column: 9,
              componentStack: ['App', 'CheckoutForm', 'CheckoutButton'],
              propKeys: ['variant', 'size', 'onClick'],
              safeProps: { variant: 'primary', size: 'lg' },
            },
          },
        ],
      },
      toDom: {
        status: 'matched',
        capturedAt: 1_700_000_000_500,
        matches: [
          {
            tagName: 'FOOTER',
            cssSelector: 'footer.actions-bar',
            confidence: 'low',
            testId: 'checkout-footer',
          },
        ],
      },
      extras: {
        'console-errors': {
          entries: [
            { level: 'error', message: 'TypeError: Cannot read properties of null', at: 1_700_000_000_800, source: 'checkout.js:12' },
            { level: 'warn', message: 'Deprecated prop passed', at: 1_700_000_000_900 },
          ],
        },
        'failed-requests': {
          entries: [
            { method: 'POST', url: 'https://api.example.com/v1/order', status: 500, at: 1_700_000_000_700 },
            { method: 'GET', url: 'https://api.example.com/v1/cart', status: 0, at: 1_700_000_000_750 },
          ],
        },
      },
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('createInspectorPopover', () => {
  it('renders clean empty state when no item or no enrichment details exist', () => {
    const life = new AbortController();
    const popover = createInspectorPopover({
      session: makeSession([]),
      selectedId: null,
      strings: stringsFor('en'),
      signal: life.signal,
      onClose: vi.fn(),
    });
    expect(popover.el.textContent).toContain('No details captured');

    const bareItem: AnnotationItem = {
      id: 'bare-1',
      frameId: 'frame-1',
      seq: 1,
      shape: { kind: 'pin', pointPct: { x: 50, y: 50 } },
      comment: 'Check spacing',
      createdAt: 1_700_000_001_000,
      revision: 1,
      enrichment: {},
    };
    popover.update({ session: makeSession([bareItem]), selectedId: 'bare-1' });
    expect(popover.el.textContent).toContain('#1');
    expect(popover.el.textContent).toContain('No details captured');

    life.abort();
  });

  it('renders per-item dom, arrow toDom, source/props/styles, and diagnostics with copy chips', async () => {
    const life = new AbortController();
    const onCopy = vi.fn(async (_text: string) => undefined);
    const onClose = vi.fn();

    const popover = createInspectorPopover({
      session: makeSession([makeRichArrowItem()]),
      selectedId: 'item-1',
      strings: stringsFor('en'),
      signal: life.signal,
      onClose,
      onCopy,
    });
    document.body.append(popover.el);

    const content = popover.el.textContent ?? '';
    expect(content).toContain('Dev info');
    expect(content).toContain('Target');
    expect(content).toContain('Destination');
    expect(content).toContain('High match');
    expect(content).toContain('Low match');
    expect(content).toContain('button.submit-cta');
    expect(content).toContain('footer.actions-bar');
    expect(content).toContain('checkout-submit');
    expect(content).toContain('role=button · aria-label=Submit order');
    expect(content).toContain('disabled');
    expect(content).toContain('expanded=false');
    expect(content).toContain('pressed=mixed');
    expect(content).toContain('react: App › CheckoutForm › CheckoutButton');
    expect(content).toContain('src/components/CheckoutButton.tsx:42:9');
    expect(content).toContain('variant=primary');
    expect(content).toContain('size=lg');
    expect(content).toContain('onClick');
    expect(content).toContain('display: inline-flex');
    expect(content).toContain('Console errors');
    expect(content).toContain('TypeError: Cannot read properties of null');
    expect(content).toContain('Failed requests');
    expect(content).toContain('POST https://api.example.com/v1/order');
    expect(content).toContain('500');
    expect(content).toContain('ERR');

    // Clicking a copy chip copies the exact value and displays transient Copied feedback.
    const selectorCopy = popover.el.querySelector<HTMLButtonElement>(
      'button[data-copy-value="button.submit-cta"]',
    )!;
    expect(selectorCopy).not.toBeNull();
    selectorCopy.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(onCopy).toHaveBeenCalledWith('button.submit-cta');
    expect(selectorCopy.textContent).toBe('Copied');
    expect(selectorCopy.hasAttribute('data-copied')).toBe(true);

    vi.advanceTimersByTime(1500);
    expect(selectorCopy.textContent).toBe('Copy');
    expect(selectorCopy.hasAttribute('data-copied')).toBe(false);

    // Escape closes the popover.
    popover.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);

    life.abort();
  });

  it('renders non-matched dom statuses and Chinese labels cleanly', () => {
    const life = new AbortController();
    const item: AnnotationItem = {
      id: 'item-2',
      frameId: 'frame-1',
      seq: 2,
      shape: { kind: 'arrow', fromPct: { x: 10, y: 10 }, toPct: { x: 50, y: 50 } },
      comment: 'Iframe issue',
      createdAt: 1_700_000_001_000,
      revision: 1,
      enrichment: {
        dom: { status: 'cross_origin_iframe', iframeHost: 'embed.example.org' },
        toDom: { status: 'detached', fallbackTag: 'div', fallbackSelector: 'div.modal' },
      },
    };
    const popover = createInspectorPopover({
      session: makeSession([item]),
      selectedId: 'item-2',
      strings: stringsFor('zh'),
      signal: life.signal,
      onClose: vi.fn(),
    });
    const text = popover.el.textContent ?? '';
    expect(text).toContain('开发信息');
    expect(text).toContain('目标元素');
    expect(text).toContain('指向元素');
    expect(text).toContain('位于跨域内嵌框架中 (embed.example.org)');
    expect(text).toContain('div.modal');

    life.abort();
  });
});

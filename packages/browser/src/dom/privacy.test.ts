// @vitest-environment happy-dom
import { assertBBoxPct, assertEnrichment } from '@ua/core';
import type { ArrowShape, DomEnrichment, DomMatch } from '@ua/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { $, attachShadow, installLayout, render } from '../../test/dom-fixture.js';
import { isGeneratedId } from './describe.js';
import { isPrivateElement, isSensitiveField } from './privacy-predicates.js';
import { ElementReader, readInteractiveState } from './reader.js';
import { resolveArrowEnds, resolveDomAt } from './resolve.js';
import { prepareDomSnapshot } from './snapshot.js';

const pin = (x: number, y: number) => ({
  kind: 'pin' as const,
  pointPct: { x: x / 10, y: y / 5 },
});

function matchOf(result: DomEnrichment): DomMatch {
  assertEnrichment({ dom: result });
  expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  if (result.status !== 'matched') throw new Error(`expected matched, got ${result.status}`);
  return result.matches[0]!;
}

beforeEach(installLayout);
afterEach(() => vi.restoreAllMocks());

describe('privacy predicates', () => {
  it('classifies sensitive form fields, private markers, and ordinary elements from markup', () => {
    const sensitiveCases = [
      '<input type="password">',
      '<input type="text" autocomplete="current-password">',
      '<input type="text" autocomplete="new-password">',
      '<input autocomplete="cc-number">',
      '<input name="cardNumber">',
      '<input inputmode="numeric" maxlength="16">',
    ];
    for (const html of sensitiveCases) {
      render(html);
      const el = document.body.firstElementChild!;
      expect(isSensitiveField(el), html).toBe(true);
      expect(isPrivateElement(el), html).toBe(true);
    }

    const privateOnlyCases = [
      '<div data-private>secret</div>',
      '<div data-sensitive>secret</div>',
      '<span class="label rr-mask">secret</span>',
    ];
    for (const html of privateOnlyCases) {
      render(html);
      const el = document.body.firstElementChild!;
      expect(isSensitiveField(el), html).toBe(false);
      expect(isPrivateElement(el), html).toBe(true);
    }

    render('<input type="email" autocomplete="email"><div>Public</div>');
    expect(isSensitiveField($('input'))).toBe(false);
    expect(isPrivateElement($('input'))).toBe(false);
    expect(isPrivateElement($('div'))).toBe(false);
  });

  it('never reads .value on inputs during isSensitiveField, isPrivateElement, or prepareDomSnapshot', () => {
    render(`
      <input id="pw" type="password" aria-label="Secret password" data-rect="0,0,100,40">
      <input id="card" name="cardNumber" aria-label="Card number" data-rect="0,50,100,40">
      <input id="cc" type="text" autocomplete="cc-number" data-rect="0,100,100,40">
      <input id="num" inputmode="numeric" maxlength="16" data-rect="0,150,100,40">
      <input id="priv" type="text" data-private aria-label="Private" data-rect="0,200,100,40">
      <input id="plain" type="text" name="username" data-rect="0,250,100,40">
    `);
    const valueGetter = vi.fn(() => {
      throw new Error('value read');
    });
    const inputs = [...document.querySelectorAll('input')];
    for (const input of inputs) {
      Object.defineProperty(input, 'value', { get: valueGetter, configurable: true });
    }

    for (const input of inputs) {
      const expectSensitive = !['priv', 'plain'].includes(input.id);
      const expectPrivate = input.id !== 'plain';
      expect(isSensitiveField(input), input.id).toBe(expectSensitive);
      expect(isPrivateElement(input), input.id).toBe(expectPrivate);
    }

    const { sensitiveRects } = prepareDomSnapshot();
    expect(sensitiveRects).toHaveLength(5);
    expect(valueGetter).not.toHaveBeenCalled();
  });
});

describe('privacy markers and contenteditable', () => {
  it('masks [data-sensitive] and .rr-mask areas in sensitiveRects', () => {
    render(`
      <div data-sensitive data-rect="100,50,200,100">SSN</div>
      <div class="box rr-mask" data-rect="400,50,100,50">Balance</div>
    `);
    const { sensitiveRects } = prepareDomSnapshot();
    for (const rect of sensitiveRects) assertBBoxPct(rect);
    expect(sensitiveRects).toEqual([
      { x: 10, y: 10, w: 20, h: 20 },
      { x: 40, y: 10, w: 10, h: 10 },
    ]);
  });

  it('never leaks private content from [data-sensitive], .rr-mask, or password inputs', async () => {
    const cases = [
      '<div data-sensitive data-rect="0,0,400,200"><p id="secret-id" data-testid="secret-tid" role="textbox" aria-label="Secret" aria-expanded="true" class="secret" data-rect="0,0,400,200">Top Secret</p></div>',
      '<div class="rr-mask" data-rect="0,0,400,200"><p id="secret-id" data-testid="secret-tid" role="textbox" aria-label="Secret" aria-expanded="true" class="secret" data-rect="0,0,400,200">Top Secret</p></div>',
      '<input type="password" id="secret-id" data-testid="secret-tid" role="textbox" aria-label="Secret password" required class="secret" data-rect="0,0,400,200">',
    ];
    for (const html of cases) {
      render(html);
      const target = document.querySelector('p, input')!;
      expect(new ElementReader().facts(target), html).toEqual({
        text: '',
        fingerprint: '',
        isPrivate: true,
      });
      const match = matchOf(await resolveDomAt(pin(10, 10), prepareDomSnapshot()));
      expect(JSON.stringify(match).toLowerCase(), html).not.toContain('secret');
      expect(match.textSnippet, html).toBeUndefined();
      expect(match.ariaLabel, html).toBeUndefined();
      expect(match.testId, html).toBeUndefined();
      expect(match.role, html).toBeUndefined();
      expect(match.interactiveState, html).toBeUndefined();
    }
  });

  it('skips [data-sensitive] and .rr-mask children inside visible container text', async () => {
    render(`<div data-rect="0,0,400,200">Visible <span data-sensitive>SSN-999</span> and <b class="rr-mask">Card</b> end</div>`);
    const match = matchOf(await resolveDomAt(pin(10, 10), prepareDomSnapshot()));
    expect(match.textSnippet).toBe('Visible and end');
  });

  it('skips text inside [contenteditable] unless set to "false"', async () => {
    render(`
      <div id="ed1" contenteditable data-rect="0,0,200,50">Typed draft</div>
      <div id="ed2" contenteditable="true" data-rect="0,60,200,50"><p data-rect="0,60,200,50">Inner draft</p></div>
      <div id="ed3" contenteditable="false" data-rect="0,120,200,50">Static text</div>
      <div id="wrap" data-rect="0,180,200,50">Before <span contenteditable="plaintext-only">User note</span> after</div>
    `);
    const snapshot = prepareDomSnapshot();
    expect(matchOf(await resolveDomAt(pin(10, 10), snapshot)).textSnippet).toBeUndefined();
    expect(matchOf(await resolveDomAt(pin(10, 70), snapshot)).textSnippet).toBeUndefined();
    expect(matchOf(await resolveDomAt(pin(10, 130), snapshot)).textSnippet).toBe('Static text');
    expect(matchOf(await resolveDomAt(pin(10, 190), snapshot)).textSnippet).toBe('Before after');
  });

  it('detects private ancestors across shadow boundaries', () => {
    render('<x-vault data-sensitive data-rect="0,0,200,50"></x-vault>');
    const shadow = attachShadow(
      $('x-vault'),
      '<p id="vault-secret" data-testid="vault-tid" role="status" data-rect="0,0,200,50">Hidden token</p>',
    );
    expect(new ElementReader().facts($('p', shadow))).toEqual({
      text: '',
      fingerprint: '',
      isPrivate: true,
    });
  });
});

describe('redact-before-truncate and echoesValue', () => {
  it('redacts a secret token crossing the 120-character boundary before truncating', async () => {
    const prefix = 'a'.repeat(110);
    const secret = ['sk', 'live', '1234567890abcdef1234567890'].join('_');
    render(`<p data-rect="0,0,500,100">${prefix} ${secret}</p>`);
    const match = matchOf(await resolveDomAt(pin(10, 10), prepareDomSnapshot()));
    expect(match.textSnippet).toBe(`${prefix} REDACTED`);
    expect(match.textSnippet).not.toContain('sk_live');
    expect(match.textTruncated).toBeUndefined();
  });

  it('sets textTruncated when redacted text still exceeds 120 characters or raw text exceeds 512', async () => {
    const prefix = 'a'.repeat(100);
    const secret = ['sk', 'live', '1234567890abcdef1234567890'].join('_');
    render(`<p data-rect="0,0,500,100">${prefix} ${secret} ${'b'.repeat(40)}</p>`);
    const match = matchOf(await resolveDomAt(pin(10, 10), prepareDomSnapshot()));
    expect(match.textSnippet).toHaveLength(120);
    expect(match.textSnippet).toContain('REDACTED');
    expect(match.textSnippet).not.toContain('sk_live');
    expect(match.textTruncated).toBe(true);

    // Exceeds RAW_TEXT_LIMIT (512) even though redacting shrinks each token dramatically.
    const manyTokens = `${secret} `.repeat(20);
    render(`<p data-rect="0,0,500,100">${manyTokens}</p>`);
    const overRaw = matchOf(await resolveDomAt(pin(10, 10), prepareDomSnapshot()));
    expect(overRaw.textSnippet).not.toContain('sk_live');
    expect(overRaw.textTruncated).toBe(true);
  });

  it('redacts aria-label before truncating at 120 characters', async () => {
    const prefix = 'a'.repeat(108);
    const secret = ['sk', 'live', '1234567890abcdef1234567890'].join('_');
    render(`<button aria-label="${prefix} ${secret}" data-rect="0,0,200,50">Go</button>`);
    const match = matchOf(await resolveDomAt(pin(10, 10), prepareDomSnapshot()));
    expect(match.ariaLabel).toBe(`${prefix} REDACTED`);
    expect(match.ariaLabel).not.toContain('sk_live');
  });

  it('drops aria-label when it echoes an input, textarea, or contenteditable value (>= 3 chars)', async () => {
    render(`
      <input id="i1" type="text" value="Quarterly Report" aria-label="Search:  quarterly   report " data-rect="0,0,200,40">
      <input id="i2" type="text" value="ab" aria-label="About section" data-rect="0,50,200,40">
      <input id="i3" type="text" value="hello world" aria-label="Search query" data-rect="0,100,200,40">
      <input id="i4" type="checkbox" value="subscribe" aria-label="Subscribe to alerts" data-rect="0,150,200,40">
      <textarea id="t1" aria-label="Private memo text" data-rect="0,200,200,40">Private memo text</textarea>
      <div id="c1" contenteditable="true" aria-label="Draft reply here" data-rect="0,250,200,40">Draft reply here</div>
    `);
    const snapshot = prepareDomSnapshot();
    expect(matchOf(await resolveDomAt(pin(10, 10), snapshot)).ariaLabel).toBeUndefined();
    expect(matchOf(await resolveDomAt(pin(10, 60), snapshot)).ariaLabel).toBe('About section');
    expect(matchOf(await resolveDomAt(pin(10, 110), snapshot)).ariaLabel).toBe('Search query');
    expect(matchOf(await resolveDomAt(pin(10, 160), snapshot)).ariaLabel).toBe('Subscribe to alerts');
    expect(matchOf(await resolveDomAt(pin(10, 210), snapshot)).ariaLabel).toBeUndefined();
    expect(matchOf(await resolveDomAt(pin(10, 260), snapshot)).ariaLabel).toBeUndefined();
  });
});

describe('generated-ID filtering', () => {
  it('filters framework-generated, UUID, hex, random-suffix, and empty IDs', () => {
    const generated = [
      ':r0:',
      ':r1a:',
      ':R2:',
      '«r0»',
      '«R12»',
      'radix-:r1:',
      'radix-menu',
      'mui-123',
      'mui-p-45',
      'headlessui-menu-button-1',
      'rc_select_0',
      'rc-tabs-0-tab-1',
      '550e8400-e29b-41d4-a716-446655440000',
      'btn-deadbeef',
      'panel-a1b2c3',
      'item-123456',
      '',
    ];
    for (const id of generated) {
      expect(isGeneratedId(id), JSON.stringify(id)).toBe(true);
    }
  });

  it('keeps semantic IDs', () => {
    const semantic = ['menu', 'save', 'checkout-button', 'user-profile', 'step-2', 'nav_bar', 'tab-1'];
    for (const id of semantic) {
      expect(isGeneratedId(id), JSON.stringify(id)).toBe(false);
    }
  });

  it('skips generated IDs in live and recorded selectors while keeping semantic IDs', async () => {
    render(`
      <button id=":r0:" data-rect="0,0,100,40">React</button>
      <button id="radix-menu" data-rect="0,50,100,40">Radix</button>
      <button id="mui-12" data-rect="0,100,100,40">MUI</button>
      <button id="headlessui-dialog-1" data-rect="0,150,100,40">Headless</button>
      <button id="rc_select_0" data-rect="0,200,100,40">Antd</button>
      <button id="550e8400-e29b-41d4-a716-446655440000" data-rect="0,250,100,40">UUID</button>
      <button id="checkout-button" data-rect="0,300,100,40">Checkout</button>
    `);
    const snapshot = prepareDomSnapshot();
    const ys = [10, 60, 110, 160, 210, 260];
    for (const y of ys) {
      const match = matchOf(await resolveDomAt(pin(10, y), snapshot));
      expect(match.cssSelector).not.toContain('#');
      expect(document.querySelector(match.cssSelector)?.textContent).toBe(match.textSnippet);
    }
    const semantic = matchOf(await resolveDomAt(pin(10, 310), snapshot));
    expect(semantic.cssSelector).toBe('#checkout-button');

    // Also skips generated IDs in recorded fallback selector after removal.
    document.querySelector('button')!.remove();
    const recorded = matchOf(await resolveDomAt(pin(10, 10), snapshot));
    expect(recorded.cssSelector).not.toContain('#');
  });
});

describe('interactiveState and textTruncated on DomMatch', () => {
  it('reads all supported interactive state flags and omits when empty', () => {
    render(`
      <p id="plain">Plain</p>
      <button id="btn" disabled aria-expanded="true" aria-pressed="mixed">Toggle</button>
      <input id="cb" type="checkbox" checked required>
      <input id="cb-mixed" type="checkbox">
      <div id="tab" role="tab" aria-selected="true" aria-disabled="true">Tab 1</div>
      <input id="ro" type="text" readonly aria-invalid="true">
      <details id="det"><summary>More</summary>Body</details>
    `);
    ($('input#cb-mixed') as HTMLInputElement).indeterminate = true;

    expect(readInteractiveState($('#plain'))).toBeUndefined();
    expect(readInteractiveState($('#btn'))).toEqual({
      disabled: true,
      expanded: true,
      pressed: 'mixed',
    });
    expect(readInteractiveState($('#cb'))).toEqual({ checked: true, required: true });
    expect(readInteractiveState($('#cb-mixed'))).toEqual({ checked: 'mixed' });
    expect(readInteractiveState($('#tab'))).toEqual({ selected: true, disabled: true });
    expect(readInteractiveState($('#ro'))).toEqual({ readonly: true, invalid: true });
    expect(readInteractiveState($('#det'))).toEqual({ expanded: false });
  });

  it('populates interactiveState and textTruncated on live and recorded DomMatch', async () => {
    const longLabel = 'word '.repeat(30).trim();
    render(`
      <button aria-expanded="false" aria-pressed="true" data-rect="0,0,300,50">${longLabel}</button>
    `);
    const snapshot = prepareDomSnapshot();
    const live = matchOf(await resolveDomAt(pin(10, 10), snapshot));
    expect(live.textTruncated).toBe(true);
    expect(live.interactiveState).toEqual({ expanded: false, pressed: true });

    $('button').remove();
    const recorded = matchOf(await resolveDomAt(pin(10, 10), snapshot));
    expect(recorded.textTruncated).toBe(true);
    expect(recorded.interactiveState).toEqual({ expanded: false, pressed: true });
  });
});

describe('arrow DOM resolution', () => {
  const arrow: ArrowShape = {
    kind: 'arrow',
    fromPct: { x: 15, y: 25 }, // (150, 125)
    toPct: { x: 65, y: 65 }, // (650, 325)
    bend: 12,
  };

  beforeEach(() => {
    render(`
      <button id="start-btn" data-rect="100,100,100,50">Drag me</button>
      <section id="drop-zone" data-rect="600,300,200,80">Drop here</section>
    `);
  });

  it('samples fromPct in resolveDomAt and resolves both endpoints in resolveArrowEnds with a single overlay hide', async () => {
    const snapshot = prepareDomSnapshot();
    const startMatch = matchOf(await resolveDomAt(arrow, snapshot));
    expect(startMatch).toMatchObject({ tagName: 'button', cssSelector: '#start-btn', confidence: 'high' });

    const withOverlayHidden = vi.fn(<T>(fn: () => T) => fn());
    const locateSource = vi.fn((el: Element) => ({
      framework: 'react',
      componentStack: [el.id === 'start-btn' ? 'DragItem' : 'DropZone'],
    }));

    const { dom, toDom } = await resolveArrowEnds(arrow, snapshot, {
      withOverlayHidden,
      locateSource,
    });
    assertEnrichment({ dom, toDom });
    expect(withOverlayHidden).toHaveBeenCalledOnce();
    expect(matchOf(dom)).toMatchObject({
      tagName: 'button',
      cssSelector: '#start-btn',
      source: { framework: 'react', componentStack: ['DragItem'] },
    });
    expect(matchOf(toDom)).toMatchObject({
      tagName: 'section',
      cssSelector: '#drop-zone',
      source: { framework: 'react', componentStack: ['DropZone'] },
    });
  });

  it('rejects invalid arrow shapes and honors AbortSignal', async () => {
    const snapshot = prepareDomSnapshot();
    const badArrow: ArrowShape = { ...arrow, bend: 80 };
    await expect(resolveArrowEnds(badArrow, snapshot)).rejects.toThrow(/between -50 and 50/);
    const signal = AbortSignal.abort(new Error('stopped'));
    await expect(resolveArrowEnds(arrow, snapshot, { signal })).rejects.toThrow('stopped');
  });
});

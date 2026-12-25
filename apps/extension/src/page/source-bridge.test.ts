// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARK_TTL_MS, markForSource, pickSource, readMarkedSources } from './source-bridge.js';

const A = '0b8f8a52-6f0e-4d0e-9a43-0f1a2b3c4d5e';
const B = '1b8f8a52-6f0e-4d0e-9a43-0f1a2b3c4d5e';
const svelte = (file: string) => ({ __svelte_meta: { loc: { file } } });
const add = (file: string) =>
  Object.assign(document.body.appendChild(document.createElement('p')), svelte(file));

beforeEach(() => {
  document.body.innerHTML = '';
});
afterEach(() => vi.useRealTimers());

describe('source bridge', () => {
  it('reads exactly the marked element, also inside nested shadow roots', () => {
    const outer = add('src/Host.svelte').attachShadow({ mode: 'open' });
    const middle = outer.appendChild(document.createElement('div'));
    const inner = middle.attachShadow({ mode: 'open' }).appendChild(document.createElement('b'));
    Object.assign(inner, svelte('src/Inner.svelte'));
    markForSource(inner, A);
    expect(pickSource(readMarkedSources(document), A)).toMatchObject({ filePath: 'src/Inner.svelte' });
  });

  it('keeps overlapping lookups apart', () => {
    markForSource(add('src/A.svelte'), A);
    markForSource(add('src/B.svelte'), B);
    const result = readMarkedSources(document);
    expect(pickSource(result, A)).toMatchObject({ filePath: 'src/A.svelte' });
    expect(pickSource(result, B)).toMatchObject({ filePath: 'src/B.svelte' });
  });

  it('sends no event that a page could listen to or answer', () => {
    const element = add('src/A.svelte');
    const send = vi.spyOn(EventTarget.prototype, 'dispatchEvent');
    const listen = vi.spyOn(EventTarget.prototype, 'addEventListener');
    markForSource(element, A);
    readMarkedSources(document);
    expect(send).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('leaves no mark behind', () => {
    vi.useFakeTimers();
    const element = add('src/A.svelte');
    markForSource(element, A)();
    expect(element.attributes).toHaveLength(0);
    markForSource(element, B);
    vi.advanceTimersByTime(MARK_TTL_MS);
    expect(element.attributes).toHaveLength(0);
  });

  it.each([
    ['an object', { [A]: 1 }],
    ['broken text', '['],
    ['too much text', JSON.stringify([[A, 'x'.repeat(60_000)]])],
    ['another shape', '{"a":1}'],
    ['an unknown mark', JSON.stringify([[B, {}]])],
    ['a mark that a page has copied', JSON.stringify([[A, {}], [A, {}]])],
    ['nothing', undefined],
  ])('drops %s', (_name, result) => {
    expect(pickSource(result, A)).toBeUndefined();
  });
});

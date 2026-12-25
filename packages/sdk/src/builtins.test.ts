import { PLUGIN_CATALOG } from '@ua/plugins-builtin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addPin, button, layers, root } from '../test/layer.js';
import type { CreateAnnotatorOptions, SendResult } from './index.js';
import { annotate, createAnnotator } from './index.js';

/** Of another site, so the built-in capture keeps the link and reads no pixels. */
function photo(): HTMLImageElement {
  const image = new Image();
  image.src = 'https://a.example/x.png';
  for (const [name, value] of Object.entries({ complete: true, naturalWidth: 800, naturalHeight: 600 })) {
    Object.defineProperty(image, name, { value });
  }
  document.body.append(image);
  return image;
}

beforeEach(() => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
  document.elementFromPoint = () => null;
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function sent(options: CreateAnnotatorOptions): Promise<string> {
  const onSend = vi.fn((_result: SendResult) => undefined);
  const annotator = createAnnotator({ ...options, onSend });
  await annotator.open(photo());
  addPin();
  button('Send')!.click();
  await vi.waitFor(() => expect(button('Send now')?.disabled).toBe(false));
  button('Send now')!.click();
  await vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  await annotator.destroy();
  return onSend.mock.calls[0]![0].text;
}

describe('switching built-in plugins', () => {
  it('changes nothing without settings', async () => {
    for (const options of [{}, { builtins: {} }]) {
      const text = await sent(options);
      expect(text).toContain('## Environment');
      expect(text).toContain('"dom"');
    }
  });

  it('sends no environment when that plugin is off', async () => {
    const text = await sent({ builtins: { 'env-context': { enabled: false } } });
    expect(text).not.toContain('## Environment');
    expect(text).not.toContain('timeZone');
    expect(text).toContain('"dom"');
  });

  it('sends nothing about the element when that plugin is off', async () => {
    const text = await sent({ builtins: { 'dom-hybrid-enricher': { enabled: false } } });
    expect(text).not.toContain('"dom"');
    expect(text).toContain('## Environment');
  });

  it.each([
    ['an unknown id', { 'env-contxt': { enabled: false } }, '"env-contxt"'],
    ['the memory store, which is always there', { 'memory-only': { enabled: false } }, '"memory-only"'],
    ['a plugin that does not exist yet', { 'console-errors': { enabled: true } }, '"console-errors"'],
    ['a bad configuration', { 'webhook-multipart': { enabled: true } }, '"webhook-multipart"'],
  ])('refuses %s instead of ignoring it', async (_name, builtins, message) => {
    const options = { builtins } as CreateAnnotatorOptions;
    expect(() => createAnnotator(options)).toThrow(message);
    await expect(annotate(photo(), options)).rejects.toThrow(message);
  });

  it('names every plugin of the catalog that can be switched', () => {
    const known: Record<keyof NonNullable<CreateAnnotatorOptions['builtins']>, true> = {
      'media-element': true,
      'dom-hybrid-enricher': true,
      'env-context': true,
      'indexeddb-history': true,
      'image-edit-prompt': true,
      'ai-clipboard-som': true,
      'screenshot-export': true,
      'webhook-multipart': true,
    };
    const ids = PLUGIN_CATALOG.filter(
      ({ supports, status, required }) => supports.includes('sdk') && status === 'ready' && !required,
    ).map(({ id }) => id);
    expect(Object.keys(known).sort()).toEqual(ids.sort());
  });

  it('puts the numbered image and its text behind the main button without onSend', async () => {
    const annotator = createAnnotator();
    await annotator.open(photo());
    addPin();
    root().querySelector<HTMLButtonElement>('.capsule .btn.primary')!.click();
    await vi.waitFor(() => expect(root().querySelector('select')?.value).toBe('ai-clipboard-som'));
    await annotator.destroy();
  });

  it('keeps the main button working when the usual output is off', async () => {
    const annotator = createAnnotator({ builtins: { 'ai-clipboard-som': { enabled: false } } });
    await annotator.open(photo());
    addPin();
    expect(root().querySelector<HTMLButtonElement>('.capsule .btn.primary')!.disabled).toBe(false);
    await annotator.destroy();
  });
});

describe('history given in two ways', () => {
  const on = { 'indexeddb-history': { enabled: true } };
  const off = { 'indexeddb-history': { enabled: false } };
  it.each<[string, CreateAnnotatorOptions, boolean]>([
    ['history alone', { history: true }, true],
    ['builtins alone', { builtins: on }, true],
    ['builtins off wins', { history: true, builtins: off }, false],
    ['builtins on wins', { history: false, builtins: on }, true],
    ['no switch in builtins', { history: true, builtins: { 'indexeddb-history': {} } }, true],
  ])('%s', async (_name, options, stored) => {
    const open = vi.fn(() => {
      throw new Error('no database in this test');
    });
    vi.stubGlobal('indexedDB', { open });
    const annotator = createAnnotator(options);
    await annotator.open(photo());
    await annotator.destroy();
    expect(open.mock.calls.length > 0).toBe(stored);
    expect(layers()).toHaveLength(0);
  });
});

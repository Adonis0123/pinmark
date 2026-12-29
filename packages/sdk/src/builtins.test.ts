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
    [
      'snapdom without a runtime snapdom function',
      { 'page-screenshot-snapdom': { enabled: true } },
      '"page-screenshot-snapdom"',
    ],
    ['a bad configuration', { 'webhook-multipart': { enabled: true } }, '"webhook-multipart"'],
  ])('refuses %s instead of ignoring it', async (_name, builtins, message) => {
    const options = { builtins } as CreateAnnotatorOptions;
    expect(() => createAnnotator(options)).toThrow(message);
    await expect(annotate(photo(), options)).rejects.toThrow(message);
  });

  it('names every plugin of the catalog that can be switched', () => {
    const known: Record<keyof NonNullable<CreateAnnotatorOptions['builtins']>, true> = {
      'media-element': true,
      'page-screenshot-display-media': true,
      'page-screenshot-snapdom': true,
      'dom-hybrid-enricher': true,
      'env-context': true,
      'console-errors': true,
      'failed-requests': true,
      'indexeddb-history': true,
      'image-edit-prompt': true,
      'ai-clipboard-som': true,
      'screenshot-export': true,
      'json-export': true,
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

  it('keeps console-errors and failed-requests off by default and attaches them when opted in', async () => {
    const defaultText = await sent({});
    expect(defaultText).not.toContain('"console-errors"');
    expect(defaultText).not.toContain('"failed-requests"');

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes('api.example')) return new Response('boom', { status: 500 });
        throw new TypeError('Failed to fetch');
      }),
    );
    const onSend = vi.fn((_result: SendResult) => undefined);
    const annotator = createAnnotator({
      onSend,
      builtins: {
        'console-errors': { enabled: true },
        'failed-requests': { enabled: true },
      },
    });
    await annotator.open(photo());
    console.error('render-boom');
    await fetch('https://api.example/v1/items?token=s3cret');
    addPin();
    button('Send')!.click();
    await vi.waitFor(() => expect(button('Send now')?.disabled).toBe(false));
    button('Send now')!.click();
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const text = onSend.mock.calls[0]![0].text;
    expect(text).toContain('"console-errors"');
    expect(text).toContain('render-boom');
    expect(text).toContain('"failed-requests"');
    expect(text).toContain('https://api.example/v1/items');
    expect(text).not.toContain('s3cret');
    await annotator.destroy();
    errorSpy.mockRestore();
  });

  it('enables json-export by default and delivers redacted structured JSON', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async (text: string) => void copied.push(text)) },
    });
    const annotator = createAnnotator({ outputs: { send: 'json-export' } });
    await annotator.open(photo());
    addPin();
    root().querySelector<HTMLButtonElement>('.capsule .btn.primary')!.click();
    await vi.waitFor(() => expect(root().querySelector('.json-preview')).not.toBeNull());
    const confirmBtn = root().querySelector<HTMLButtonElement>('.preview footer .btn.primary')!;
    await vi.waitFor(() => expect(confirmBtn.disabled).toBe(false));
    confirmBtn.click();
    await vi.waitFor(() => expect(copied).toHaveLength(1));
    const parsed = JSON.parse(copied[0]!) as {
      version: number;
      annotations: Array<{ comment: string }>;
    };
    expect(parsed.version).toBe(1);
    expect(parsed.annotations[0]?.comment).toBe('hi');
    await annotator.destroy();

    const withoutJson = createAnnotator({ builtins: { 'json-export': { enabled: false } } });
    await withoutJson.open(photo());
    addPin();
    root().querySelector<HTMLButtonElement>('[aria-label="Export"]')!.click();
    expect(button('Copy JSON')).toBeUndefined();
    await withoutJson.destroy();
    Reflect.deleteProperty(navigator, 'clipboard');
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

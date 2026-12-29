import type { AnnotationFrame, AnnotationItem, AnnotationSession } from '@ua/core';
import { addItem, createSession } from '@ua/core';
import type * as Builtin from '@ua/plugins-builtin';
import type { BrowserSetupOptions, SessionStorePort } from '@ua/plugins-builtin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addPin, button, layers, root } from '../test/layer.js';
import type { CreateAnnotatorOptions, SendResult } from './index.js';
import { annotate, createAnnotator } from './index.js';

/** The database of the real built-in history. Everything else in this file is the real setup. */
const drafts = new Map<string, AnnotationSession>();
const history: AnnotationSession[] = [];
vi.mock('@ua/plugins-builtin', async (original) => {
  const real = await original<typeof Builtin>();
  const sessionStore: SessionStorePort = {
    saveDraft: async (session) => void drafts.set(session.scopeKey, session),
    loadDraft: async (scopeKey) => drafts.get(scopeKey) ?? null,
    clearDraft: async (scopeKey) => void drafts.delete(scopeKey),
    pushHistory: async (session) => void history.push(session),
    listHistory: async () => history,
    purgeExpired: async () => 0,
  };
  return {
    ...real,
    createBrowserSetup: (options: BrowserSetupOptions) =>
      real.createBrowserSetup({ ...options, ports: { sessionStore } }),
  };
});

/** Of another site, so the built-in capture keeps the link and reads no pixels. */
function photo(src: string): HTMLImageElement {
  const image = new Image();
  image.src = src;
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
  drafts.clear();
  history.length = 0;
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const pins = () => root().querySelectorAll('.pin').length;
const MEDIA = 'https://a.example/media';

async function using<T>(
  src: string,
  options: CreateAnnotatorOptions,
  work: () => T | Promise<T>,
): Promise<T> {
  const annotator = createAnnotator({ history: true, ...options });
  await annotator.open(photo(src));
  try {
    return await work();
  } finally {
    await annotator.destroy();
  }
}

/** Presses Send and confirms. Returns what the preview showed. */
async function confirm(): Promise<string> {
  root().querySelector('.media img')!.dispatchEvent(new Event('load'));
  root().querySelector<HTMLButtonElement>('.primary')!.click();
  const final = () => button('Send now') ?? button('Copy');
  await vi.waitFor(() => expect(final()?.disabled).toBe(false));
  const shown = root().textContent ?? '';
  final()!.click();
  await vi.waitFor(() => expect(layers()).toHaveLength(0), 3000);
  return shown;
}

/** The preview and what the page received. */
async function send(src: string, options: CreateAnnotatorOptions): Promise<string> {
  const onSend = vi.fn((_result: SendResult) => undefined);
  let shown = '';
  await using(src, { ...options, onSend }, async () => {
    shown = await confirm();
  });
  expect(onSend).toHaveBeenCalledTimes(1);
  return shown + onSend.mock.calls[0]![0].text;
}

/** A draft as an older version or another plugin set may have left it. */
function leave(
  scopeKey: string,
  srcUrl: string | undefined,
  enrichment: AnnotationItem['enrichment'] = {},
): void {
  const frame: AnnotationFrame = {
    id: 'old',
    surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600, ...(srcUrl !== undefined && { srcUrl }) },
    asset: { kind: 'url', url: srcUrl ?? MEDIA, reason: 'cors' },
    redactionMasks: [],
  };
  const session = addItem(createSession({ scopeKey, frame }), {
    shape: { kind: 'pin', pointPct: { x: 1, y: 2 } },
    comment: 'old comment',
  });
  drafts.set(scopeKey, { ...session, items: session.items.map((item) => ({ ...item, enrichment })) });
}

describe('which draft comes back', () => {
  it('matches only the exact same picture address and ignores mismatched or missing srcUrl', async () => {
    const cases: Array<[string, string | undefined, number]> = [
      ['the same address', MEDIA, 1],
      ['another query under a key without one', `${MEDIA}?id=A`, 0],
      ['another path', 'https://a.example/other', 0],
      ['missing srcUrl', undefined, 0],
    ];
    for (const [name, srcUrl, expected] of cases) {
      drafts.clear();
      leave(`media:${MEDIA}`, srcUrl);
      expect(await using(MEDIA, {}, pins), name).toBe(expected);
    }
  });

  it('its own, for an address with a query', async () => {
    await using(`${MEDIA}?id=A`, {}, addPin);
    expect(await using(`${MEDIA}?id=B`, {}, pins)).toBe(0);
    expect(await using(`${MEDIA}?id=A`, {}, pins)).toBe(1);
  });

  it('its own, under a name of the host, although the address changes', async () => {
    await using(`${MEDIA}?signature=1`, { scopeKey: 'mine' }, addPin);
    expect(await using(`${MEDIA}?signature=2`, { scopeKey: 'mine' }, pins)).toBe(1);
  });
});

describe('what is stored', () => {
  it('has no readable query in session, history, or enricher extras across default and custom scopeKeys', async () => {
    const secret = 'https://user:pa55@a.example/media?token=s3cret#fr4gment';
    const environment = {
      browser: { name: 'b', version: '1' },
      os: { name: 'o', platform: 'p' },
      language: 'en',
      timeZone: 'UTC',
      viewport: { w: 1, h: 1 },
      screen: { w: 1, h: 1 },
      dpr: 1,
      url: secret,
      title: 't',
    };
    for (const options of [{}, { scopeKey: 'mine' }] as CreateAnnotatorOptions[]) {
      drafts.clear();
      history.length = 0;
      await using(secret, { ...options, environment }, addPin);
      expect(drafts.size, JSON.stringify(options)).toBe(1);
      await send(secret, { ...options, environment });
      expect(history, JSON.stringify(options)).toHaveLength(1);
      const stored = JSON.stringify([...drafts, ...history]);
      expect(stored, JSON.stringify(options)).not.toMatch(/s3cret|token|fr4gment|pa55/);
      expect(stored, JSON.stringify(options)).toContain('hi');
    }

    drafts.clear();
    const page = { url: 'https://a.example/account?token=s3cret', title: 't' };
    leave('mine', MEDIA, { extras: { 'env-context': page } });
    const before = drafts.get('mine')!.revision;
    await using(MEDIA, { scopeKey: 'mine' }, addPin);
    expect(drafts.get('mine')!.revision).toBeGreaterThan(before);
    const stored = JSON.stringify([...drafts]);
    expect(stored).toContain('https://a.example/account');
    expect(stored).not.toContain('s3cret');
  });

  it('has no readable query where nothing can be digested', async () => {
    const { crypto } = globalThis;
    vi.stubGlobal('crypto', {
      randomUUID: () => crypto.randomUUID(),
      getRandomValues: (array: Uint8Array) => crypto.getRandomValues(array),
    });
    await using(`${MEDIA}?token=s3cret`, {}, addPin);
    expect(drafts.size).toBe(1);
    expect(JSON.stringify([...drafts])).not.toContain('s3cret');
  });
});

describe('a draft from the time when more plugins were on', () => {
  const off = {
    'env-context': { enabled: false },
    'dom-hybrid-enricher': { enabled: false },
  } as const;

  it('comes back without what they collected', async () => {
    document.title = 'Old title';
    await using(MEDIA, {}, async () => {
      addPin();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const before = JSON.stringify([...drafts]);
    expect(before).toContain('Old title');
    expect(before).toContain('"dom"');
    document.title = 'New title';
    const text = await send(MEDIA, { builtins: off });
    expect(text).toContain('hi');
    expect(text).not.toMatch(/Old title|New title|## Environment|"dom"/);
  });

  it('gets the environment of now when that plugin is still on', async () => {
    document.title = 'Old title';
    await using(MEDIA, {}, addPin);
    document.title = 'New title';
    const text = await send(MEDIA, {});
    expect(text).toContain('New title');
    expect(text).not.toContain('Old title');
  });

  const source = { framework: 'react' as const, relativeFilePath: 'src/Secret.tsx', componentStack: ['Secret'] };
  const collected: AnnotationItem['enrichment'] = {
    dom: {
      status: 'matched',
      capturedAt: 1,
      matches: [{ tagName: 'img', cssSelector: '#old-selector', confidence: 'high', source }],
    },
    extras: { 'env-context': { note: 'old-extra' }, 'gone-plugin': { note: 'gone-extra' } },
  };

  it('keeps only what the plugins of now may write across default, sourceLocation, and disabled settings', async () => {
    const cases: Array<[string, CreateAnnotatorOptions, RegExp[], RegExp[]]> = [
      ['the defaults', {}, [/#old-selector/], [/Secret/, /gone-extra/]],
      [
        'source files on',
        { builtins: { 'dom-hybrid-enricher': { config: { sourceLocation: true } } } },
        [/#old-selector/, /Secret\.tsx/],
        [/gone-extra/],
      ],
      ['both off', { builtins: off }, [/old comment/], [/#old-selector/, /Secret/, /old-extra/, /gone-extra/]],
    ];
    for (const [name, options, kept, gone] of cases) {
      drafts.clear();
      history.length = 0;
      leave(`media:${MEDIA}`, MEDIA, collected);
      const text = await send(MEDIA, options);
      for (const pattern of kept) expect(text, `${name}:${pattern}`).toMatch(pattern);
      for (const pattern of gone) expect(text, `${name}:${pattern}`).not.toMatch(pattern);
    }
  }, 10_000);
});

describe('the other ways out', () => {
  const env = { browser: { name: 'b', version: '1' }, title: 'Old title' };
  const collected: AnnotationItem['enrichment'] = {
    dom: {
      status: 'matched',
      capturedAt: 1,
      matches: [{ tagName: 'img', cssSelector: '#old-selector', confidence: 'high' }],
    },
    extras: { 'env-context': env },
  };

  it('strips disabled enrichment across image-edit-prompt, ai-clipboard-som, and webhook-multipart', async () => {
    const environment = {
      ...env,
      os: { name: 'o', platform: 'p' },
      language: 'en',
      timeZone: 'UTC',
      viewport: { w: 1, h: 1 },
      screen: { w: 1, h: 1 },
      dpr: 1,
      url: MEDIA,
    };
    for (const id of ['image-edit-prompt', 'ai-clipboard-som', 'webhook-multipart']) {
      drafts.clear();
      history.length = 0;
      leave(`media:${MEDIA}`, MEDIA, collected);
      const old = drafts.get(`media:${MEDIA}`)!;
      drafts.set(old.scopeKey, { ...old, environment });
      const left: string[] = [];
      const writeText = async (text: string) => void left.push(text);
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
      vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
        if (!String(url).includes('hook.example')) throw new TypeError('Failed to fetch');
        for (const part of (init!.body as FormData).values()) {
          left.push(typeof part === 'string' ? part : await part.text());
        }
        return new Response('{}');
      });
      const options: CreateAnnotatorOptions = {
        outputs: { send: id },
        builtins: {
          'env-context': { enabled: false },
          'dom-hybrid-enricher': { enabled: false },
          'webhook-multipart': { enabled: true, config: { url: 'https://hook.example/in' } },
        },
      };
      const shown = await using(MEDIA, options, confirm);
      expect(left.join(), id).toContain('old comment');
      expect(shown + left.join(), id).not.toMatch(/Old title|#old-selector|timeZone|Time zone/);
    }
  }, 15_000);
});

describe('one layer over the page at a time', () => {
  const quiet = { confirmClose: false, history: false };
  const leaveLayer = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

  it('refuses a second picture, also while the first one loads', async () => {
    const first = annotate(photo(MEDIA), quiet);
    await expect(annotate(photo(`${MEDIA}?id=B`), quiet)).rejects.toThrow('already open');
    await vi.waitFor(() => expect(root().querySelector('.surface')).not.toBeNull());
    await expect(annotate(photo(`${MEDIA}?id=C`), { ...quiet, layout: 'inline' })).rejects.toThrow('already open');
    expect(layers()).toHaveLength(1);
    leaveLayer();
    await expect(first).resolves.toBe('dismissed');
    const next = annotate(photo(`${MEDIA}?id=B`), quiet);
    await vi.waitFor(() => expect(layers()).toHaveLength(1));
    leaveLayer();
    await expect(next).resolves.toBe('dismissed');
  });

  it('counts every annotator of the page, and frees the place on close and destroy', async () => {
    const [a, b] = [createAnnotator(), createAnnotator()];
    await a.open(photo(MEDIA));
    await expect(b.open(photo(MEDIA))).rejects.toThrow('already open');
    expect(b.isActive()).toBe(false);
    a.close();
    await b.open(photo(MEDIA));
    expect(layers()).toHaveLength(1);
    await b.destroy();
    await a.open(photo(MEDIA));
    expect(layers()).toHaveLength(1);
    await a.destroy();
  });

  it('is not blocked for good by a layer that left the page with its container', async () => {
    const container = document.body.appendChild(document.createElement('div'));
    const [a, b] = [createAnnotator({ container }), createAnnotator()];
    await a.open(photo(MEDIA));
    container.remove();
    await b.open(photo(MEDIA));
    // Closing the lost one late must not give away the place of the one on the page.
    a.close();
    await expect(createAnnotator().open(photo(MEDIA))).rejects.toThrow('already open');
    await Promise.all([a.destroy(), b.destroy()]);
  });

  it('leaves pasted images to the page while loading and allows concurrent inline layers', async () => {
    const annotator = createAnnotator();
    const opened = annotator.open(photo(MEDIA));
    const onActiveChange = vi.fn();
    const waiting = createAnnotator({ openOnPaste: true, onActiveChange });
    const file = new File(['x'], 'x.png', { type: 'image/png' });
    const clipboardData = { files: [file], items: [], types: ['Files'], getData: () => '' };
    const event = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(onActiveChange).not.toHaveBeenCalled();
    await opened;
    await Promise.all([annotator.destroy(), waiting.destroy()]);

    const inlineOptions = { ...quiet, layout: 'inline' as const };
    const [a, b] = [createAnnotator(inlineOptions), createAnnotator(inlineOptions)];
    await a.open(photo(MEDIA));
    await b.open(photo(MEDIA));
    expect(layers()).toHaveLength(2);
    await Promise.all([a.destroy(), b.destroy()]);
  });
});

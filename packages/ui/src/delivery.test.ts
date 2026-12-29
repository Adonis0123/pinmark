import type {
  AnnotationSession,
  EnvContext,
  ImageAsset,
  OutputDelivery,
  OutputPayload,
  PluginHost,
} from '@ua/core';
import {
  addItem,
  createAttachment,
  createSession,
  formatSessionJson,
  OutputError,
  setEnvironment,
  StorageError,
} from '@ua/core';
import { afterEach, describe, expect, it } from 'vitest';
import * as messages from './messages.js';
import { writeInOrder } from './draft-queue.js';
import {
  exportFilename,
  hasImage,
  jsonOf,
  missingFrom,
  pictureLeftBehind,
  PixelsUnavailableError,
  textLeftBehind,
  textOf,
  textSources,
} from './payload.js';
import { withoutUncollected } from './restored.js';
import { stringsFor } from './strings.js';
import * as wording from './wording.js';

const EN = stringsFor('en');
const ZH = stringsFor('zh');
const PIXELS_BLOCKED = EN.errors.pixelsBlocked;
const { recipientOf } = wording;
const wordingFor = (delivery: OutputDelivery | undefined) => wording.wordingFor(delivery, EN);
const outOfReach = (error: unknown) => messages.outOfReach(error, EN);
const describeError = (error: unknown, options?: Parameters<typeof messages.describeError>[2]) =>
  messages.describeError(error, EN, options);

const png = new Blob(['png'], { type: 'image/png' });
const jpeg = new Blob(['jpeg'], { type: 'image/jpeg' });
const words: OutputPayload = { kind: 'text', text: 'words' };
const bundle = (rest: Partial<Extract<OutputPayload, { kind: 'bundle' }>> = {}): OutputPayload => ({
  kind: 'bundle',
  text: 'words',
  ...rest,
});
const asset = (blob: Blob, mime: string): ImageAsset => ({
  kind: 'blob',
  blob,
  mime,
  source: 'original-media',
});

describe('wordingFor', () => {
  it('says "Send" for an output that declares nothing or something unknown', () => {
    expect(wordingFor(undefined)).toMatchObject({ action: 'Send', confirm: 'Send now', done: 'Sent' });
    expect(wordingFor('fax' as OutputDelivery)).toBe(wordingFor(undefined));
    expect(wordingFor({ sendsTo: 'https://a.example' })).toBe(wordingFor(undefined));
  });

  it.each(['clipboard', 'download', 'clipboard-and-download'] as const)(
    'never claims to send for "%s"',
    (delivery) => {
      const said = Object.values(wordingFor(delivery)).map((words) =>
        typeof words === 'function' ? words('x') : words,
      );
      expect(said.join(' ')).not.toMatch(/sen[dt]/i);
    },
  );
});

describe('recipientOf', () => {
  it('shows scheme and host, whatever else the address holds', () => {
    const sendsTo = 'https://me:secret@hooks.example.com:8443/secret?key=secret#secret';
    expect(recipientOf({ sendsTo })).toBe('https://hooks.example.com:8443');
    expect(recipientOf({ sendsTo: 'http://localhost:9/x' })).toBe('http://localhost:9');
  });

  it('is empty without a web address', () => {
    for (const sendsTo of ['', 'secret', 'data:text/plain,secret', 'javascript:secret']) {
      expect(recipientOf({ sendsTo })).toBeUndefined();
    }
    expect(recipientOf('clipboard')).toBeUndefined();
    expect(recipientOf(undefined)).toBeUndefined();
  });
});

describe('pictureLeftBehind', () => {
  it('finds the very blob that was prepared, the numbered one first', () => {
    const both = bundle({ annotatedPng: png, cleanAsset: asset(jpeg, 'image/jpeg') });
    const picture = pictureLeftBehind(both, words)!;
    expect(picture.blob).toBe(png);
    expect(picture).toMatchObject({ mime: 'image/png', numbered: true });
  });

  it('keeps the type of an original image, also when only the asset knows it', () => {
    const typed = pictureLeftBehind(bundle({ cleanAsset: asset(jpeg, 'image/jpeg') }), words);
    expect(typed).toEqual({ blob: jpeg, mime: 'image/jpeg', numbered: false });
    const bare = new Blob(['jpeg']);
    expect(pictureLeftBehind(bundle({ cleanAsset: asset(bare, 'image/webp') }), words)?.mime).toBe('image/webp');
  });

  it.each<[string, OutputPayload, OutputPayload]>([
    ['the picture goes along', bundle({ annotatedPng: png }), bundle({ annotatedPng: png })],
    ['there is none', bundle(), words],
    ['its pixels cannot be read', bundle({ cleanAsset: { kind: 'url', url: 'https://cdn.example/a.png', reason: 'cors' } }), words],
    ['the output is plain text', words, words],
  ])('is null when %s', (_name, payload, outgoing) => {
    expect(pictureLeftBehind(payload, outgoing)).toBeNull();
  });

  it('does not take a reference image for the picture', () => {
    const attachments = [{ assetId: 'a', seq: 1, index: 1, blob: png, filename: 'ref-1-1.png' }];
    const payload = bundle({ annotatedPng: png, attachments });
    expect(pictureLeftBehind(payload, bundle({ attachments }))?.numbered).toBe(true);
    expect(pictureLeftBehind(bundle({ attachments }), bundle({ attachments }))).toBeNull();
  });
});

describe('describeError for a failed delivery', () => {
  const failed = (cause: Error) => new OutputError('x', 'p', 'deliver', { cause });
  const setClipboard = (value: unknown) =>
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value });
  afterEach(() => setClipboard(undefined));

  it('names what failed', () => {
    setClipboard({});
    const error = failed(new Error('503'));
    expect(describeError(error)).toContain('Sending failed (503)');
    expect(describeError(error, { delivery: 'clipboard' })).toContain('Copying failed (503)');
    expect(describeError(error, { delivery: 'download' })).toContain('Downloading failed (503)');
  });

  it('gives a way out when there is no clipboard, but only to outputs that need one', () => {
    setClipboard(undefined);
    const error = failed(new TypeError("reading 'writeText'"));
    expect(describeError(error, { delivery: 'clipboard' })).toMatch(/cannot use the clipboard.*Export/);
    expect(describeError(error, { delivery: 'clipboard' })).not.toContain('writeText');
    expect(describeError(error)).toContain('Sending failed');
  });

  it('explains a refused clipboard instead of quoting the browser', () => {
    setClipboard({});
    const error = failed(new DOMException('Write permission denied.', 'NotAllowedError'));
    expect(describeError(error, { delivery: 'clipboard' })).toContain('blocked clipboard access');
  });
});

describe('describeError for a picture', () => {
  const failed = (cause: Error) => new OutputError('x', 'p', 'format', { cause });
  const unreadable = (reason: string) =>
    Object.assign(new Error('Cannot read'), { code: 'IMAGE_UNREADABLE', reason });

  it('blames the site only when it refuses the pixels', () => {
    for (const reason of ['cors', 'tainted', 'host-only']) {
      expect(describeError(failed(unreadable(reason)))).toBe(PIXELS_BLOCKED);
    }
    const security = new DOMException('no', 'SecurityError');
    expect(describeError(failed(security))).toBe(PIXELS_BLOCKED);
    const elsewhere = [
      new StorageError('x', 'p', 'saveDraft', { cause: security }),
      new OutputError('x', 'p', 'deliver', { cause: security }),
    ];
    for (const error of elsewhere) expect(describeError(error)).not.toBe(PIXELS_BLOCKED);
    for (const cause of [new Error('encode'), unreadable('decode')]) {
      const text = describeError(failed(cause), { pixelsMissing: true });
      expect(text).not.toBe(PIXELS_BLOCKED);
      expect(text).toContain('try again');
    }
  });
});

describe('outOfReach', () => {
  const request = (message: string, canRetry: boolean) =>
    Object.assign(new Error(message), { name: 'ImageRequestError', canRetry });

  it('names a permanent reason, and nothing for one that may pass', () => {
    const gone = new OutputError('x', 'p', 'format', { cause: request('The image is gone (HTTP 404)', false) });
    expect(outOfReach(gone)).toEqual({
      reason: 'the image is gone (HTTP 404)',
      text: 'The image is gone (HTTP 404). Copy text still works.',
    });
    expect(outOfReach(request('HTTP 503', true))).toBeNull();
    expect(outOfReach(undefined)).toBeNull();
    expect(outOfReach(new PixelsUnavailableError())!.text).not.toContain('site');
  });
});

describe('words of a plugin', () => {
  const words = { en: 'The text could not be copied', zh: '文字没有写进剪贴板' };
  const worded = (cause?: unknown) =>
    Object.assign(new OutputError(words.en, 'p', 'deliver', { cause }), { wordings: words });

  it('are shown in the language of the layer', () => {
    expect(describeError(worded())).toBe(
      'Sending failed (The text could not be copied). Your annotations are kept, try again.',
    );
    expect(messages.describeError(worded(), ZH)).toBe('发送失败（文字没有写进剪贴板）。标注都还在，请重试。');
  });

  it('are better than an English cause, but only where that would be the wrong language', () => {
    const error = worded(new TypeError('Failed to fetch'));
    expect(describeError(error)).toContain('(Failed to fetch)');
    expect(messages.describeError(error, ZH)).toContain('（文字没有写进剪贴板）');
  });

  it('leave the message of a host app as it is', () => {
    const error = new OutputError('x', 'p', 'deliver', { cause: new Error('Ticket 7 is closed') });
    expect(messages.describeError(error, ZH)).toContain('（Ticket 7 is closed）');
  });

  it('name why a picture is out of reach', () => {
    const wordings = { en: 'The image is gone', zh: '服务器上已经没有这张图' };
    const error = Object.assign(new Error(wordings.en), {
      name: 'ImageRequestError',
      canRetry: false,
      wordings,
    });
    expect(messages.outOfReach(error, ZH)).toEqual({
      reason: '服务器上已经没有这张图',
      text: '服务器上已经没有这张图。“复制文字”还能用。',
    });
  });
});

describe('textSources', () => {
  const som = { id: 'ai-clipboard-som' };
  const prompt = { id: 'image-edit-prompt' };
  const shot = { id: 'screenshot-export' };
  const webhook = { id: 'webhook-multipart', capabilities: ['network' as const] };
  const own = { id: 'own' };
  const screenshot = shot.id;

  it('starts with the wanted output, then the one chosen for sending', () => {
    const all = [prompt, som, shot, webhook, own];
    expect(textSources(all, { text: 'own', send: prompt.id, screenshot })).toEqual(['own', prompt.id, som.id]);
    expect(textSources(all, { send: prompt.id, screenshot })[0]).toBe(prompt.id);
  });

  it.each([shot.id, webhook.id])('never asks "%s", even when a host names it', (id) => {
    expect(textSources([shot, webhook, prompt, som], { text: id, send: id, screenshot })).toEqual([som.id, prompt.id]);
  });

  it('is empty when nothing can give text', () => {
    expect(textSources([shot, webhook], { send: shot.id, screenshot })).toEqual([]);
    expect(textSources([], {})).toEqual([]);
  });
});

const emptySession = (): AnnotationSession =>
  createSession({
    scopeKey: 'k',
    frame: {
      id: 'f',
      surface: { kind: 'media', mediaType: 'image', naturalW: 8, naturalH: 8 },
      asset: asset(png, 'image/png'),
      redactionMasks: [],
    },
  });
const shape = { kind: 'pin', pointPct: { x: 5, y: 5 } } as const;
const oneItem = () => addItem(emptySession(), { shape, comment: 'one' });

describe('missingFrom', () => {
  const image: OutputPayload = { kind: 'image', filename: 'a.png', image: asset(png, 'image/png') };
  const pictureOnly = bundle({ text: '', annotatedPng: png });

  it('misses the comments in a picture, numbered or not', () => {
    expect(missingFrom(image, oneItem())).toEqual({ what: 'annotations' });
    expect(missingFrom(pictureOnly, oneItem())).toEqual({ what: 'annotations' });
  });

  const LINE = '1. (x: 5%, y: 5%) one';
  const upload = (metadata: Record<string, unknown>): OutputPayload => ({ kind: 'multipart', metadata, files: [] });

  it('misses nothing when every comment goes along as its line, or there are none', () => {
    const text = `Intro\n${LINE}\n\n## More`;
    for (const payload of [{ kind: 'text', text } as const, bundle({ text }), upload({ nested: [{ text }] })]) {
      expect(missingFrom(payload, oneItem())).toBeNull();
    }
    expect(missingFrom(bundle({ text: LINE }), oneItem())).toBeNull();
    expect(missingFrom(image, emptySession())).toBeNull();
    expect(missingFrom(words, emptySession())).toBeNull();
  });

  it('misses a comment that is not there as a whole line of its own', () => {
    const gone = { what: 'comments', seqs: [1] };
    const texts = [
      'words',
      // The number, the position or the comment alone prove nothing.
      '1. one',
      '(x: 5%, y: 5%) one',
      `1${LINE}`,
      ` ${LINE}`,
      `${LINE} and more`,
      `${LINE}\r\n`,
      '1. (x: 5%, y: 5%) on',
    ];
    for (const text of texts) {
      expect(missingFrom({ kind: 'text', text }, oneItem()), text).toEqual(gone);
      expect(missingFrom(bundle({ text }), oneItem()), text).toEqual(gone);
      expect(missingFrom(upload({ text }), oneItem()), text).toEqual(gone);
    }
    expect(missingFrom(upload({}), oneItem())).toEqual(gone);
    // As a key or a number it is not text that was sent.
    expect(missingFrom(upload({ [LINE]: 1 }), oneItem())).toEqual(gone);
  });

  it('takes a `comment` field beside its `seq` in an upload for the comment, when it is the same', () => {
    const entry = (seq: number, comment: string) => upload({ deep: { annotations: [{ seq, comment, more: 1 }] } });
    expect(missingFrom(entry(1, 'one'), oneItem())).toBeNull();
    const gone = { what: 'comments', seqs: [1] };
    for (const payload of [entry(2, 'one'), entry(1, 'on'), entry(1, ' one'), entry(1, 'REDACTED'), upload({ seq: 1, note: 'one' })]) {
      expect(missingFrom(payload, oneItem())).toEqual(gone);
    }
    expect(missingFrom(upload({ annotations: [{ comment: 'one' }] }), oneItem())).toEqual(gone);
    // Only in an upload: text is not read as JSON.
    expect(missingFrom({ kind: 'text', text: '{"seq":1,"comment":"one"}' }, oneItem())).toEqual(gone);
    // A comment that reads like the line of another annotation is not that line.
    const two = addItem(addItem(emptySession(), { shape, comment: '2. (x: 5%, y: 5%) b' }), { shape, comment: 'b' });
    const first = { seq: 1, comment: '2. (x: 5%, y: 5%) b' };
    expect(missingFrom(upload({ annotations: [first] }), two)).toEqual({ what: 'comments', seqs: [2] });
    expect(missingFrom(upload({ annotations: [first, { seq: 2, comment: 'b' }] }), two)).toBeNull();
  });

  it('reads data that holds itself, or goes on without end, to an end', () => {
    const loop: Record<string, unknown> = { text: 'words' };
    loop.self = loop;
    loop.list = [loop, { again: loop }];
    expect(missingFrom(upload(loop), oneItem())).toEqual({ what: 'comments', seqs: [1] });
    expect(missingFrom(upload({ ...loop, text: LINE }), oneItem())).toBeNull();
    const deep: Record<string, unknown> = {};
    let inner = deep;
    for (let i = 0; i < 20_000; i += 1) inner = inner.next = {};
    inner.text = LINE;
    expect(missingFrom(upload(deep), oneItem())).toEqual({ what: 'comments', seqs: [1] });
    // As deep as core lets data be.
    const allowed: Record<string, unknown> = {};
    inner = allowed;
    for (let i = 0; i < 30; i += 1) inner = inner.next = {};
    inner.text = LINE;
    expect(missingFrom(upload(allowed), oneItem())).toBeNull();
  });

  it('names every annotation whose comment stayed, whatever it says', () => {
    const comments = ['1', 'image', '.', 'REDACTED', 'kept'];
    const session = comments.reduce((s, comment) => addItem(s, { shape, comment }), emptySession());
    const kept = '5. (x: 5%, y: 5%) kept';
    const text = `Image 1:\n1. REDACTED image.\n${kept}`;
    expect(missingFrom({ kind: 'text', text }, session)).toEqual({ what: 'comments', seqs: [1, 2, 3, 4] });
    // Item 11 holds the line of item 1 in its own, which is not a line of item 1.
    const many = Array.from({ length: 11 }, () => 'x').reduce((s, comment) => addItem(s, { shape, comment }), emptySession());
    const all = many.items.map(({ seq }) => `${seq}. (x: 5%, y: 5%) x`);
    expect(missingFrom({ kind: 'text', text: all.join('\n') }, many)).toBeNull();
    expect(missingFrom({ kind: 'text', text: all.slice(1).join('\n') }, many)).toEqual({ what: 'comments', seqs: [1] });
  });

  it('takes a comment of several lines as one, and a later line of it for no other', () => {
    const session = addItem(addItem(emptySession(), { shape, comment: 'a\n2. (x: 5%, y: 5%) b' }), { shape, comment: 'b' });
    const first = '1. (x: 5%, y: 5%) a\n   2. (x: 5%, y: 5%) b';
    expect(missingFrom({ kind: 'text', text: first }, session)).toEqual({ what: 'comments', seqs: [2] });
    expect(missingFrom({ kind: 'text', text: `${first}\n2. (x: 5%, y: 5%) b` }, session)).toBeNull();
    expect(missingFrom({ kind: 'text', text: '1. (x: 5%, y: 5%) a\n2. (x: 5%, y: 5%) b' }, session)).toEqual({ what: 'comments', seqs: [1] });
  });

  it('misses reference images that the words only name', async () => {
    const header = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
    const blob = new Blob([new Uint8Array(header)], { type: 'image/png' });
    const attachments = [await createAttachment({ blob })];
    const session = addItem(emptySession(), { shape, comment: 'one', attachments });
    const all = { what: 'references', count: 1, total: 1, seqs: [1] };
    // Both ways in which the formatters write an annotation that has reference images.
    for (const text of [`${LINE}\n   - Reference image: ref-1-1.png`, `${LINE} [reference image: ref-1-1.png]`]) {
      expect(missingFrom({ kind: 'text', text }, session)).toEqual(all);
      const file = { seq: 1, index: 1, assetId: attachments[0]!.id, filename: 'ref-1-1.png', blob };
      expect(missingFrom(bundle({ text, attachments: [file] }), session)).toBeNull();
      // Another image under the name that the text uses.
      expect(missingFrom(bundle({ text, attachments: [{ ...file, assetId: 'other' }] }), session)).toEqual(all);
    }
    // The comment comes first: without it the images have nothing to belong to.
    expect(missingFrom(words, session)).toEqual({ what: 'comments', seqs: [1] });
  });
});

describe('textLeftBehind', () => {
  it('finds the words behind a numbered picture that goes alone', () => {
    const outgoing = bundle({ text: '', annotatedPng: png });
    expect(textLeftBehind(bundle({ annotatedPng: png }), outgoing)).toEqual({
      text: 'words',
      image: png,
      attachments: [],
    });
    expect(textLeftBehind(outgoing, outgoing)).toBeNull();
    expect(textLeftBehind(bundle({ annotatedPng: png }), words)).toBeNull();
    expect(textLeftBehind(bundle(), bundle({ text: '' }))).toBeNull();
  });
});

describe('writeInOrder', () => {
  const host = {} as PluginHost;

  it('starts a write only after the earlier ones for the same draft, even after a failure', async () => {
    const log: string[] = [];
    let fail = (_: Error) => {};
    const first = writeInOrder(host, 'a', () => new Promise((_resolve, reject) => (fail = reject)));
    const second = writeInOrder(host, 'a', async () => log.push('second'));
    await writeInOrder(host, 'b', async () => log.push('other draft'));
    await writeInOrder({} as PluginHost, 'a', async () => log.push('other host'));
    expect(log).toEqual(['other draft', 'other host']);
    fail(new Error('quota'));
    await expect(first).rejects.toThrow('quota');
    await second;
    expect(log.at(-1)).toBe('second');
  });
});

describe('withoutUncollected', () => {
  const env: EnvContext = {
    browser: { name: 'Chrome', version: '1' },
    os: { name: 'macOS', platform: 'mac' },
    language: 'en',
    timeZone: 'UTC',
    viewport: { w: 1, h: 1 },
    screen: { w: 1, h: 1 },
    dpr: 1,
    url: 'https://example.com/',
    title: 'OLD',
  };
  const stored = (): AnnotationSession => {
    const session = setEnvironment(oneItem(), env);
    const enrichment = { dom: { selector: '#old' }, extras: { 'env-context': { a: 1 }, own: { b: 2 } } };
    return { ...session, items: session.items.map((item) => ({ ...item, enrichment })) } as never;
  };

  it('drops the environment, page data and extras that nothing collects now', () => {
    const next = withoutUncollected(stored(), { enrichers: [], environment: undefined });
    expect(next.environment).toBeUndefined();
    expect(next.items[0]).toMatchObject({ comment: 'one', enrichment: {} });
    expect(Object.keys(next.items[0]!.enrichment)).toEqual([]);
  });

  it('keeps what an enricher of this host still stands for', () => {
    const enrichers = [{ id: 'own' }, { id: 'reader', capabilities: ['read:dom' as const] }];
    const next = withoutUncollected(stored(), { enrichers, environment: env });
    expect(next.environment).toEqual(env);
    expect(next.items[0]!.enrichment).toEqual({ dom: { selector: '#old' }, extras: { own: { b: 2 } } });
  });

  it('returns the same session when there is nothing to drop', () => {
    const session = oneItem();
    expect(withoutUncollected(session, { enrichers: [], environment: undefined })).toBe(session);
  });

  it('drops arrow toDom alongside dom when no DOM enricher is active', () => {
    const session = oneItem();
    const withToDom = {
      ...session,
      items: session.items.map((item) => ({
        ...item,
        enrichment: {
          dom: { status: 'unavailable' as const },
          toDom: { status: 'unavailable' as const },
        },
      })),
    };
    const stripped = withoutUncollected(withToDom, { enrichers: [], environment: undefined });
    expect(stripped.items[0]!.enrichment).toEqual({});
    const kept = withoutUncollected(withToDom, {
      enrichers: [{ id: 'dom', capabilities: ['read:dom'] }],
      environment: undefined,
    });
    expect(kept.items[0]!.enrichment.toDom).toEqual({ status: 'unavailable' });
  });
});

describe('json output payloads', () => {
  it('handles kind === "json" in hasImage, textOf, jsonOf, textSources, exportFilename and missingFrom', async () => {
    const session = oneItem();
    const data = formatSessionJson(session);
    const payload: OutputPayload = { kind: 'json', data, filename: 'pinmark-annotations.json' };

    expect(hasImage(payload)).toBe(false);
    expect(jsonOf(payload)).toEqual({
      text: JSON.stringify(data, null, 2),
      filename: 'pinmark-annotations.json',
    });
    expect(textOf(payload)).toBe(JSON.stringify(data, null, 2));
    expect(missingFrom(payload, session)).toBeNull();
    expect(exportFilename('json', 'application/json', new Date(2026, 0, 2, 3, 4, 5))).toBe(
      'pinmark-json-20260102-030405.json',
    );

    // Missing or altered comment in JSON data is caught by missingFrom.
    expect(
      missingFrom({ kind: 'json', data: { annotations: [{ seq: 1, comment: 'changed' }] }, filename: 'a.json' }, session),
    ).toEqual({ what: 'comments', seqs: [1] });

    // Reference images not carried by JSON are reported as missing references.
    const header = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
    const attachments = [await createAttachment({ blob: new Blob([new Uint8Array(header)], { type: 'image/png' }) })];
    const withRef = addItem(emptySession(), { shape, comment: 'one', attachments });
    expect(
      missingFrom({ kind: 'json', data: formatSessionJson(withRef), filename: 'a.json' }, withRef),
    ).toEqual({ what: 'references', count: 1, total: 1, seqs: [1] });

    // textSources skips the json output role unless explicitly requested as text role.
    const all = [{ id: 'json-export' }, { id: 'ai-clipboard-som' }];
    expect(textSources(all, { json: 'json-export' })).toEqual(['ai-clipboard-som']);
    expect(textSources(all, { text: 'json-export', json: 'json-export' })).toEqual([
      'json-export',
      'ai-clipboard-som',
    ]);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { OutputError, PluginError, RedactionError, StorageError } from './errors.js';
import type { PluginHostOptions } from './host.js';
import { createPluginHost } from './host.js';
import {
  addItem,
  addRedactionMask,
  createSession,
  removeItem,
  setEnvironment,
  updateItem,
} from './session.js';
import type {
  AnnotationFrame,
  AnnotationItem,
  AnnotationSession,
  CapturePlugin,
  EnricherPlugin,
  EnvContext,
  ImageCompositor,
  OutputPayload,
  OutputPlugin,
  StoragePlugin,
} from './types.js';
import { validateSession } from './validate.js';

const png = () => new Blob(['x'], { type: 'image/png' });
const frame = (): AnnotationFrame => ({
  id: 'f1',
  surface: { kind: 'media', mediaType: 'image', naturalW: 10, naturalH: 10 },
  asset: { kind: 'blob', blob: png(), mime: 'image/png', source: 'original-media' },
  redactionMasks: [],
});
const mask = { x: 0, y: 0, w: 50, h: 50 };

function newSession(): AnnotationSession {
  const session = createSession({ scopeKey: 'demo', frame: frame() });
  return addItem(session, {
    shape: { kind: 'pin', pointPct: { x: 60, y: 60 } },
    comment: 'hello',
  });
}

/** Minimal session owner, as the UI would be. */
function store(session = newSession()) {
  const box = { session };
  return {
    box,
    request: {
      itemId: session.items[0]!.id,
      getSession: () => box.session,
      commit: (next: AnnotationSession) => {
        box.session = next;
      },
    },
    enrichment: () => box.session.items[0]?.enrichment,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const enricher = (
  id: string,
  enrichItem: EnricherPlugin['enrichItem'],
  extra: Partial<EnricherPlugin> = {},
): EnricherPlugin => ({ id, kind: 'enricher', supports: ['sdk'], enrichItem, ...extra });

const output = (
  format: OutputPlugin<unknown>['format'],
  deliver: OutputPlugin<unknown>['deliver'] = async () => 'sent',
): OutputPlugin<unknown> => ({
  id: 'out',
  kind: 'output',
  label: 'Out',
  supports: ['sdk'],
  format,
  deliver,
});

const compositor = (): ImageCompositor => ({
  redact: vi.fn(async () => png()),
  annotate: vi.fn(async () => png()),
  crop: vi.fn(async () => png()),
});

async function hostWith(
  plugins: PluginHostOptions['plugins'],
  options: Partial<PluginHostOptions> = {},
) {
  const host = createPluginHost({ host: 'sdk', ...(plugins && { plugins }), ...options });
  await host.setup();
  return host;
}

describe('registration and lifecycle', () => {
  const ok = enricher('a', async () => ({}));

  it.each<[string, unknown]>([
    ['duplicate id', ok],
    ['bad id', { ...ok, id: 'a b' }],
    ['prototype id', { ...ok, id: '__proto__' }],
    ['other host only', { ...ok, id: 'b', supports: ['extension'] }],
    ['unknown host', { ...ok, id: 'b', supports: ['sdk', 'tv'] }],
    ['unknown kind', { ...ok, id: 'b', kind: 'magic' }],
    ['inherited kind', { ...ok, id: 'b', kind: 'toString' }],
    ['missing method', { ...ok, id: 'b', enrichItem: undefined }],
    ['unknown capability', { ...ok, id: 'b', capabilities: ['root'] }],
  ])('rejects %s', (_name, plugin) => {
    const host = createPluginHost({ host: 'sdk', plugins: [ok] });
    expect(() => host.register(plugin as EnricherPlugin)).toThrow(PluginError);
  });

  it('sets up once, isolates failures and disposes in reverse order', async () => {
    const calls: string[] = [];
    const track = (id: string, fail = false) =>
      enricher(id, async () => ({}), {
        setup: ({ host }) => {
          calls.push(`setup ${id} ${host}`);
          if (fail) throw new Error('no');
        },
        dispose: () => {
          calls.push(`dispose ${id}`);
        },
      });
    const host = createPluginHost({
      host: 'sdk',
      plugins: [track('a'), track('bad', true), track('c')],
    });
    expect(host.list('enricher')).toEqual([]);
    const [first] = await Promise.all([host.setup(), host.setup()]);
    expect(first.ready).toEqual(['a', 'c']);
    expect(first.failed.map((e) => e.pluginId)).toEqual(['bad']);
    expect(calls.filter((c) => c === 'setup a sdk')).toHaveLength(1);
    await host.dispose();
    await host.dispose();
    expect(calls.slice(-2)).toEqual(['dispose c', 'dispose a']);
    expect(() => host.register(ok)).toThrow(/disposed/);
  });

  it('refuses to use a plugin before setup', async () => {
    const host = createPluginHost({
      host: 'sdk',
      plugins: [output(async () => ({ kind: 'text', text: '' }))],
    });
    await expect(host.prepareOutput('out', newSession())).rejects.toThrow(/setup\(\) first/);
    await expect(host.prepareOutput('nope', newSession())).rejects.toThrow(/not registered/);
  });
});

describe('capture', () => {
  const plugin = (id: string, accepts: boolean): CapturePlugin => ({
    id,
    kind: 'capture',
    supports: ['sdk'],
    canCapture: () => accepts,
    capture: async () => ({
      frame: frame(),
      runtimeCapabilities: { resolveDomAt: async () => ({ status: 'unavailable', reason: id }) },
    }),
  });

  it('runs prepare first and hands private values and capabilities to enrichers', async () => {
    const seen: unknown[] = [];
    const host = await hostWith([
      plugin('no', false),
      plugin('yes', true),
      enricher(
        'e',
        async (item, ctx) => {
          seen.push(ctx.prepared);
          return { dom: await ctx.runtimeCapabilities!.resolveDomAt!(item.shape, ctx.signal) };
        },
        { prepare: ({ target }) => ({ from: target }) },
      ),
      enricher('plain', async (_item, ctx) => {
        seen.push(ctx.prepared);
        return {};
      }),
    ]);
    const result = await host.capture('target');
    const s = store(
      addItem(createSession({ scopeKey: 'k', frame: result.frame }), {
        shape: { kind: 'pin', pointPct: { x: 1, y: 1 } },
        comment: '',
      }),
    );
    await host.enrichItem(s.request);
    expect(seen).toEqual([{ from: 'target' }, undefined]);
    expect(s.enrichment()?.dom).toEqual({ status: 'unavailable', reason: 'yes' });
  });

  it('wraps failures and rejects invalid frames', async () => {
    const broken = { ...plugin('x', true), capture: async () => ({ frame: {} as never }) };
    const host = await hostWith([broken]);
    await expect(host.capture(1)).rejects.toMatchObject({ code: 'CAPTURE', pluginId: 'x' });
    const none = await hostWith([plugin('no', false)]);
    await expect(none.capture(1)).rejects.toThrow(/No ready capture plugin/);
  });
});

describe('enrichItem', () => {
  it('applies parallel results into separate buckets', async () => {
    const host = await hostWith([
      enricher('a', async () => ({ extras: { a: { note: 1 } } })),
      enricher('b', async () => ({ extras: { b: { note: 2 } } })),
      enricher('c', async () => ({ extras: { a: { note: 'overwrite' } } })),
    ]);
    const s = store();
    const outcomes = await host.enrichItem(s.request);
    expect(outcomes.map((o) => o.status)).toEqual(['applied', 'applied', 'applied']);
    expect(s.enrichment()?.extras).toEqual({
      a: { note: 1 },
      b: { note: 2 },
      c: { a: { note: 'overwrite' } },
    });
    expect(s.box.session.items[0]?.revision).toBe(0);
  });

  it('degrades only the failing or slow plugin', async () => {
    const onWarning = vi.fn();
    let slowSignal: AbortSignal | undefined;
    const late = deferred<Partial<AnnotationItem['enrichment']>>();
    const host = await hostWith(
      [
        enricher('sync-throw', () => {
          throw new Error('sync');
        }),
        enricher('reject', async () => Promise.reject(new Error('async'))),
        enricher('invalid', async () => ({ dom: { status: 'wat' } as never })),
        enricher('slow', (_item, ctx) => {
          slowSignal = ctx.signal;
          return late.promise;
        }),
        enricher('good', async () => ({ extras: { good: { v: 1 } } })),
      ],
      { enricherTimeoutMs: 20, onWarning },
    );
    const s = store();
    const outcomes = await host.enrichItem(s.request);
    expect(outcomes.map((o) => o.status)).toEqual([
      'failed',
      'failed',
      'failed',
      'timeout',
      'applied',
    ]);
    expect(slowSignal?.aborted).toBe(true);
    expect(onWarning).toHaveBeenCalledTimes(4);
    late.resolve({ extras: { slow: { v: 1 } } });
    await new Promise((r) => setTimeout(r, 5));
    expect(s.enrichment()).toEqual({ extras: { good: { v: 1 } } });
  });

  it('drops results for an edited or removed item', async () => {
    const work = deferred<Partial<AnnotationItem['enrichment']>>();
    const host = await hostWith([enricher('a', () => work.promise)]);
    const edited = store();
    const removed = store();
    const runs = [host.enrichItem(edited.request), host.enrichItem(removed.request)];
    edited.box.session = updateItem(edited.box.session, edited.request.itemId, { comment: 'new' });
    removed.box.session = removeItem(removed.box.session, removed.request.itemId);
    work.resolve({ extras: { a: { v: 1 } } });
    const [firstRun, secondRun] = await Promise.all(runs);
    const first = firstRun?.[0];
    const second = secondRun?.[0];
    expect(first?.status).toBe('stale');
    expect(second?.status).toBe('item-missing');
    expect(edited.enrichment()).toEqual({});
  });

  it('does not write back after abort, by the caller or by dispose', async () => {
    const work = deferred<Partial<AnnotationItem['enrichment']>>();
    const host = await hostWith([enricher('a', () => work.promise)]);
    const byCaller = store();
    const byHost = store();
    const controller = new AbortController();
    const one = host.enrichItem({ ...byCaller.request, signal: controller.signal });
    const two = host.enrichItem(byHost.request);
    controller.abort();
    expect(await one).toMatchObject([{ status: 'aborted' }]);
    await host.dispose();
    expect(await two).toMatchObject([{ status: 'aborted' }]);
    work.resolve({ extras: { a: { v: 1 } } });
    await new Promise((r) => setTimeout(r, 5));
    expect(byCaller.enrichment()).toEqual({});
    expect(byHost.enrichment()).toEqual({});
  });

  it('gives shared fields to the plugin registered first, whatever finishes first', async () => {
    const run = async (firstDelay: number, secondDelay: number) => {
      const make = (id: string, delay: number) =>
        enricher(id, async () => {
          await new Promise((r) => setTimeout(r, delay));
          return {
            dom: { status: 'unavailable', reason: id },
            toDom: { status: 'unavailable', reason: `to-${id}` },
          };
        });
      const host = await hostWith([make('first', firstDelay), make('second', secondDelay)]);
      const s = store();
      await host.enrichItem(s.request);
      return { dom: s.enrichment()?.dom, toDom: s.enrichment()?.toDom };
    };
    expect(await run(1, 20)).toEqual({
      dom: { status: 'unavailable', reason: 'first' },
      toDom: { status: 'unavailable', reason: 'to-first' },
    });
    expect(await run(20, 1)).toEqual({
      dom: { status: 'unavailable', reason: 'first' },
      toDom: { status: 'unavailable', reason: 'to-first' },
    });
  });

  it('protects the session from mutation by plugins', async () => {
    const host = await hostWith([
      enricher('evil', async (item) => {
        (item as AnnotationItem).comment = 'changed';
        return {};
      }),
    ]);
    const s = store();
    expect(await host.enrichItem(s.request)).toMatchObject([{ status: 'failed' }]);
    expect(s.box.session.items[0]?.comment).toBe('hello');
  });
});

describe('storage', () => {
  const storage = (over: Partial<StoragePlugin> = {}): StoragePlugin => ({
    id: 'mem',
    kind: 'storage',
    supports: ['sdk'],
    saveDraft: async () => {},
    loadDraft: async () => null,
    clearDraft: async () => {},
    pushHistory: async () => {},
    listHistory: async () => [],
    purgeExpired: async () => 0,
    ...over,
  });

  it('reports failures as StorageError and leaves the session alone', async () => {
    const cause = new Error('quota');
    const host = await hostWith([
      storage({
        saveDraft: async () => Promise.reject(cause),
        loadDraft: async () => ({ id: 'broken' }) as never,
      }),
    ]);
    const session = newSession();
    const copy = structuredClone(session);
    const error = await host.saveDraft(session).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StorageError);
    expect(error).toMatchObject({ code: 'STORAGE', operation: 'saveDraft', cause });
    expect(session).toEqual(copy);
    await expect(host.loadDraft('demo')).rejects.toMatchObject({ operation: 'loadDraft' });
  });

  it('hides expired and damaged entries', async () => {
    const live = { ...newSession(), expiresAt: 2000 };
    const expired = { ...newSession(), expiresAt: 1000 };
    const onWarning = vi.fn();
    const host = await hostWith(
      [
        storage({
          loadDraft: async () => expired,
          listHistory: async () => [live, expired, {} as never],
        }),
      ],
      { now: () => 1500, onWarning },
    );
    expect(await host.loadDraft('demo')).toBeNull();
    expect(await host.listHistory('demo')).toEqual([live]);
    expect(onWarning).toHaveBeenCalledTimes(1);
  });

  it('stores masked images with the masks burned in', async () => {
    const pushHistory = vi.fn<StoragePlugin['pushHistory']>(async () => {});
    const draw = compositor();
    const session = addRedactionMask(newSession(), 'f1', mask);
    const host = await hostWith([storage({ pushHistory })], { compositor: draw });
    await host.pushHistory(session);
    const stored = pushHistory.mock.calls[0]![0];
    const original = session.frames[0]!.asset;
    expect(draw.redact).toHaveBeenCalledWith(
      expect.objectContaining({ asset: original, masks: [mask] }),
    );
    expect(stored.frames[0]!.asset).not.toBe(original);
    expect(stored.frames[0]!.redactionMasks).toEqual([mask]);

    const without = await hostWith([storage({ pushHistory })]);
    await expect(without.pushHistory(session)).rejects.toThrow(StorageError);
    expect(pushHistory).toHaveBeenCalledTimes(1);
  });

  describe.each(['saveDraft', 'pushHistory'] as const)('%s', (write) => {
    async function written(session: AnnotationSession): Promise<AnnotationSession> {
      const keep = vi.fn(async (_session: AnnotationSession) => {});
      const host = await hostWith([storage({ [write]: keep })], { compositor: compositor() });
      await host[write](session);
      expect(keep).toHaveBeenCalledTimes(1);
      return keep.mock.calls[0]![0];
    }

    it('stores no query, fragment or user name of any address, on a page or an image', async () => {
      const url = 'https://USER:PASS@a.example/path?token=QUERY#FRAGMENT';
      const media: AnnotationFrame = {
        ...frame(),
        surface: { kind: 'media', mediaType: 'image', naturalW: 10, naturalH: 10, srcUrl: url },
        asset: { kind: 'url', url, reason: 'cors' },
      };
      for (const start of [media, { ...frame(), surface: { ...PAGE, pageUrl: url } }]) {
        const plain = addItem(createSession({ scopeKey: 'demo', frame: start }), {
          shape: { kind: 'pin', pointPct: { x: 60, y: 60 } },
          comment: 'hello',
        });
        const items = plain.items.map((item) => ({
          ...item,
          enrichment: { extras: { 'env-context': { ...ENV, url } } },
        }));
        const session = setEnvironment({ ...plain, items }, { ...ENV, url });
        const stored = JSON.stringify(await written(session));
        expect(stored).not.toMatch(/QUERY|FRAGMENT|USER|PASS/);
        expect(stored).toContain('https://a.example/path');
      }
    });
  });

  it('does not write a draft that went out of date while hidden areas were painted over', async () => {
    const saveDraft = vi.fn(async () => {});
    const painted = deferred<Blob>();
    const draw = { ...compositor(), redact: vi.fn(() => painted.promise) };
    const host = await hostWith([storage({ saveDraft })], { compositor: draw });
    const session = addRedactionMask(newSession(), 'f1', mask);
    let isCurrent = true;
    const saving = host.saveDraft(session, { isCurrent: () => isCurrent });
    await vi.waitFor(() => expect(draw.redact).toHaveBeenCalled());
    isCurrent = false;
    painted.resolve(png());
    await saving;
    expect(saveDraft).not.toHaveBeenCalled();
    isCurrent = true;
    await host.saveDraft(session, { isCurrent: () => isCurrent });
    expect(saveDraft).toHaveBeenCalledTimes(1);
  });
});

const PAGE = {
  kind: 'viewport',
  pageUrl: 'https://shop.example/PAGE_PATH?id=PAGE_QUERY',
  pageTitle: 'PAGE_TITLE',
  geometry: { bitmapW: 20, bitmapH: 10, cssRect: { x: 0, y: 0, w: 1234.5, h: 678.9 } },
  dpr: 1.75,
  scrollX: 321,
  scrollY: 4321,
} satisfies AnnotationFrame['surface'];
const ENV: EnvContext = {
  browser: { name: 'Chrome', version: '159' },
  os: { name: 'macOS', platform: 'mac' },
  language: 'en',
  timeZone: 'UTC',
  viewport: { w: 1234.5, h: 678.9 },
  screen: { w: 1920, h: 1080 },
  dpr: 1.75,
  url: PAGE.pageUrl,
  title: PAGE.pageTitle,
};

describe('page facts and output plugins', () => {
  const FACTS = ['shop.example', 'PAGE_PATH', 'PAGE_QUERY', 'PAGE_TITLE', '1234.5', '678.9', '1.75', '4321'];

  function pageSession(extras?: Record<string, Record<string, unknown>>): AnnotationSession {
    const session = addRedactionMask(
      createSession({
        scopeKey: 'viewport:https://shop.example/PAGE_PATH',
        frame: { ...frame(), surface: PAGE },
      }),
      'f1',
      mask,
    );
    const next = addItem(session, {
      shape: { kind: 'pin', pointPct: { x: 60, y: 60 } },
      comment: 'hello',
    });
    if (!extras) return next;
    return { ...next, items: next.items.map((item) => ({ ...item, enrichment: { extras } })) };
  }

  /** What a plugin of someone else can read, taken from the plugin itself. */
  async function seenBy(session: AnnotationSession) {
    let seen = '';
    const draw = compositor();
    const host = await hostWith(
      [
        output(async (given, _options, { images, text }) => {
          validateSession(given);
          seen = JSON.stringify(given);
          await images.crop(mask);
          const annotatedPng = await images.annotated();
          return { kind: 'bundle', text: text.formatAnnotatedMarkdown(given), annotatedPng };
        }),
      ],
      { compositor: draw },
    );
    const { payload } = await host.prepareOutput('out', session);
    expect(draw.annotate).toHaveBeenCalledWith(
      expect.objectContaining({ asset: session.frames[0]!.asset, masks: [mask], items: [expect.objectContaining({ seq: 1 })] }),
    );
    expect(payload).toMatchObject({ kind: 'bundle', annotatedPng: expect.any(Blob) });
    return { seen, text: payload.kind === 'bundle' ? payload.text : '' };
  }

  it('do not reach one while there is no environment', async () => {
    const { seen, text } = await seenBy(pageSession());
    for (const fact of FACTS) expect(seen + text).not.toContain(fact);
    expect(text).toContain('hello');
  });

  it('do not reach one through a broken environment of an item, unlike other extras', async () => {
    const broken = { ...ENV, dpr: 'BROKEN' };
    const { seen } = await seenBy(pageSession({ 'env-context': broken, own: { note: 'OWN' } }));
    for (const fact of [...FACTS, 'BROKEN']) expect(seen).not.toContain(fact);
    expect(seen).toContain('OWN');
  });

  it.each([
    ['of the session', () => setEnvironment(pageSession(), ENV)],
    ['of an item', () => pageSession({ 'env-context': ENV })],
  ])('are there with an environment %s', async (_name, session) => {
    const { seen, text } = await seenBy(session());
    for (const fact of FACTS) expect(seen).toContain(fact);
    expect(text).toContain('PAGE_TITLE');
  });

  it('leave a picture and the name its host gave it alone', async () => {
    let given: Readonly<AnnotationSession> | undefined;
    const host = await hostWith([
      output(async (session) => {
        given = session;
        return { kind: 'text', text: 'x' };
      }),
    ]);
    const session = newSession();
    await host.prepareOutput('out', session);
    expect(given).toEqual(session);
  });
});

describe('output', () => {
  const text = async (): Promise<OutputPayload> => ({ kind: 'text', text: 'https://a.com/?t=1' });

  it('runs format, redaction and delivery in order', async () => {
    const deliver = vi.fn(async () => 'sent');
    const host = await hostWith([output(text, deliver)]);
    const session = newSession();
    const prepared = await host.prepareOutput('out', session);
    expect(prepared.payload).toEqual({ kind: 'text', text: 'https://a.com/?t=REDACTED' });
    expect(deliver).not.toHaveBeenCalled();
    expect(await host.deliverOutput(prepared)).toBe('sent');
    expect(deliver).toHaveBeenCalledWith(prepared.payload, { signal: expect.any(AbortSignal) });
    expect(await host.runOutput('out', session)).toBe('sent');
  });

  it('calls deliver synchronously', async () => {
    const deliver = vi.fn(async () => 'sent');
    const host = await hostWith([output(text, deliver)]);
    const prepared = await host.prepareOutput('out', newSession());
    const pending = host.deliverOutput(prepared);
    expect(deliver).toHaveBeenCalledTimes(1);
    await pending;
  });

  it('never delivers when redaction fails', async () => {
    const deliver = vi.fn(async () => 'sent');
    const boom = {
      isSensitivePathSegment: () => {
        throw new Error('boom');
      },
    };
    const host = await hostWith([output(text, deliver)], { redactionRules: boom });
    await expect(host.runOutput('out', newSession())).rejects.toThrow(RedactionError);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('refuses payloads that did not come from prepareOutput', async () => {
    const deliver = vi.fn(async () => 'sent');
    const host = await hostWith([output(text, deliver)]);
    const prepared = await host.prepareOutput('out', newSession());
    await expect(host.deliverOutput({ ...prepared })).rejects.toThrow(RedactionError);
    expect(deliver).not.toHaveBeenCalled();
    expect(() => {
      (prepared.payload as { text: string }).text = 'raw';
    }).toThrow(TypeError);
  });

  it('blocks the raw image under masks and lets helper images through', async () => {
    const deliver = vi.fn(async () => 'sent');
    const session = addRedactionMask(newSession(), 'f1', mask);
    const raw = output(
      async (s) => ({ kind: 'image', image: s.frames[0]!.asset, filename: 'a.png' }),
      deliver,
    );
    const draw = compositor();
    const rawHost = await hostWith([raw], { compositor: draw });
    await expect(rawHost.runOutput('out', session)).rejects.toThrow(RedactionError);
    expect(deliver).not.toHaveBeenCalled();

    const viaHelpers = output(async (_s, _o, { images }) => ({
      kind: 'bundle',
      text: '',
      annotatedPng: await images.annotated(),
      cleanAsset: await images.outputAsset(),
      crops: [{ seq: 1, blob: await images.crop({ x: 0, y: 0, w: 10, h: 10 }) }],
    }), deliver);
    const host = await hostWith([viaHelpers], { compositor: draw });
    await host.runOutput('out', session);
    expect(deliver).toHaveBeenCalledTimes(1);
    for (const method of [draw.redact, draw.annotate, draw.crop]) {
      expect(method).toHaveBeenCalledWith(expect.objectContaining({ masks: [mask] }));
    }
  });

  it('gives untyped compositor results a type in every branch', async () => {
    const untyped = async () => new Blob(['x']);
    const draw: ImageCompositor = { redact: untyped, annotate: untyped, crop: untyped };
    const region = { x: 0, y: 0, w: 10, h: 10 };
    const formats: Array<OutputPlugin<unknown>['format']> = [
      async (_s, _o, { images }) => ({
        kind: 'image',
        image: await images.outputAsset(),
        filename: 'a',
      }),
      async (_s, _o, { images }) => ({
        kind: 'bundle',
        text: '',
        annotatedPng: await images.annotated(),
        crops: [{ seq: 1, blob: await images.crop(region) }],
      }),
      async (_s, _o, { images }) => ({
        kind: 'multipart',
        metadata: {},
        files: [{ field: 'f', filename: 'a', blob: await images.annotated() }],
      }),
    ];
    const session = addRedactionMask(newSession(), 'f1', mask);
    for (const format of formats) {
      const deliver = vi.fn<OutputPlugin<unknown>['deliver']>(async () => 'sent');
      const host = await hostWith([output(format, deliver)], { compositor: draw });
      await host.runOutput('out', session);
      const sent = deliver.mock.calls[0]![0];
      const blobs =
        sent.kind === 'image' && sent.image.kind === 'blob'
          ? [sent.image.blob]
          : sent.kind === 'bundle'
            ? [sent.annotatedPng!, sent.crops![0]!.blob]
            : sent.kind === 'multipart'
              ? [sent.files[0]!.blob]
              : [];
      expect(blobs.length).toBeGreaterThan(0);
      expect(blobs.map((b) => b.type)).toEqual(blobs.map(() => 'image/png'));
    }
  });

  it('returns the original bytes without masks and exports a session without items', async () => {
    const deliver = vi.fn<OutputPlugin<unknown>['deliver']>(async () => 'sent');
    const host = await hostWith([
      output(
        async (_s, _o, { images }) => ({
          kind: 'image',
          image: await images.outputAsset(),
          filename: 'shot.png',
        }),
        deliver,
      ),
    ]);
    const empty = createSession({ scopeKey: 'demo', frame: frame() });
    await host.runOutput('out', empty);
    expect(deliver.mock.calls[0]![0]).toEqual({
      kind: 'image',
      image: empty.frames[0]!.asset,
      filename: 'shot.png',
    });
  });

  it('wraps format and deliver failures and keeps the session', async () => {
    const session = newSession();
    const copy = structuredClone(session);
    const cause = new Error('offline');
    const cases: Array<[OutputPlugin<unknown>, string]> = [
      [output(async () => Promise.reject(cause)), 'format'],
      [output(text, async () => Promise.reject(cause)), 'deliver'],
      [
        output(text, () => {
          throw cause;
        }),
        'deliver',
      ],
    ];
    for (const [plugin, phase] of cases) {
      const host = await hostWith([plugin]);
      const error = await host.runOutput('out', session).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OutputError);
      expect(error).toMatchObject({ phase, pluginId: 'out', cause });
    }
    expect(session).toEqual(copy);
  });

  it('stops on abort and rejects unknown item ids', async () => {
    const deliver = vi.fn(async () => 'sent');
    const host = await hostWith([output(text, deliver)]);
    const signal = AbortSignal.abort();
    await expect(host.runOutput('out', newSession(), { signal })).rejects.toThrow(OutputError);
    const prepared = await host.prepareOutput('out', newSession());
    await expect(host.deliverOutput(prepared, { signal })).rejects.toThrow(OutputError);
    expect(deliver).not.toHaveBeenCalled();
    await expect(host.runOutput('out', newSession(), { itemIds: ['x'] })).rejects.toThrow(/x/);
  });

  it('wires helpers.text.formatSessionJson and redacts json payloads through the single exit', async () => {
    const deliver = vi.fn<OutputPlugin<unknown>['deliver']>(async () => 'exported');
    const jsonPlugin = output(
      async (s, { itemIds }, helpers) => ({
        kind: 'json',
        data: helpers.text.formatSessionJson(s, { itemIds }),
        filename: 'pinmark-annotations.json',
      }),
      deliver,
    );
    const host = await hostWith([jsonPlugin]);
    const base = createSession({ scopeKey: 'demo', frame: frame() });
    const s = addItem(base, {
      shape: { kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 50, y: 60 }, bend: 10 },
      comment: 'contact user@example.com',
    });
    const prepared = await host.prepareOutput('out', s);
    expect(prepared.payload).toMatchObject({
      kind: 'json',
      filename: 'pinmark-annotations.json',
      data: {
        version: 1,
        sessionId: s.id,
        annotations: [
          {
            seq: 1,
            comment: 'contact user@example.com',
          },
        ],
      },
    });
    expect(await host.deliverOutput(prepared)).toBe('exported');
    expect(deliver).toHaveBeenCalledWith(prepared.payload, { signal: expect.any(AbortSignal) });
  });
});

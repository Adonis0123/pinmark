import type { AnnotationSession } from '@ua/core';
import { addItem, setEnvironment } from '@ua/core';
import { describe, expect, it, vi } from 'vitest';
import {
  blobAsset,
  ENV,
  fakeCompositor,
  hostWith,
  JPEG_BYTES,
  linkAsset,
  mediaSession,
  pinned,
} from '../test/helpers.js';
import { createPixelResolver, createWebhookMultipart } from './index.js';
import { cropRegion } from './webhook-multipart.js';

const ID = 'webhook-multipart';
const SECRET_URL = 'https://hooks.example.com/services/s3cr3t';

function boxed(): AnnotationSession {
  return setEnvironment(
    addItem(pinned(mediaSession(blobAsset(JPEG_BYTES, 'image/jpeg'))), {
      shape: { kind: 'box', bboxPct: { x: 10, y: 10, w: 50, h: 20 } },
      comment: '框里太挤',
    }),
    ENV,
  );
}

async function setup(
  config: Record<string, string | number | boolean> = {},
  reply: typeof fetch = async () => new Response(null, { status: 204 }),
  compositor = fakeCompositor(),
) {
  const httpFetch = vi.fn<typeof fetch>(reply);
  const pixels = createPixelResolver(async () => {
    throw new TypeError('Failed to fetch');
  });
  const plugin = createWebhookMultipart({
    config: { url: SECRET_URL, ...config },
    httpFetch,
    pixels,
  });
  return { host: await hostWith([plugin], compositor), httpFetch };
}

function sent(httpFetch: { mock: { calls: Parameters<typeof fetch>[] } }) {
  const [url, init] = httpFetch.mock.calls[0]!;
  const form = init?.body as FormData;
  const files = [...form.entries()].flatMap(([field, value]) =>
    typeof value === 'string' ? [] : [[field, value.name, value.type]],
  );
  return {
    url,
    init: init!,
    files,
    metadata: JSON.parse(String(form.get('metadata'))) as Record<string, unknown>,
  };
}

describe('webhook-multipart', () => {
  it('posts metadata, untyped-asset MIME inference, and images under fixed field names', async () => {
    const untyped = await setup({ includeCrops: false });
    await untyped.host.runOutput(
      ID,
      pinned(
        mediaSession({
          kind: 'blob',
          blob: new Blob([JPEG_BYTES]),
          mime: 'image/jpeg',
          source: 'host-callback',
        }),
      ),
    );
    expect(sent(untyped.httpFetch).files[0]).toEqual(['image', 'image.jpg', 'image/jpeg']);

    const { host, httpFetch } = await setup();
    const session = boxed();
    expect(await host.runOutput(ID, session)).toEqual({ status: 204 });
    const { url, init, files, metadata } = sent(httpFetch);
    expect(url).toBe(SECRET_URL);
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' });
    expect(files).toEqual([
      ['image', 'image.jpg', 'image/jpeg'],
      ['annotated', 'annotated.png', 'image/png'],
      ['crop-1', 'crop-1.png', 'image/png'],
      ['crop-2', 'crop-2.png', 'image/png'],
    ]);
    expect(metadata).toMatchObject({
      version: 1,
      sessionId: session.id,
      createdAt: new Date(session.createdAt).toISOString(),
      annotations: [
        { seq: 1, position: '(x: 83%, y: 84.9%)', comment: '换个被子' },
        { seq: 2, shape: { kind: 'box' }, comment: '框里太挤' },
      ],
      images: ['image', 'annotated', 'crop-1', 'crop-2'],
      untrusted: { environment: { title: 'PAGE-TITLE' } },
    });
    expect(metadata.markdown).toContain('## Environment');
  });

  it('honours attachment switches, itemIds selection, and plain screenshots without annotations', async () => {
    const filtered = await setup({ includeCleanImage: false, includeCrops: false });
    const session = boxed();
    await filtered.host.runOutput(ID, session, { itemIds: [session.items[1]!.id] });
    expect(sent(filtered.httpFetch).files.map(([field]) => field)).toEqual(['annotated']);
    expect(sent(filtered.httpFetch).metadata.annotations).toHaveLength(1);

    const plain = await setup();
    await plain.host.runOutput(ID, mediaSession());
    expect(sent(plain.httpFetch).files.map(([field]) => field)).toEqual(['image', 'annotated']);
    expect(sent(plain.httpFetch).metadata.annotations).toEqual([]);
  });

  it('sends text alone for a linked image and sends nothing when a readable image cannot be drawn', async () => {
    const linked = await setup();
    await linked.host.runOutput(ID, pinned(mediaSession(linkAsset)));
    expect(sent(linked.httpFetch).files).toEqual([]);
    expect(sent(linked.httpFetch).metadata.images).toBe('unavailable');

    const compositor = fakeCompositor();
    compositor.annotate.mockRejectedValue(new Error('out of memory'));
    const broken = await setup({}, undefined, compositor);
    await expect(broken.host.runOutput(ID, boxed())).rejects.toMatchObject({ phase: 'format' });
    expect(broken.httpFetch).not.toHaveBeenCalled();
  });

  it('does not repeat page text that a mask hides', async () => {
    const { host, httpFetch } = await setup();
    const session = pinned(mediaSession(blobAsset(), [{ x: 80, y: 80, w: 10, h: 10 }]));
    const item = session.items[0]!;
    item.enrichment = {
      dom: {
        status: 'matched',
        capturedAt: 1,
        matches: [
          { tagName: 'p', cssSelector: 'p', confidence: 'high', textSnippet: 'HIDDEN-BALANCE' },
        ],
      },
    };
    await host.runOutput(ID, session);
    expect(JSON.stringify(sent(httpFetch).metadata)).not.toContain('HIDDEN-BALANCE');
  });

  it('fails on HTTP 400/404/500 without leaking the URL, and when unreachable', async () => {
    for (const status of [400, 404, 500]) {
      const { host } = await setup({}, async () => new Response('no', { status }));
      const error = await host.runOutput(ID, boxed()).catch((e: unknown) => e);
      expect(error, `HTTP ${status}`).toMatchObject({
        code: 'OUTPUT',
        phase: 'deliver',
        cause: { code: 'OUTPUT', message: `The webhook answered with HTTP ${status}` },
      });
      expect(String((error as Error).cause), `HTTP ${status} leak`).not.toContain('s3cr3t');
    }

    const unreachable = await setup({}, async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(unreachable.host.runOutput(ID, boxed())).rejects.toMatchObject({
      cause: { code: 'OUTPUT', message: expect.stringContaining('could not be reached') },
    });
  });

  it('cancels the request with the caller signal', async () => {
    const controller = new AbortController();
    let seen: AbortSignal | null | undefined;
    const { host } = await setup({}, (_url, init) => {
      seen = init?.signal;
      return new Promise((_resolve, reject) => {
        seen?.addEventListener('abort', () => reject(seen?.reason));
      });
    });
    const prepared = await host.prepareOutput(ID, boxed());
    const work = host.deliverOutput(prepared, { signal: controller.signal });
    controller.abort();
    await expect(work).rejects.toMatchObject({ code: 'OUTPUT' });
    expect(seen?.aborted).toBe(true);
  });

  it('is not usable without an address', async () => {
    await expect(setup({ url: '' })).rejects.toMatchObject({ code: 'PLUGIN' });
  });

  it('crops and serializes arrow annotations via arrowBoundsPct', async () => {
    const compositor = fakeCompositor();
    const { host, httpFetch } = await setup({ includeCleanImage: false }, undefined, compositor);
    const session = addItem(mediaSession(), {
      shape: { kind: 'arrow', fromPct: { x: 10, y: 50 }, toPct: { x: 60, y: 50 } },
      comment: 'Slide right',
    });
    await host.runOutput(ID, session);
    expect(compositor.crop).toHaveBeenCalledWith(
      expect.objectContaining({ region: { x: 10, y: 48, w: 50, h: 4 } }),
    );
    const { files, metadata } = sent(httpFetch);
    expect(files.map(([field]) => field)).toEqual(['annotated', 'crop-1']);
    expect(metadata.annotations).toEqual([
      expect.objectContaining({
        seq: 1,
        shape: { kind: 'arrow', fromPct: { x: 10, y: 50 }, toPct: { x: 60, y: 50 } },
        comment: 'Slide right',
      }),
    ]);
  });
});

describe('cropRegion', () => {
  it('computes bounded crop regions for pin, box, and arrow shapes', () => {
    const cases = [
      [{ kind: 'pin', pointPct: { x: 50, y: 50 } }, { x: 38, y: 38, w: 24, h: 24 }],
      [{ kind: 'pin', pointPct: { x: 0, y: 100 } }, { x: 0, y: 76, w: 24, h: 24 }],
      [{ kind: 'box', bboxPct: { x: 10, y: 20, w: 30, h: 40 } }, { x: 10, y: 20, w: 30, h: 40 }],
      [{ kind: 'box', bboxPct: { x: 100, y: 50, w: 0, h: 0 } }, { x: 96, y: 48, w: 4, h: 4 }],
      [
        { kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 60, y: 50 } },
        { x: 10, y: 20, w: 50, h: 30 },
      ],
      [
        { kind: 'arrow', fromPct: { x: 10, y: 50 }, toPct: { x: 60, y: 50 } },
        { x: 10, y: 48, w: 50, h: 4 },
      ],
      [
        { kind: 'arrow', fromPct: { x: 20, y: 50 }, toPct: { x: 60, y: 50 }, bend: 25 },
        { x: 20, y: 50, w: 40, h: 10 },
      ],
      [
        { kind: 'arrow', fromPct: { x: 99, y: 99 }, toPct: { x: 100, y: 100 } },
        { x: 96, y: 96, w: 4, h: 4 },
      ],
    ] as const;
    for (const [shape, region] of cases) {
      expect(cropRegion(shape), JSON.stringify(shape)).toEqual(region);
    }
  });
});

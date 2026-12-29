import type { AnnotationFrame, AnnotationSession, ImageCompositor } from '@ua/core';
import { addItem, addRedactionMask, createAttachment, createPluginHost, createSession } from '@ua/core';
import { createPixelResolver, withLazyPixels } from '@ua/plugins-builtin';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SendResult } from './send-output.js';
import { createSendOutput, SEND_OUTPUT_ID } from './send-output.js';

/** Begins like a real one, because downloads that do not are refused. */
const png = (name: string) =>
  new Blob([Uint8Array.from(`\x89PNG\r\n\x1a\n${name}`, (c) => c.charCodeAt(0))], { type: 'image/png' });
const drawn = png('drawn');
const local: AnnotationFrame['asset'] = {
  kind: 'blob',
  blob: png('original'),
  mime: 'image/png',
  source: 'original-media',
};
const linked: AnnotationFrame['asset'] = {
  kind: 'url',
  url: 'https://cdn.example/a.png?token=s3cret',
  reason: 'cors',
};

function sessionOf(asset: AnnotationFrame['asset'], attachments: SessionAttachments = []) {
  const session = createSession({
    scopeKey: 'k',
    frame: {
      id: 'f',
      surface: { kind: 'media', mediaType: 'image', naturalW: 800, naturalH: 600 },
      asset,
      redactionMasks: [],
    },
  });
  const shape = { kind: 'pin' as const, pointPct: { x: 12, y: 34 } };
  return addItem(session, { shape, comment: 'Make it green', attachments });
}
type SessionAttachments = Awaited<ReturnType<typeof createAttachment>>[];

const dispose: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(dispose.splice(0).map((run) => run()));
});

async function hostWith(onSend: (result: SendResult) => unknown, annotate: ImageCompositor['annotate'] = async () => drawn) {
  const compositor = { redact: async () => drawn, annotate, crop: async () => drawn };
  const host = createPluginHost({
    host: 'sdk',
    plugins: [createSendOutput(onSend)],
    compositor: compositor satisfies ImageCompositor,
  });
  dispose.push(() => host.dispose());
  await host.setup();
  return {
    prepare: (session: AnnotationSession) => host.prepareOutput(SEND_OUTPUT_ID, session),
    deliver: host.deliverOutput,
  };
}

describe('createSendOutput', () => {
  it('hands over the text, the numbered image and an empty list', async () => {
    const onSend = vi.fn();
    const { prepare, deliver } = await hostWith(onSend);
    const prepared = await prepare(sessionOf(local));
    expect(onSend).not.toHaveBeenCalled();
    const work = deliver(prepared);
    // Still inside the click: the callback may need the user activation.
    expect(onSend).toHaveBeenCalledTimes(1);
    await work;
    const result: SendResult = onSend.mock.calls[0]![0];
    expect(result.text).toContain('Make it green');
    expect(result.image).toBe(drawn);
    expect(result.attachments).toEqual([]);
  });

  /** The real chain up to the drawing itself, which happy-dom cannot do. */
  const drawing = (fetchImage: () => Promise<Blob>, draw: () => Promise<Blob>) => {
    const pixels = createPixelResolver(fetchImage);
    return withLazyPixels({ redact: draw, annotate: draw, crop: draw }, pixels).annotate;
  };

  it('sends the text alone, without the secret, when a linked image cannot be read', async () => {
    const onSend = vi.fn();
    const refused = drawing(() => Promise.reject(new TypeError('Failed to fetch')), async () => drawn);
    const { prepare, deliver } = await hostWith(onSend, refused);
    await deliver(await prepare(sessionOf(linked)));
    const result: SendResult = onSend.mock.calls[0]![0];
    expect(result.image).toBeNull();
    expect(result.text).toContain('Make it green');
    expect(result.text).not.toContain('s3cret');
  });

  it('takes a refusal by the compositor or a canvas SecurityError for what it is', async () => {
    const cases: Array<[string, Record<string, string>]> = [
      ['the compositor of this repository', { code: 'IMAGE_UNREADABLE', reason: 'tainted' }],
      ['a canvas', { name: 'SecurityError' }],
    ];
    for (const [name, marks] of cases) {
      const refusal = Object.assign(new Error('no'), marks);
      const { prepare } = await hostWith(vi.fn(), () => Promise.reject(refusal));
      const { payload } = await prepare(sessionOf(linked));
      expect(payload, name).not.toHaveProperty('annotatedPng');
    }
  });

  it('reports failed draw/decode of readable pixels and recovers instead of silently dropping the image', async () => {
    const cases: Array<[string, Record<string, string>]> = [
      ['encoding', {}],
      ['decoding', { code: 'IMAGE_UNREADABLE', reason: 'decode' }],
    ];
    for (const [name, marks] of cases) {
      const draw = vi.fn(async () => drawn);
      draw.mockRejectedValueOnce(Object.assign(new Error('out of memory'), marks));
      const annotate = drawing(async () => png('downloaded'), draw);
      const { prepare } = await hostWith(vi.fn(), annotate);
      await expect(prepare(sessionOf(linked)), name).rejects.toMatchObject({ phase: 'format' });
      expect((await prepare(sessionOf(linked))).payload, name).toHaveProperty('annotatedPng', drawn);
    }

    const { prepare } = await hostWith(vi.fn(), () => Promise.reject(new Error('no memory')));
    await expect(prepare(sessionOf(local))).rejects.toMatchObject({ phase: 'format' });
  });

  it('passes the masks on and only accepts the redrawn image', async () => {
    const onSend = vi.fn();
    const annotate = vi.fn(async () => drawn);
    const { prepare, deliver } = await hostWith(onSend, annotate);
    const mask = { x: 0, y: 0, w: 5, h: 5 };
    await deliver(await prepare(addRedactionMask(sessionOf(local), 'f', mask)));
    expect(annotate).toHaveBeenCalledWith(expect.objectContaining({ masks: [mask] }));
    expect(onSend.mock.calls[0]![0].image).toBe(drawn);
  });

  it('names reference images as the text does', async () => {
    const onSend = vi.fn();
    const { prepare, deliver } = await hostWith(onSend);
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const blob = new File([bytes], 'bob@corp.com.png', { type: 'image/png' });
    await deliver(await prepare(sessionOf(local, [await createAttachment({ blob })])));
    const { text, attachments }: SendResult = onSend.mock.calls[0]![0];
    expect(attachments.map(({ filename }) => filename)).toEqual(['ref-1-1.png']);
    expect(text).toContain('ref-1-1.png');
    expect(attachments[0]!.blob.size).toBe(bytes.length);
  });

  it('fails the delivery when the host rejects, and delivers again', async () => {
    const onSend = vi.fn().mockRejectedValueOnce(new Error('offline'));
    const { prepare, deliver } = await hostWith(onSend);
    const prepared = await prepare(sessionOf(local));
    await expect(deliver(prepared)).rejects.toMatchObject({ code: 'OUTPUT', phase: 'deliver' });
    await expect(deliver(prepared)).resolves.toBeUndefined();
  });

  it('runs the callback once while it is pending', async () => {
    let finish = () => {};
    const onSend = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { prepare, deliver } = await hostWith(onSend);
    const first = deliver(await prepare(sessionOf(local)));
    const again = await prepare(sessionOf(local));
    await expect(deliver(again)).rejects.toMatchObject({ code: 'OUTPUT', phase: 'deliver' });
    expect(onSend).toHaveBeenCalledTimes(1);
    finish();
    await first;
    const next = deliver(again);
    finish();
    await next;
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it('stays locked after abort until callback settles and does not start when already aborted', async () => {
    let finish = () => {};
    const signals: AbortSignal[] = [];
    const onSend = vi.fn((_result: SendResult, { signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return new Promise<void>((resolve) => (finish = resolve));
    });
    const plugin = createSendOutput(onSend);
    const leaving = new AbortController();
    const payload = { kind: 'bundle' as const, text: 'x' };
    const first = plugin.deliver(payload, { signal: leaving.signal });
    leaving.abort(new Error('left'));
    expect(signals[0]!.aborted).toBe(true);
    const { signal } = new AbortController();
    await expect(plugin.deliver(payload, { signal })).rejects.toMatchObject({ phase: 'deliver' });
    finish();
    await expect(first).rejects.toThrow('left');
    const next = plugin.deliver(payload, { signal });
    finish();
    await expect(next).resolves.toBeUndefined();

    const skipped = vi.fn();
    const aborted = AbortSignal.abort(new Error('left'));
    await expect(createSendOutput(skipped).deliver({ kind: 'bundle', text: 'x' }, { signal: aborted })).rejects.toThrow('left');
    expect(skipped).not.toHaveBeenCalled();
  });
});

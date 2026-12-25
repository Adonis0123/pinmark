import type { AnnotationSession } from '@ua/core';
import { addItem, createAttachment } from '@ua/core';
import { describe, expect, it, vi } from 'vitest';
import {
  bytesOf,
  fakeClipboard,
  hostWith,
  JPEG_BYTES,
  mediaSession,
  pinned,
  PNG_BYTES,
} from '../test/helpers.js';
import type { ClipboardAction, SaveFile } from './index.js';
import {
  createAiClipboardSom,
  createImageEditPrompt,
  createScreenshotExport,
  createWebhookMultipart,
} from './index.js';

const QUILT = new Uint8Array([...PNG_BYTES, 1, 2, 3]);
const BUTTON = new Uint8Array([...JPEG_BYTES, 9, 8]);
const image = (bytes: Uint8Array<ArrayBuffer>, type: string) =>
  createAttachment({ blob: new File([bytes], '/Users/bob/bob@corp.com.png', { type }) });
const IMAGES = [await image(QUILT, 'image/png'), await image(BUTTON, 'image/jpeg')];

/** Annotation 1 has no reference image, annotation 2 has two. */
const session = (): AnnotationSession =>
  addItem(pinned(mediaSession(), 'plain'), {
    shape: { kind: 'pin', pointPct: { x: 10, y: 20 } },
    comment: '换成这种花色',
    attachments: IMAGES,
  });
const FILES = [
  ['ref-2-1.png', [...QUILT]],
  ['ref-2-2.jpg', [...BUTTON]],
];

function sink() {
  const saveFile = vi.fn<SaveFile>();
  const saved = () =>
    Promise.all(saveFile.mock.calls.map(async ([blob, name]) => [name, await bytesOf(blob)]));
  return { clipboard: fakeClipboard(), saveFile, saved };
}

describe('image-edit-prompt with reference images', () => {
  it('copies the text, saves the files it names and previews both', async () => {
    const { clipboard, saveFile, saved } = sink();
    const plugin = createImageEditPrompt({ clipboard, saveFile });
    const host = await hostWith([plugin]);
    const prepared = await host.prepareOutput(plugin.id, session());
    const shown = plugin.outgoing!(prepared.payload);
    expect(shown).toMatchObject({
      kind: 'bundle',
      attachments: [{ filename: 'ref-2-1.png' }, { filename: 'ref-2-2.jpg' }],
    });
    expect(shown).not.toHaveProperty('cleanAsset');
    await host.deliverOutput(prepared);
    expect(clipboard.writeText.mock.calls[0]![0]).toContain(
      '换成这种花色 [reference images: ref-2-1.png, ref-2-2.jpg]',
    );
    expect(await saved()).toEqual(FILES);
  });

  it('saves nothing when the copy is refused, so a retry does not double the files', async () => {
    const { clipboard, saveFile } = sink();
    clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    const host = await hostWith([createImageEditPrompt({ clipboard, saveFile })]);
    const prepared = await host.prepareOutput('image-edit-prompt', session());
    await expect(host.deliverOutput(prepared)).rejects.toThrow();
    expect(saveFile).not.toHaveBeenCalled();
    await host.deliverOutput(prepared);
    expect(saveFile).toHaveBeenCalledTimes(2);
  });
});

describe('ai-clipboard-som with reference images', () => {
  const run = async (action: ClipboardAction) => {
    const out = sink();
    const plugin = createAiClipboardSom({ ...out, config: { action }, now: () => 0 });
    const host = await hostWith([plugin]);
    const prepared = await host.prepareOutput(plugin.id, session());
    await host.deliverOutput(prepared);
    return { ...out, shown: plugin.outgoing!(prepared.payload), saved: await out.saved() };
  };

  it('copy-text saves the reference images and lists them in the user section', async () => {
    const { clipboard, shown, saved } = await run('copy-text');
    expect(saved).toEqual(FILES);
    expect(shown).toMatchObject({ kind: 'bundle', attachments: [{ seq: 2 }, { seq: 2 }] });
    expect(shown).not.toHaveProperty('annotatedPng');
    const [user = ''] = clipboard.writeText.mock.calls[0]![0].split('## Untrusted');
    expect(user).toContain('- Reference image: ref-2-1.png\n   - Reference image: ref-2-2.jpg');
  });

  it('download saves them next to the numbered image', async () => {
    const { shown, saved } = await run('download');
    expect(saved.map(([name]) => name)).toEqual([
      expect.stringMatching(/^pinmark-.*\.png$/),
      'ref-2-1.png',
      'ref-2-2.jpg',
    ]);
    expect(shown).toMatchObject({ annotatedPng: expect.any(Blob), attachments: [{}, {}] });
  });

  it('copy-png sends the numbered image alone', async () => {
    const { clipboard, shown, saved } = await run('copy-png');
    expect(clipboard.writePng).toHaveBeenCalledTimes(1);
    expect(saved).toEqual([]);
    expect(shown).not.toHaveProperty('attachments');
  });
});

it('webhook-multipart uploads them as files and refers to them by field', async () => {
  const httpFetch = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
  const config = { url: 'https://hooks.example.com/x', includeCrops: false };
  const host = await hostWith([createWebhookMultipart({ config, httpFetch })]);
  await host.runOutput('webhook-multipart', session());
  const form = httpFetch.mock.calls[0]![1]!.body;
  if (!(form instanceof FormData)) throw new Error('Expected a form');
  const files = [...form.entries()].flatMap(([field, value]) =>
    typeof value === 'string' ? [] : [{ field, file: value }],
  );
  expect(files.map(({ field, file }) => [field, file.name, file.type])).toEqual([
    ['image', 'image.png', 'image/png'],
    ['annotated', 'annotated.png', 'image/png'],
    ['attachment_2_1', 'ref-2-1.png', 'image/png'],
    ['attachment_2_2', 'ref-2-2.jpg', 'image/jpeg'],
  ]);
  expect(await bytesOf(files[2]!.file)).toEqual([...QUILT]);
  const metadata = String(form.get('metadata'));
  expect(JSON.parse(metadata)).toMatchObject({
    annotations: [{ seq: 1 }, { seq: 2, referenceImages: ['attachment_2_1', 'attachment_2_2'] }],
    images: ['image', 'annotated'],
  });
  expect(JSON.parse(metadata).annotations[0]).not.toHaveProperty('referenceImages');
  expect(metadata).not.toContain('bob');
});

it('screenshot-export leaves them out', async () => {
  const { clipboard, saveFile } = sink();
  const host = await hostWith([createScreenshotExport({ clipboard, saveFile })]);
  const { payload } = await host.prepareOutput('screenshot-export', session());
  expect(payload.kind).toBe('image');
  expect(payload).not.toHaveProperty('attachments');
});

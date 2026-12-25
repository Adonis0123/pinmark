import type {
  AnnotationFrame,
  AnnotationSession,
  EnvContext,
  ImageCompositor,
  OutputPlugin,
  PluginHost,
  RedactionRules,
} from '@ua/core';
import {
  addItem,
  applyEnrichment,
  createAttachment,
  createPluginHost,
  createSession,
} from '@ua/core';
import { blackoutPixels } from '@ua/browser';
import { createBrowserSetup } from '@ua/plugins-builtin';
import type { AnnotatorHandle, OutputRoles } from '@ua/ui';
import { mountAnnotator } from '@ua/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Last line of defence: the real UI with the real plugins. Only the clipboard, the download link
 * and the canvas are replaced, because those are where data leaves or where Node has no pixels.
 */

const SECRET = 'SECRETVALUE';
const LEAK = `/invite#session=${SECRET}`;
const ORIGINAL = 'ORIGINAL-PIXELS';
const MASK = { x: 10, y: 10, w: 20, h: 5 };
const ENV: EnvContext = {
  browser: { name: 'Chrome', version: '159' },
  os: { name: 'macOS', platform: 'MacIntel' },
  language: 'zh-CN',
  timeZone: 'Asia/Shanghai',
  viewport: { w: 800, h: 600 },
  screen: { w: 1920, h: 1080 },
  dpr: 2,
  url: `https://shop.example${LEAK}`,
  title: `Join ${LEAK}`,
};

/** Writes down what was drawn, so that a test can tell the redrawn picture from the original. */
const compositor: ImageCompositor = {
  redact: async ({ masks }) => drawn('redact', masks),
  annotate: async ({ masks, items }) => drawn(`annotate ${items.length}`, masks),
  crop: async ({ masks }) => drawn('crop', masks),
};
const drawn = (what: string, masks: readonly object[]) =>
  new Blob([`${what} masks=${JSON.stringify(masks)}`], { type: 'image/png' });

const viewportFrame = (redactionMasks = [MASK]): AnnotationFrame => ({
  id: 'f',
  surface: {
    kind: 'viewport',
    pageUrl: `https://shop.example${LEAK}`,
    pageTitle: `Join ${LEAK}`,
    geometry: { bitmapW: 1600, bitmapH: 1200, cssRect: { x: 0, y: 0, w: 800, h: 600 } },
    dpr: 2,
    scrollX: 0,
    scrollY: 0,
  },
  asset: {
    kind: 'blob',
    blob: new Blob([ORIGINAL], { type: 'image/png' }),
    mime: 'image/png',
    source: 'browser-screenshot',
  },
  redactionMasks,
});

function annotated(): AnnotationSession {
  let session = createSession({ scopeKey: 's', frame: viewportFrame() });
  for (const [x, comment] of [[40, 'first'], [70, 'second']] as const) {
    session = addItem(session, { shape: { kind: 'pin', pointPct: { x, y: 50 } }, comment });
  }
  const { id, revision } = session.items[0]!;
  const result = applyEnrichment(session, {
    itemId: id,
    baseRevision: revision,
    pluginId: 'dom-hybrid-enricher',
    patch: {
      dom: {
        status: 'matched',
        capturedAt: 1,
        matches: [
          { tagName: 'a', cssSelector: '#join', confidence: 'high', textSnippet: `Open ${LEAK}` },
        ],
      },
    },
  });
  if (!result.applied) throw new Error('The fixture could not be enriched');
  return result.session;
}

/** Everything that reached the clipboard or the download folder. */
let sent: Array<{ via: 'clipboard' | 'download'; blob: Blob; name?: string }>;
let host: PluginHost;
let handle: AnnotatorHandle;
let ui: ShadowRoot;

type OpenOptions = {
  redactionRules?: Partial<RedactionRules>;
  /** Added to the built-in plugins. */
  plugin?: OutputPlugin;
  outputs?: OutputRoles;
  httpFetch?: typeof fetch;
  compositor?: ImageCompositor;
};

async function open(session: AnnotationSession, options: OpenOptions = {}) {
  const { redactionRules, plugin, outputs, httpFetch } = options;
  const { plugins } = createBrowserSetup({
    ...(httpFetch && {
      ports: { httpFetch },
      settings: {
        'webhook-multipart': { enabled: true, config: { url: 'http://localhost:4335/hook' } },
      },
    }),
  });
  host = createPluginHost({
    host: 'sdk',
    plugins: plugin ? [...plugins, plugin] : plugins,
    compositor: options.compositor ?? compositor,
    ...(redactionRules && { redactionRules }),
  });
  const { failed } = await host.setup();
  expect(failed).toEqual([]);
  handle = mountAnnotator(document.body, {
    host: 'sdk',
    frame: session.frames[0]!,
    initialSession: session,
    pluginHost: host,
    environment: ENV,
    // The edit prompt holds no page data at all, so it could not show a missing redaction.
    outputs: outputs ?? { send: 'ai-clipboard-som' },
  });
  ui = document.querySelector('pinmark-annotator')!.shadowRoot!;
  ui.querySelector('.media img')!.dispatchEvent(new Event('load'));
}

const button = (name: string) => {
  const found = [...ui.querySelectorAll('button')].find(
    (b) => b.textContent === name || b.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button "${name}"`);
  return found;
};
const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
/** The main button of the toolbar is named after what the chosen output does. */
const sendButton = () => ui.querySelector<HTMLButtonElement>('.capsule .btn.primary')!;

const PATHS: Record<string, () => Promise<void>> = {
  'Copy text': () => exportWith('Copy text'),
  'Copy numbered image': () => exportWith('Copy numbered image'),
  'Download image, copy Markdown': () => exportWith('Download image, copy Markdown'),
  Send: send,
  'Send, then copy the image': async () => {
    await send();
    // The step after a copy ignores the second half of a double click.
    await settle(450);
    [...ui.querySelectorAll('button')].find((b) => b.textContent === 'Copy image')?.click();
    await settle();
  },
};
async function send() {
  sendButton().click();
  await settle();
  // Reads "Try again" when nothing could be prepared; pressing it must not send anything either.
  ui.querySelector<HTMLButtonElement>('.preview footer .btn.primary')!.click();
  await settle();
}
async function exportWith(label: string) {
  button('Export').click();
  button(label).click();
  await settle();
}

const texts = () =>
  Promise.all(sent.filter(({ blob }) => blob.type === 'text/plain').map(({ blob }) => blob.text()));
const pictures = () =>
  Promise.all(sent.filter(({ blob }) => blob.type === 'image/png').map(({ blob }) => blob.text()));

beforeEach(() => {
  sent = [];
  const blobs = new Map<string, Blob>();
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    const url = `blob:test/${blobs.size}`;
    blobs.set(url, blob as Blob);
    return url;
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    sent.push({ via: 'download', blob: blobs.get(this.href)!, name: this.download });
  });
  vi.stubGlobal(
    'ClipboardItem',
    class {
      constructor(readonly data: Record<string, Blob | Promise<Blob>>) {}
    },
  );
  const clipboard = {
    // Like the browser: nothing is written before every pending part has arrived.
    write: async (items: Array<{ data: Record<string, Blob | Promise<Blob>> }>) => {
      const parts = await Promise.all(items.flatMap(({ data }) => Object.values(data)));
      sent.push(...parts.map((blob) => ({ via: 'clipboard' as const, blob })));
    },
    writeText: async (text: string) => {
      sent.push({ via: 'clipboard', blob: new Blob([text], { type: 'text/plain' }) });
    },
  };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
});

afterEach(async () => {
  handle.destroy();
  await host.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('what leaves the page', () => {
  const EXPECTED: Record<string, { texts: number; pictures: number }> = {
    'Copy text': { texts: 1, pictures: 0 },
    'Copy numbered image': { texts: 0, pictures: 1 },
    'Download image, copy Markdown': { texts: 1, pictures: 1 },
    Send: { texts: 1, pictures: 0 },
    'Send, then copy the image': { texts: 1, pictures: 1 },
  };

  it.each(Object.keys(PATHS))('%s sends redacted text and redrawn pictures', async (path) => {
    await open(annotated());
    await PATHS[path]!();
    const [text, images] = [await texts(), await pictures()];
    expect({ texts: text.length, pictures: images.length }).toEqual(EXPECTED[path]);
    for (const value of text) {
      expect(value).not.toContain(SECRET);
      // Proof that the page data was really in there and lost only its secret.
      expect(value.match(/\/invite/g)!.length).toBeGreaterThanOrEqual(3);
      expect(value).toContain('1. (x: 40%, y: 50%) first');
      expect(value).toContain('2. (x: 70%, y: 50%) second');
    }
    for (const value of images) expect(value).toBe(`annotate 2 masks=${JSON.stringify([MASK])}`);
  });

  it('shows and sends the redrawn picture in the preview, never the original', async () => {
    await open(annotated());
    const deliver = vi.spyOn(host, 'deliverOutput');
    await PATHS.Send!();
    const { payload } = deliver.mock.calls[0]![0];
    if (payload.kind !== 'bundle') throw new Error('Expected a bundle');
    expect(await payload.annotatedPng!.text()).toContain(JSON.stringify([MASK]));
    expect(payload.text).not.toContain(SECRET);
  });

  it.each(['Copy screenshot', 'Download screenshot'])('%s leaves the mask on', async (label) => {
    await open(annotated());
    await exportWith(label);
    expect(await pictures()).toEqual([`redact masks=${JSON.stringify([MASK])}`]);
  });

  it.each(Object.keys(PATHS))('%s sends nothing when the redaction fails', async (path) => {
    const isSensitivePathSegment = vi.fn(() => {
      throw new Error('broken rule');
    });
    await open(annotated(), { redactionRules: { isSensitivePathSegment } });
    await PATHS[path]!();
    expect(isSensitivePathSegment).toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(ui.querySelector('.notice, .problem:not([hidden])')?.textContent).toBeTruthy();
  });
});

/** The built-in formatter redacts on its own already. These cases have only the exit of core. */
describe('what core stops when a plugin does not care', () => {
  const careless = (useOriginal: boolean): OutputPlugin => ({
    id: 'careless',
    kind: 'output',
    label: 'Careless',
    supports: ['sdk'],
    async format(session, _options, { images }) {
      const [frame] = session.frames;
      const dom = session.items[0]?.enrichment.dom;
      if (frame?.surface.kind !== 'viewport' || frame.asset.kind !== 'blob') throw new Error();
      const snippet = dom?.status === 'matched' ? dom.matches[0]?.textSnippet : undefined;
      return {
        kind: 'bundle',
        text: `${frame.surface.pageTitle} | ${snippet} | ${frame.surface.pageUrl}`,
        annotatedPng: useOriginal ? frame.asset.blob : await images.annotated(),
      };
    },
    deliver: async (payload) => {
      if (payload.kind !== 'bundle') throw new Error('Expected a bundle');
      sent.push({ via: 'clipboard', blob: new Blob([payload.text], { type: 'text/plain' }) });
      sent.push({ via: 'clipboard', blob: payload.annotatedPng! });
    },
  });
  const outputs = { send: 'careless', text: 'careless', annotated: 'careless' };

  it.each(Object.keys(PATHS))('%s: raw page text loses its secret', async (path) => {
    await open(annotated(), { plugin: careless(false), outputs });
    await PATHS[path]!();
    expect(sent.length).toBeGreaterThan(0);
    for (const value of await texts()) {
      expect(value.endsWith('Join /invite | Open /invite | https://shop.example/invite')).toBe(true);
      expect(value).not.toContain(SECRET);
    }
    for (const value of await pictures()) expect(value).toContain(JSON.stringify([MASK]));
  });

  it.each(Object.keys(PATHS))('%s: the original picture blocks everything', async (path) => {
    await open(annotated(), { plugin: careless(true), outputs });
    await PATHS[path]!();
    expect(sent).toEqual([]);
  });

  it('webhook: neither the metadata nor the files hold anything hidden', async () => {
    const httpFetch = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    await open(annotated(), { httpFetch, outputs: { send: 'webhook-multipart' } });
    await PATHS.Send!();
    const form = httpFetch.mock.calls[0]![1]!.body as FormData;
    const metadata = String(form.get('metadata'));
    expect(metadata).toContain('https://shop.example/invite');
    expect(metadata).not.toContain(SECRET);
    const files = [...form.values()].filter((value) => typeof value !== 'string');
    expect(files.length).toBe(4);
    for (const file of files) expect(await file.text()).toContain(JSON.stringify([MASK]));
  });
});

describe('a session without annotations', () => {
  it('exports the screenshot with its environment, redacted', async () => {
    await open(createSession({ scopeKey: 's', frame: viewportFrame([]) }));
    expect(sendButton().disabled).toBe(true);
    await PATHS['Download image, copy Markdown']!();
    expect(await pictures()).toEqual(['annotate 0 masks=[]']);
    const [text] = await texts();
    expect(text).toContain('## Environment');
    expect(text).toContain('Asia/Shanghai');
    expect(text).not.toContain(SECRET);
  });

  it('copies the untouched screenshot when nothing has to be hidden', async () => {
    await open(createSession({ scopeKey: 's', frame: viewportFrame([]) }));
    await exportWith('Copy screenshot');
    expect(await pictures()).toEqual([ORIGINAL]);
  });
});

describe('reference images of the user', () => {
  const PRIVATE_NAMES = ['/Users/bob/bob@corp.com quilt.png', 'C:\\Users\\bob\\button.jpg'];
  const BYTES = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]),
    new Uint8Array([255, 216, 255, 0, 7, 7]),
  ];
  const TYPES = ['image/png', 'image/jpeg'];

  async function withReferences(): Promise<AnnotationSession> {
    return addItem(annotated(), {
      shape: { kind: 'pin', pointPct: { x: 20, y: 80 } },
      comment: 'third',
      attachments: await Promise.all(
        BYTES.map((bytes, i) =>
          createAttachment({ blob: new File([bytes], PRIVATE_NAMES[i]!, { type: TYPES[i]! }) }),
        ),
      ),
    });
  }
  const isReference = ({ name }: { name?: string }) => name?.startsWith('ref-') === true;
  const LEAVES: Record<string, boolean> = {
    'Copy text': false,
    'Copy numbered image': false,
    'Download image, copy Markdown': true,
    Send: true,
    'Send, then copy the image': true,
  };

  it.each(Object.keys(PATHS))('%s keeps every promise at once', async (path) => {
    await open(await withReferences());
    await PATHS[path]!();
    const references = sent.filter(isReference);
    expect(references.map(({ name }) => name)).toEqual(
      LEAVES[path] ? ['ref-3-1.png', 'ref-3-2.jpg'] : [],
    );
    for (const [i, { blob }] of references.entries()) {
      expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([...BYTES[i]!]);
      expect('name' in blob).toBe(false);
    }
    // The picture of the page is still the redrawn one.
    const own = sent.filter((entry) => !isReference(entry) && entry.blob.type === 'image/png');
    for (const { blob } of own) {
      expect(await blob.text()).toBe(`annotate 3 masks=${JSON.stringify([MASK])}`);
    }
    for (const text of await texts()) {
      expect(text).not.toContain(SECRET);
      expect(text).toContain('3. (x: 20%, y: 80%) third\n   - Reference image: ref-3-1.png');
    }
    const everything = [...(await texts()), ...sent.map(({ name }) => name ?? '')].join('\n');
    for (const part of ['bob', 'corp', 'quilt', 'button']) expect(everything).not.toContain(part);
  });
});

/** The compositor above only writes down what it was asked to do. This one works on pixels. */
describe('pixels under a mask', () => {
  const SIZE = { width: 20, height: 10 };
  const PIXELS = Uint8ClampedArray.from({ length: 20 * 10 * 4 }, (_, i) => 1 + ((i * 37) % 251));
  /** Whole pixels: columns 2 to 7, rows 2 to 5. */
  const AREA = { x: 10, y: 20, w: 30, h: 40 };
  const isMasked = (x: number, y: number) => x >= 2 && x < 8 && y >= 2 && y < 6;

  /** A "PNG" here is the bare RGBA buffer, so that a test can read it back. */
  const draw: ImageCompositor['redact'] = async ({ asset, masks }) => {
    if (asset.kind !== 'blob') throw new Error('No pixels');
    const pixels = new Uint8ClampedArray(await asset.blob.arrayBuffer());
    blackoutPixels(pixels, SIZE, masks);
    return new Blob([pixels], { type: 'image/png' });
  };
  const real: ImageCompositor = { redact: draw, annotate: draw, crop: draw };

  it.each(['Copy screenshot', 'Copy numbered image', 'Download image, copy Markdown'])(
    '%s: black inside, untouched outside',
    async (label) => {
      const frame = viewportFrame([AREA]);
      const blob = new Blob([PIXELS], { type: 'image/png' });
      const session = addItem(
        createSession({
          scopeKey: 's',
          frame: { ...frame, asset: { kind: 'blob', blob, mime: 'image/png', source: 'browser-screenshot' } },
        }),
        { shape: { kind: 'pin', pointPct: { x: 50, y: 50 } }, comment: 'c' },
      );
      await open(session, { compositor: real });
      await exportWith(label);
      const [picture] = sent.filter((entry) => entry.blob.type === 'image/png');
      const out = new Uint8Array(await picture!.blob.arrayBuffer());
      expect(out).toHaveLength(PIXELS.length);
      const wrong: string[] = [];
      for (let y = 0; y < SIZE.height; y++) {
        for (let x = 0; x < SIZE.width; x++) {
          const at = (y * SIZE.width + x) * 4;
          const expected = isMasked(x, y) ? [0, 0, 0, 255] : [...PIXELS.slice(at, at + 4)];
          if (String([...out.slice(at, at + 4)]) !== String(expected)) wrong.push(`${x},${y}`);
        }
      }
      expect(wrong).toEqual([]);
    },
  );
});

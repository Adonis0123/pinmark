// @vitest-environment happy-dom
import type { AnnotationSession, DomEnrichment, EnvContext, PreparedOutput } from '@ua/core';
import { mountAnnotator } from '@ua/ui';
import { PLUGIN_CATALOG } from '@ua/plugins-builtin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PNG } from '../../test/fake-chrome.js';
import type { PixelStore } from '../pixel-store.js';
import type { MountAnnotator, MountAnnotatorOptions } from '../ports.js';
import { startCanvas } from './app.js';

/**
 * With a switch off, nothing it stands for may leave, through any output. Every value is one that
 * occurs nowhere else, so that it is recognized wherever it turns up.
 */
const ID = '0b8f8a52-6f0e-4d0e-9a43-0f1a2b3c4d5e';
/** By chance an id or the time in a file name has the digits of a resolution. Here both always do. */
const SESSION_ID = '28831726-2883-4172-8172-288317262883';
const NOW = new Date(2026, 11, 25, 17, 26, 28);
const factsOf = (from: 'now' | 'old'): EnvContext => ({
  browser: { name: `Browser-${from}`, version: `159.7.${from}` },
  os: { name: `System-${from}`, platform: `Platform-${from}`, version: `27.9.${from}` },
  language: `lang-${from}`,
  timeZone: `Zone-${from}`,
  viewport: { w: 1309.09, h: 783.636 },
  screen: { w: 1921.5, h: 1081.5 },
  dpr: 2.2025,
  pageZoom: 1.0875,
  url: `https://shop.example/env-path-${from}?q=1`,
  title: `Env title ${from}`,
});
const surface = {
  kind: 'viewport' as const,
  pageUrl: 'https://shop.example/surface-path?q=1',
  pageTitle: 'Surface title',
  geometry: { bitmapW: 2883, bitmapH: 1726, cssRect: { x: 0, y: 0, w: 1309.09, h: 783.636 } },
  dpr: 2.2025,
  scrollX: 0,
  scrollY: 4321.5,
};
const PAGE = {
  url: ['shop.example', 'surface-path', 'env-path-now'],
  title: ['Surface title', 'Env title now'],
  browser: ['Browser-now', '159.7.now'],
  system: ['System-now', 'Platform-now', '27.9.now'],
  'language and time zone': ['lang-now', 'Zone-now'],
  'viewport size': ['1309.09', '783.636'],
  resolution: ['1921.5', '1081.5', '2883', '1726'],
  DPR: ['2.2025'],
  zoom: ['1.0875'],
  scroll: ['4321.5'],
};
const domOf = (from: 'now' | 'old'): DomEnrichment => ({
  status: 'matched',
  capturedAt: 1,
  matches: [
    {
      tagName: 'button',
      cssSelector: `main > .selector-${from}`,
      confidence: 'high',
      ariaLabel: `Label ${from}`,
      textSnippet: `Snippet ${from}`,
    },
  ],
});
const ELEMENT = ['selector-now', 'Label now', 'Snippet now'];
/** Whatever is switched on now, a restored session may not bring back what was collected earlier. */
const OLD_FACTS = ['Browser-old', 'System-old', 'Zone-old', 'lang-old', 'env-path-old', 'Env title old'];

const OUTPUTS = PLUGIN_CATALOG.filter(
  ({ kind, status, supports }) =>
    kind === 'output' && status === 'ready' && supports.includes('extension'),
).map(({ id }) => id);
/** These two never had page data in them. */
const WITHOUT_PAGE_DATA = ['image-edit-prompt', 'screenshot-export'];

type Switches = { environment: boolean; elements: boolean };

/** The real canvas, plugins and annotator, with one annotation. */
async function annotate(switches: Switches, start: 'fresh' | 'restored') {
  const picture = async () => new Blob([PNG], { type: 'image/png' });
  let options!: MountAnnotatorOptions;
  let getSession!: () => AnnotationSession;
  const collecting: Promise<unknown>[] = [];
  const mount: MountAnnotator = (container, given) => {
    options = given;
    const initialSession = { ...given.initialSession!, id: SESSION_ID };
    const stale: AnnotationSession = {
      ...initialSession,
      environment: factsOf('old'),
      items: [
        {
          id: 'i1',
          frameId: ID,
          seq: 1,
          shape: { kind: 'pin', pointPct: { x: 50, y: 50 } },
          comment: 'too close',
          createdAt: 1,
          revision: 0,
          enrichment: { dom: domOf('now'), extras: { 'env-context': factsOf('old') } },
        },
      ],
    };
    const handle = mountAnnotator(container, {
      ...given,
      initialSession: start === 'restored' ? stale : initialSession,
      pluginHost: {
        ...given.pluginHost,
        enrichItem: (request) => {
          const work = given.pluginHost.enrichItem(request);
          collecting.push(work);
          return work;
        },
      },
    });
    getSession = handle.getSession;
    return handle;
  };
  const root = document.createElement('div');
  document.body.replaceChildren(root);
  await startCanvas({
    root,
    captureId: ID,
    // The service worker leaves the environment out as well. Here it does not, on purpose.
    sendMessage: async ({ type }) =>
      type === 'claim-capture'
        ? { ok: true, surface, sensitiveRects: [], environment: factsOf('now') }
        : { ok: true, dom: domOf('now') },
    pixels: { take: picture } as unknown as PixelStore,
    compositor: { redact: picture, annotate: picture, crop: picture },
    mountAnnotator: mount,
    settings: {
      load: async () => ({
        plugins: {
          'env-context': { enabled: switches.environment },
          'dom-hybrid-enricher': { enabled: switches.elements },
          'webhook-multipart': { enabled: true, config: { url: 'https://hooks.test/x' } },
        },
      }),
    },
  });
  if (start === 'fresh') {
    const layer = root.querySelector('pinmark-annotator')!.shadowRoot!;
    layer.querySelector('.media img')!.dispatchEvent(new Event('load'));
    for (const type of ['pointerdown', 'pointerup']) {
      layer.querySelector('.surface')!.dispatchEvent(
        new PointerEvent(type, { clientX: 100, clientY: 100, isPrimary: true, pointerId: 1 }),
      );
    }
    const field = layer.querySelector('textarea')!;
    field.value = 'too close';
    field.dispatchEvent(new Event('input'));
    [...layer.querySelectorAll('button')]
      .find((button) => button.getAttribute('aria-label') === 'Save annotation')!
      .click();
    // With the switch off as well: whatever is collected all the same has to have arrived by now.
    await vi.waitFor(() => expect(collecting).not.toHaveLength(0));
  }
  await Promise.all(collecting);
  return { pluginHost: options.pluginHost, session: getSession() };
}

/** All that is text in a payload: prompt, metadata and file names. Without the id and the time. */
const wordsOf = ({ payload }: PreparedOutput) =>
  JSON.stringify(payload)
    .replaceAll('\\"', '"')
    .replaceAll(SESSION_ID, '')
    .replace(/pinmark-\d{8}-\d{6}\.png/, '');

describe('what each output contains', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  const cases = (['fresh', 'restored'] as const).flatMap((start) =>
    [true, false].flatMap((environment) =>
      [true, false].map((elements) => ({ start, environment, elements })),
    ),
  );

  it.each(cases)(
    '$start session, environment $environment, elements $elements',
    async ({ start, ...switches }) => {
      const { pluginHost, session } = await annotate(switches, start);
      // A new output is in this table by itself.
      expect(pluginHost.list('output').map(({ id }) => id).sort()).toEqual([...OUTPUTS].sort());
      for (const id of OUTPUTS) {
        const words = wordsOf(await pluginHost.prepareOutput(id, session));
        const hasPageData = !WITHOUT_PAGE_DATA.includes(id);
        const found = (values: readonly string[]) => values.filter((value) => words.includes(value));
        for (const [name, values] of Object.entries(PAGE)) {
          const expected = hasPageData && switches.environment ? values : [];
          expect(found(values), `${id}: ${name}`).toEqual(expected);
        }
        const elements = hasPageData && switches.elements ? ELEMENT : [];
        expect(found(ELEMENT), `${id}: elements`).toEqual(elements);
        expect(found(OLD_FACTS), `${id}: collected earlier`).toEqual([]);
        if (id !== 'screenshot-export') expect(words).toContain('too close');
      }
    },
  );
});

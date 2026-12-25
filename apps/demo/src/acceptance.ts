import type { AnnotationSession } from '@ua/core';
import { createBrowserSetup, createMemoryStorage } from '@ua/plugins-builtin';
import type { Annotator, LanguageOption } from '@ua/sdk/custom';
import { createAnnotator } from '@ua/sdk/custom';
import { controls, withDemoControls, withSlowDrawing } from './demo-controls.js';
import { openTrap } from './focus-trap.js';
import { hostSnapshot } from './host-snapshot.js';
import { createOutbox } from './outbox.js';
import { createWorkbench } from './workbench.js';

function get<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Missing ${selector}`);
  return el;
}

const FITS = ['contain', 'cover', 'fill', 'none', 'scale-down'] as const;
get('.fits').append(
  ...FITS.map((fit) => {
    const figure = document.createElement('figure');
    const img = new Image();
    img.id = `fit-${fit}`;
    img.src = '/images/card.png';
    img.alt = `object-fit: ${fit}`;
    img.style.objectFit = fit;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'plain';
    button.dataset.open = img.id;
    button.dataset.layout = 'inline';
    button.textContent = `标注 ${fit}`;
    figure.append(img, button);
    return figure;
  }),
);

const outbox = createOutbox(get('.outbox-body'));
const settings = get<HTMLFormElement>('#settings');
// Kept across annotators, so that reopening an image restores its draft. Disposing would empty it.
const memory = { ...createMemoryStorage(), dispose: undefined };
let current: Annotator | null = null;
let launches = 0;

type Launch = {
  layout?: 'fullscreen' | 'inline';
  /** The page shows the same picture several times; each copy keeps its own draft. */
  scopeKey: string;
  onSessionChange?: (session: AnnotationSession) => void;
  onClose?: (reason: 'sent' | 'dismissed') => void;
};

async function open(target: Element | Blob, launch: Launch): Promise<void> {
  const mine = ++launches;
  await current?.destroy();
  // Two images in a row: only the newest one gets a layer.
  if (mine !== launches) return;
  const values = new FormData(settings);
  const storage = values.get('storage');
  const setup = createBrowserSetup({
    settings: { 'indexeddb-history': { enabled: storage === 'history' } },
    historyDb: 'pinmark-demo',
  });
  const plugins = [hostSnapshot(), ...setup.plugins]
    .filter(({ kind }) => kind !== 'storage' || storage === 'history')
    .map((plugin) => withDemoControls(plugin, outbox.show));
  current = createAnnotator({
    plugins: storage === 'memory' ? [...plugins, memory] : plugins,
    compositor: withSlowDrawing(setup.compositor),
    environment: setup.environment,
    ...launch,
    language: values.get('language') as LanguageOption,
    outputs: { send: String(values.get('output')) },
    onActiveChange: (active) => document.body.toggleAttribute('data-annotating', active),
    onError: (error) => console.warn('Annotator could not open', error),
  });
  await current.open(target);
}

settings.addEventListener('change', () => {
  const values = new FormData(settings);
  controls.slow = values.has('slow');
  controls.failDelivery = values.has('fail');
});
// Browsers restore form fields on reload without firing `change`.
settings.dispatchEvent(new Event('change'));

document.addEventListener('click', (event) => {
  const button = event.target instanceof Element ? event.target.closest('button') : null;
  const id = button?.dataset.open;
  if (id !== undefined) {
    const layout = button?.dataset.layout === 'inline' ? 'inline' : 'fullscreen';
    void open(get(`#${id}`), { layout, scopeKey: `demo:${id}` });
  }
});

createWorkbench({
  root: get('#workbench'),
  sample: '/images/bedroom.png',
  // Another scene is in front, so an image pasted now is not meant for the workbench.
  isCovered: () =>
    document.body.hasAttribute('data-annotating') ||
    document.querySelector('dialog[open], .trap:not([hidden])') !== null,
  annotate: open,
});

const native = get<HTMLDialogElement>('#native');
get('#open-native').addEventListener('click', () => native.showModal());
get('#native [data-close]').addEventListener('click', () => native.close());
get('#open-trap').addEventListener('click', () => openTrap(get('#trap'), get('.trap-card')));

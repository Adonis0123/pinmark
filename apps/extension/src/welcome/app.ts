import { stringsFor as layerStringsFor } from '@ua/ui';
import type { LanguageOption, Strings } from '../strings.js';
import { stringsFor } from '../strings.js';
import type { StartPractice } from './practice.js';

export type WelcomeDeps = {
  root: HTMLElement;
  /** Address of the bundled picture and its size, which is reserved before it has loaded. */
  sample: { url: string; w: number; h: number };
  startPractice: StartPractice;
  /** Undefined when Chrome does not tell. */
  isPinned(): Promise<boolean | undefined>;
  /** As Chrome shows it. Empty when no key is assigned, e.g. because another extension has it. */
  shortcut(): Promise<string | undefined>;
  /** What the page and the layer on it speak. Default: `auto`. */
  language?: LanguageOption;
  /** What the menu of the page speaks, which is the language of the manifest. */
  menuLanguage: LanguageOption;
};

const DEFAULT_SHORTCUT = 'Alt+Shift+P';

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className !== '') element.className = className;
  element.append(...children);
  return element;
}

function createPracticeArea(
  { sample, startPractice }: WelcomeDeps,
  { language, welcome: { practice: words } }: Strings,
): HTMLElement {
  const marked = words.marked(layerStringsFor(language));
  const guide = make('p', 'guide');
  guide.setAttribute('role', 'status');
  const again = make('button', '', words.again);
  again.type = 'button';
  const stage = make('div', 'stage');
  stage.style.aspectRatio = `${sample.w} / ${sample.h}`;

  const show = (state: 'loading' | 'ready' | 'done' | 'error', text: string) => {
    stage.dataset.state = state;
    guide.textContent = text;
    again.hidden = state === 'loading' || state === 'ready';
  };

  async function start(): Promise<void> {
    show('loading', words.loading);
    const image = make('img');
    image.alt = words.sample;
    image.width = sample.w;
    image.height = sample.h;
    image.src = sample.url;
    stage.replaceChildren(image);
    try {
      await image.decode();
      await startPractice(
        image,
        {
          change: ({ items }) => show('ready', items.length > 0 ? marked : words.start),
          close: (reason) => {
            show('done', reason === 'sent' ? words.sent : words.closed);
            again.focus({ preventScroll: true });
          },
        },
        language,
      );
      show('ready', words.start);
    } catch {
      show('error', words.failed);
    }
  }
  again.addEventListener('click', () => void start());
  void start();
  return make('section', 'practice', make('div', 'guide-row', guide, again), stage);
}

function createSteps(
  { isPinned, shortcut, menuLanguage }: WelcomeDeps,
  { welcome: { steps: words } }: Strings,
): HTMLElement {
  const menu = words.menu(stringsFor(menuLanguage).action.menu);
  const pressing = (keys: string) => {
    const [before, after] = words.shortcut;
    return [before, make('kbd', '', keys), after];
  };
  const keys = make('li', '', ...pressing(DEFAULT_SHORTCUT));
  void shortcut()
    .catch(() => undefined)
    .then((assigned) => {
      if (assigned) keys.replaceChildren(...pressing(assigned));
      if (assigned !== '') return;
      const [before, after] = words.noShortcut;
      keys.replaceChildren(before, make('code', '', 'chrome://extensions/shortcuts'), after);
    });

  const pin = make('p', 'pin', make('strong', '', words.pinFirst), words.pinHow);
  pin.hidden = true;
  const checkPin = async () => {
    pin.hidden = (await isPinned().catch(() => undefined)) !== false;
  };
  void checkPin();
  // The pin is set in a bubble of the browser, and closing it brings the focus back here.
  window.addEventListener('focus', () => void checkPin());

  return make(
    'section',
    'steps',
    make('h2', '', words.heading),
    make('ul', '', make('li', '', words.icon), keys, make('li', '', menu)),
    pin,
    make('p', 'limits', words.limits),
  );
}

export function renderWelcome(deps: WelcomeDeps): void {
  const words = stringsFor(deps.language);
  document.documentElement.lang = words.locale;
  document.title = words.welcome.title;
  deps.root.replaceChildren(
    make('h1', '', words.welcome.heading),
    createPracticeArea(deps, words),
    createSteps(deps, words),
  );
}

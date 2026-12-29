import { DEFAULT_ATTACHMENT_LIMITS } from '@ua/core';
import { createAttachmentTray, stringsFor, TRAY_CSS } from '@ua/ui/attachment-tray';
import type { ComposerOptions } from '@ua/ui/composer';
import { COMPOSER_CSS, createComposer } from '@ua/ui/composer';

const sheet = new CSSStyleSheet();
sheet.replaceSync(COMPOSER_CSS + TRAY_CSS);
document.adoptedStyleSheets = [sheet];

const { signal: always } = new AbortController();

const backdropSelect = document.querySelector<HTMLSelectElement>('#backdrop');
const themeSelect = document.querySelector<HTMLSelectElement>('#composer-theme');
const syncDemoChrome = () => {
  document.documentElement.dataset.backdrop = backdropSelect?.value === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.composerTheme = themeSelect?.value === 'dark' ? 'dark' : 'light';
};
backdropSelect?.addEventListener('change', syncDemoChrome, { signal: always });
themeSelect?.addEventListener('change', syncDemoChrome, { signal: always });
syncDemoChrome();

function mount(id: string, options: ComposerOptions) {
  const composer = createComposer(options);
  document.getElementById(id)!.append(composer.el);
  return composer;
}
const say = (id: string, text: string) => {
  document.querySelector(`output[for="${id}"]`)!.textContent = text;
};

function button(label: string, path: string, tone?: 'danger'): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'composer-tool';
  el.title = label;
  el.setAttribute('aria-label', label);
  if (tone) el.dataset.tone = tone;
  el.innerHTML = `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
  return el;
}

const limit: ComposerOptions['limit'] = {
  max: 200,
  counter: (count, max) => `${count} / ${max}`,
  tooLong: (count, max) => `Too long by ${count - max} characters.`,
};

function mountNewNote(): ReturnType<typeof mount> {
  const id = 'new-note';
  // One life per note, so that its images go with it.
  const life = new AbortController();
  const { signal } = life;
  const next = () => {
    life.abort();
    composer.el.remove();
    mountNewNote().focus();
  };
  const attach = button('Attach image', 'M4 14l3.6-3.4 2.6 2.4 2.6-2.8 3.4 3.4M3.5 4h13v12h-13zM7.6 8h.1');
  const picker = document.createElement('input');
  Object.assign(picker, { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  const tray = createAttachmentTray({
    initial: [],
    limits: { ...DEFAULT_ATTACHMENT_LIMITS, maxPerItem: 3 },
    strings: stringsFor('en').images,
    signal,
    onStep: (step) => composer.addStep(step),
    onChange: () => composer.refresh(),
  });
  const composer = mount(id, {
    labels: {
      placeholder: 'Add a note',
      name: 'New note',
      submit: 'Save note',
      submitText: 'Save',
      shortcutHint: '↵ Save · ⇧↵ Line',
      drop: 'Drop images to attach them',
      waiting: 'Saves as soon as the image is ready',
    },
    limit,
    canSubmit: (text) => tray.whenReady() ?? (text !== '' || !tray.isEmpty()),
    slots: { leading: [attach], below: [...tray.els, picker] },
    onSubmit: ({ text }) => {
      say(id, `Saved: ${text || '(images only)'}`);
      next();
    },
    onCancel: next,
    onFiles: tray.add,
    signal,
  });
  attach.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    tray.add([...(picker.files ?? [])]);
    picker.value = '';
    composer.focus();
  });
  return composer;
}

function mountExistingNote(): void {
  const id = 'edit-note';
  const text = 'Make the cushion green, and keep the light as it is.';
  const remove = button(
    'Delete note',
    'M4 5.8h12M8 5.5V4h4v1.5M5.5 6l.7 10h7.6l.7-10M8.4 8.8v4.6M11.6 8.8v4.6',
    'danger',
  );
  let saved = text;
  const composer = mount(id, {
    text,
    labels: {
      placeholder: 'Add a note',
      name: 'Existing note',
      submit: 'Save changes',
      submitText: 'Save',
      shortcutHint: '↵ Save · ⇧↵ Line',
    },
    header: { badge: '1', target: 'div.hero-card', hint: 'Esc cancel' },
    limit,
    slots: { trailing: [remove] },
    signal: always,
    onSubmit: ({ text: next, isDirty }) => {
      say(id, isDirty ? `Saved: ${next}` : 'Nothing changed');
      saved = next;
      composer.reset(saved);
    },
    onCancel: () => {
      say(id, composer.getState().isDirty ? 'Changes dropped' : 'Nothing changed');
      composer.reset(saved);
    },
  });
  remove.addEventListener('click', () => {
    composer.el.remove();
    say(id, 'Deleted');
  });
}

function mountPlainEntry(): void {
  const id = 'plain-entry';
  const composer = mount(id, {
    labels: { placeholder: '写点什么，按回车保存', name: '一行输入', submit: '保存' },
    signal: always,
    onSubmit: ({ text }) => {
      say(id, `已保存：${text}`);
      composer.reset('');
    },
  });
}

mountNewNote();
mountExistingNote();
mountPlainEntry();

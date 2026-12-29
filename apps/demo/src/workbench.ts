import type { AnnotationSession } from '@ua/core';
import { imageFromClipboardEvent, imageFromDataTransfer, isEditable } from '@ua/sdk';
import { pace } from './demo-controls.js';

/** The local history keeps at most 50 MiB, reference images included. */
export const MAX_IMAGE_BYTES = 40 * 1024 * 1024;

type Picture = { file: Blob; url: string; w: number; h: number; scopeKey: string; count: number; sent: boolean };
type Source = 'paste' | 'drop' | 'choose';

export type WorkbenchOptions = {
  root: HTMLElement;
  /** Address of an image to try without having one at hand. */
  sample: string;
  /** True while something else on the page is in front of the workbench. */
  isCovered(): boolean;
  annotate(
    file: Blob,
    options: {
      scopeKey: string;
      onSessionChange(session: AnnotationSession): void;
      onClose(reason: 'sent' | 'dismissed'): void;
    },
  ): Promise<void>;
};

const NOT_AN_IMAGE: Record<Source, string> = {
  paste: '剪贴板里没有图片。先截图或复制一张图片，再按一次。',
  drop: '拖进来的不是图片。换一个 PNG、JPEG、WebP 或 GIF 文件。',
  choose: '选中的不是图片。换一个 PNG、JPEG、WebP 或 GIF 文件。',
};
const UNREADABLE = '这张图打不开，文件可能已损坏。换一张再试。';
const megabytes = (bytes: number) => `${Math.max(0.1, Number((bytes / 1024 / 1024).toFixed(1)))} MB`;
const pasteKey = () => (/mac|iphone|ipad/i.test(navigator.platform) ? '⌘V' : 'Ctrl+V');

const DROP_ICON =
  '<svg viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="9" width="34" height="30" rx="6"/><circle cx="17" cy="19" r="3"/><path d="m8 34 9.5-9 7 6.5 6-6L41 35"/></svg>';

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className !== '') el.className = className;
  el.append(...children);
  return el;
}

function button(label: string, isPrimary: boolean, run: () => void): HTMLButtonElement {
  const el = make('button', isPrimary ? 'plain primary' : 'plain', label);
  el.type = 'button';
  el.addEventListener('click', run);
  return el;
}

export function createWorkbench(options: WorkbenchOptions) {
  const bench = options.root.querySelector<HTMLElement>('.bench');
  if (!bench) throw new Error('Missing .bench');
  const life = new AbortController();
  const { signal } = life;

  let picture: Picture | null = null;
  let loading: AbortController | null = null;
  let problem: string | null = null;
  /** Waits for the answer whether it may replace a picture with unsent annotations. */
  let waiting: Blob | null = null;
  let images = 0;

  const picker = make('input');
  picker.type = 'file';
  picker.accept = 'image/*';
  picker.hidden = true;
  picker.addEventListener('change', () => {
    const [file] = picker.files ?? [];
    picker.value = '';
    if (file) receive(file, 'choose');
  });

  function render(): void {
    const parts: HTMLElement[] = [];
    if (problem !== null) {
      const line = make('p', 'bench-problem', problem);
      line.setAttribute('role', 'alert');
      parts.push(line);
    }
    if (waiting && picture) parts.push(question(picture));
    if (loading) {
      const block = make('div', 'bench-loading', make('span', '', '正在读取图片…'));
      block.setAttribute('role', 'status');
      parts.push(block);
    } else parts.push(picture ? stage(picture) : dropZone());
    bench!.dataset.state = loading ? 'loading' : picture ? 'ready' : 'empty';
    bench!.replaceChildren(...parts, picker);
  }

  function dropZone(): HTMLElement {
    const icon = make('span', 'bench-icon');
    icon.innerHTML = DROP_ICON;
    const zone = make(
      'button',
      'bench-zone',
      icon,
      make('strong', '', '把图片贴到这里'),
      make('span', '', '按 ', make('kbd', '', pasteKey()), ' 粘贴，把文件拖进来，或点这里选择'),
    );
    zone.type = 'button';
    zone.addEventListener('click', () => picker.click());
    const sample = button('用示例图试试', false, () => void trySample());
    return make('div', 'bench-empty', zone, make('div', 'row', sample));
  }

  function stage(current: Picture): HTMLElement {
    const { url, w, h, count, sent, file } = current;
    const img = make('img');
    img.src = url;
    img.alt = '贴进来的图片';
    img.width = w;
    img.height = h;
    const open = button(count > 0 ? '继续标注' : '标注', true, () => void annotate(current));
    const state = sent ? '已发送，内容在「发送结果」里' : count > 0 ? `${count} 条批注还没发送` : '还没有批注';
    const facts = make('span', 'bench-facts', `${w}×${h}，${megabytes(file.size)}。${state}`);
    return make(
      'div',
      'bench-stage',
      make('div', 'bench-picture', img),
      make('div', 'row', open, button('换一张', false, () => picker.click()), facts),
    );
  }

  function question({ count }: Picture): HTMLElement {
    const file = waiting!;
    const answer = (replace: boolean) => () => {
      waiting = null;
      if (replace) void load(file);
      else render();
    };
    const box = make(
      'div',
      'bench-question',
      make('p', '', `当前图片还有 ${count} 条批注没有发送。换图后它们会丢掉。`),
      make('div', 'row', button('换成新图', true, answer(true)), button('保留当前图', false, answer(false))),
    );
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-label', '换图确认');
    return box;
  }

  function fail(text: string): void {
    problem = text;
    waiting = null;
    render();
  }

  function receive(file: Blob | null, from: Source): void {
    if (!file?.type.startsWith('image/')) {
      fail(NOT_AN_IMAGE[from]);
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      const [size, limit] = [megabytes(file.size), megabytes(MAX_IMAGE_BYTES)];
      fail(`这张图有 ${size}，上限是 ${limit}。压缩或裁小一点再贴。`);
      return;
    }
    if (picture && picture.count > 0 && !picture.sent) {
      problem = null;
      waiting = file;
      render();
      bench!.querySelector<HTMLElement>('.bench-question button')?.focus();
      return;
    }
    void load(file);
  }

  /** The picture on screen stays until the new one has proved to be readable. */
  async function load(file: Blob): Promise<void> {
    loading?.abort();
    const run = new AbortController();
    loading = run;
    problem = null;
    render();
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.src = url;
    try {
      await Promise.all([img.decode(), pace(run.signal)]);
      run.signal.throwIfAborted();
    } catch {
      URL.revokeObjectURL(url);
      // A newer image or the end of the page took over.
      if (run.signal.aborted) return;
      loading = null;
      fail(UNREADABLE);
      return;
    }
    loading = null;
    if (picture) URL.revokeObjectURL(picture.url);
    const [w, h] = [img.naturalWidth, img.naturalHeight];
    picture = { file, url, w, h, scopeKey: `demo:workbench-${++images}`, count: 0, sent: false };
    render();
    await annotate(picture);
  }

  async function annotate(current: Picture): Promise<void> {
    await options.annotate(current.file, {
      scopeKey: current.scopeKey,
      onSessionChange: ({ items }) => {
        current.count = items.length;
        current.sent = false;
      },
      onClose: (reason) => {
        if (reason === 'sent') current.sent = true;
        if (current === picture) render();
      },
    });
  }

  async function trySample(): Promise<void> {
    try {
      const response = await fetch(options.sample, { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      receive(await response.blob(), 'choose');
    } catch {
      if (!signal.aborted) fail('示例图没有加载出来。检查网络后再点一次。');
    }
  }

  /** In view and nothing in front of it. Elsewhere the shortcut belongs to the page. */
  function isActive(): boolean {
    const { top, bottom } = options.root.getBoundingClientRect();
    return !options.isCovered() && bottom > 0 && top < window.innerHeight;
  }

  document.addEventListener(
    'paste',
    (event) => {
      if (event.defaultPrevented || !isActive() || isEditable(event.composedPath()[0])) return;
      const image = imageFromClipboardEvent(event);
      // Without an image there is nothing to take over, only something to say.
      if (image) event.preventDefault();
      receive(image, 'paste');
    },
    { signal },
  );
  const holdsFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') === true;
  // On the page, not the zone: a file dropped beside it would make the browser leave the page.
  document.addEventListener(
    'dragover',
    (event) => {
      if (!holdsFiles(event)) return;
      event.preventDefault();
      bench.toggleAttribute('data-drop', isActive());
    },
    { signal },
  );
  document.addEventListener(
    'dragleave',
    (event) => {
      if (event.relatedTarget === null) bench.removeAttribute('data-drop');
    },
    { signal },
  );
  document.addEventListener(
    'drop',
    (event) => {
      bench.removeAttribute('data-drop');
      if (!holdsFiles(event)) return;
      event.preventDefault();
      if (isActive()) receive(imageFromDataTransfer(event.dataTransfer), 'drop');
    },
    { signal },
  );

  render();
  return {
    receive,
    destroy(): void {
      life.abort();
      loading?.abort();
      if (picture) URL.revokeObjectURL(picture.url);
    },
  };
}

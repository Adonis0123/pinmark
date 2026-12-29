import type { Annotator, CreateAnnotatorOptions, ThemeOption } from '@ua/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOutbox } from './outbox.js';
import {
  classifyPageCaptureError,
  formatPageCaptureError,
  supportsDisplayMedia,
  SYNTHETIC_REQUEST_URL,
  SYNTHETIC_WARNING,
  triggerSyntheticDiagnostics,
} from './page-capture-state.js';
import type { QuickstartHandle } from './quickstart-app.js';
import { initQuickstart } from './quickstart-app.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

function renderQuickstartDom(): void {
  document.body.innerHTML = `
    <img id="photo" src="/images/room.png" width="1200" height="800" alt="Room" />
    <button id="send" type="button">Annotate and send</button>
    <button id="copy" type="button">Annotate and copy</button>
    <p id="copied"></p>
    <select id="backdrop">
      <option value="light">Light page</option>
      <option value="dark">Dark page</option>
    </select>
    <select id="theme">
      <option value="light">Light</option>
      <option value="dark">Dark</option>
      <option value="auto">Auto</option>
    </select>
    <input id="diagnostics" type="checkbox" />
    <button id="trigger-diagnostic" type="button">Trigger</button>
    <p id="diagnostic-status"></p>
    <button id="capture-page" type="button">Capture this page</button>
    <p id="page-status"></p>
    <div id="received"></div>
  `;
}

type FakeAnnotatorRecord = {
  options: CreateAnnotatorOptions;
  annotator: Annotator;
  open: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  setTheme: ReturnType<typeof vi.fn>;
};

function makeFakeFactory() {
  const created: FakeAnnotatorRecord[] = [];
  const createAnnotatorFn = vi.fn((options: CreateAnnotatorOptions = {}): Annotator => {
    let active = false;
    const open = vi.fn(async () => {
      active = true;
    });
    const close = vi.fn(async () => {
      active = false;
    });
    const destroy = vi.fn(async () => {
      active = false;
    });
    const setTheme = vi.fn((theme: ThemeOption) => (theme === 'dark' ? 'dark' : 'light'));
    const annotator: Annotator = {
      open,
      close,
      destroy,
      isActive: () => active,
      setTheme,
    };
    created.push({ options, annotator, open, close, destroy, setTheme });
    return annotator;
  });
  return { created, createAnnotatorFn };
}

let handle: QuickstartHandle | null = null;

afterEach(async () => {
  await handle?.destroy();
  handle = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('page-capture-state helpers', () => {
  it('detects getDisplayMedia availability safely', () => {
    expect(supportsDisplayMedia(undefined)).toBe(false);
    expect(supportsDisplayMedia({ mediaDevices: {} as MediaDevices })).toBe(false);
    expect(
      supportsDisplayMedia({
        mediaDevices: { getDisplayMedia: vi.fn() } as unknown as MediaDevices,
      }),
    ).toBe(true);
  });

  it('classifies direct and wrapped page capture errors', () => {
    const unsupported = Object.assign(new Error('nope'), { code: 'CAPTURE_UNSUPPORTED' });
    const wrappedWrongTab = new Error('capture failed', {
      cause: Object.assign(new Error('wrong'), { code: 'CAPTURE_WRONG_TAB' }),
    });
    const cancelled = new Error('capture failed', {
      cause: new DOMException('Permission denied', 'NotAllowedError'),
    });
    expect(classifyPageCaptureError(unsupported)).toBe('unsupported');
    expect(classifyPageCaptureError(wrappedWrongTab)).toBe('wrong-tab');
    expect(classifyPageCaptureError(cancelled)).toBe('cancelled');
    expect(classifyPageCaptureError(new Error('boom'))).toBe('failed');
    expect(formatPageCaptureError('unsupported', 'en')).toContain('getDisplayMedia');
    expect(formatPageCaptureError('cancelled', 'zh')).toContain('取消');
  });

  it('triggers synthetic warning and handles 404 or rejected fetch without throwing', async () => {
    const warn = vi.fn();
    const fetch404 = vi.fn<typeof fetch>(async () => new Response('missing', { status: 404 }));
    const res404 = await triggerSyntheticDiagnostics({ warn, fetchFn: fetch404 });
    expect(warn).toHaveBeenCalledWith(SYNTHETIC_WARNING);
    expect(fetch404).toHaveBeenCalledWith(SYNTHETIC_REQUEST_URL, {
      headers: { Accept: 'application/json' },
    });
    expect(res404.requestOutcome).toBe('HTTP 404');

    const fetchErr = vi.fn<typeof fetch>(async () => {
      throw new TypeError('offline');
    });
    const resErr = await triggerSyntheticDiagnostics({ warn, fetchFn: fetchErr });
    expect(resErr.requestOutcome).toBe('network error (status 0)');
  });
});

describe('quickstart app controls', () => {
  it('switches theme via setTheme and forwards theme to copy annotate()', async () => {
    renderQuickstartDom();
    const { created, createAnnotatorFn } = makeFakeFactory();
    const annotateFn = vi.fn(async () => 'sent' as const);

    handle = initQuickstart({
      createAnnotatorFn,
      annotateFn,
      navigator: { mediaDevices: { getDisplayMedia: vi.fn() } as unknown as MediaDevices },
    });

    const theme = document.querySelector<HTMLSelectElement>('#theme')!;
    const backdrop = document.querySelector<HTMLSelectElement>('#backdrop')!;
    expect(document.documentElement.dataset.backdrop).toBe('light');
    backdrop.value = 'dark';
    backdrop.dispatchEvent(new Event('change'));
    expect(document.documentElement.dataset.backdrop).toBe('dark');

    theme.value = 'dark';
    theme.dispatchEvent(new Event('change'));
    expect(created[0]!.setTheme).toHaveBeenCalledWith('dark');

    document.querySelector<HTMLButtonElement>('#copy')!.click();
    await flush();
    expect(annotateFn).toHaveBeenCalledWith(
      document.querySelector('#photo'),
      expect.objectContaining({ theme: 'dark' }),
    );
    expect(document.querySelector('#copied')!.textContent).toContain('Done.');
  });

  it('toggles diagnostics, triggers synthetic warning/404, and rebuilds annotator with builtins', async () => {
    renderQuickstartDom();
    const { created, createAnnotatorFn } = makeFakeFactory();
    const warn = vi.fn();
    const fetchFn = vi.fn<typeof fetch>(async () => new Response('', { status: 404 }));

    handle = initQuickstart({
      createAnnotatorFn,
      annotateFn: vi.fn(async () => 'dismissed' as const),
      navigator: { mediaDevices: { getDisplayMedia: vi.fn() } as unknown as MediaDevices },
      warn,
      fetchFn,
    });

    expect(created).toHaveLength(1);
    expect(created[0]!.options.builtins).toBeUndefined();

    document.querySelector<HTMLButtonElement>('#trigger-diagnostic')!.click();
    await flush();

    expect(document.querySelector<HTMLInputElement>('#diagnostics')!.checked).toBe(true);
    expect(created).toHaveLength(2);
    expect(created[0]!.destroy).toHaveBeenCalledTimes(1);
    expect(created[1]!.options.builtins).toEqual({
      'console-errors': { enabled: true },
      'failed-requests': { enabled: true },
    });
    expect(warn).toHaveBeenCalledWith(SYNTHETIC_WARNING);
    expect(document.querySelector('#diagnostic-status')!.textContent).toContain('HTTP 404');
  });

  it('shows clean unsupported state when getDisplayMedia is missing', async () => {
    renderQuickstartDom();
    const { created, createAnnotatorFn } = makeFakeFactory();

    handle = initQuickstart({
      createAnnotatorFn,
      annotateFn: vi.fn(async () => 'dismissed' as const),
      navigator: { mediaDevices: {} as MediaDevices },
    });

    const pageStatus = document.querySelector<HTMLElement>('#page-status')!;
    expect(pageStatus.dataset.tone).toBe('error');
    expect(pageStatus.textContent).toContain('getDisplayMedia');

    document.querySelector<HTMLButtonElement>('#capture-page')!.click();
    await flush();
    expect(created[0]!.open).not.toHaveBeenCalled();
  });

  it('handles user cancellation on page capture cleanly without leaving status modal open', async () => {
    renderQuickstartDom();
    const { created, createAnnotatorFn } = makeFakeFactory();

    handle = initQuickstart({
      createAnnotatorFn,
      annotateFn: vi.fn(async () => 'dismissed' as const),
      navigator: { mediaDevices: { getDisplayMedia: vi.fn() } as unknown as MediaDevices },
    });

    created[0]!.open.mockImplementationOnce(async () => {
      created[0]!.options.onError?.(new DOMException('User cancelled', 'NotAllowedError'));
    });

    document.querySelector<HTMLButtonElement>('#capture-page')!.click();
    await flush();

    expect(created[0]!.open).toHaveBeenCalledWith(document);
    expect(created[0]!.close).toHaveBeenCalledTimes(1);
    const pageStatus = document.querySelector<HTMLElement>('#page-status')!;
    expect(pageStatus.dataset.tone).toBe('error');
    expect(pageStatus.textContent).toContain('cancelled');
  });
});

describe('outbox structured JSON display', () => {
  it('renders formatted JSON payloads in a pre block', () => {
    const body = document.createElement('div');
    const outbox = createOutbox(body);
    outbox.show('Structured JSON', {
      kind: 'json',
      filename: 'pinmark.json',
      data: { version: 1, annotations: [{ seq: 1, comment: 'Check alignment' }] },
    });
    expect(body.querySelector('h3')!.textContent).toBe('Structured JSON');
    const pre = body.querySelector('pre');
    expect(pre).not.toBeNull();
    expect(pre!.textContent).toContain('"version": 1');
    expect(pre!.textContent).toContain('Check alignment');
  });
});

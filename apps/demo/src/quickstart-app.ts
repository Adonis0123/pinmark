import type { Annotator, BuiltinSettings, SendResult, ThemeOption } from '@ua/sdk';
import { annotate, createAnnotator } from '@ua/sdk';
import {
  classifyPageCaptureError,
  formatPageCaptureError,
  supportsDisplayMedia,
  triggerSyntheticDiagnostics,
} from './page-capture-state.js';

export type QuickstartDeps = {
  document?: Document;
  navigator?: Pick<Navigator, 'mediaDevices'>;
  createAnnotatorFn?: typeof createAnnotator;
  annotateFn?: typeof annotate;
  warn?: (...args: unknown[]) => void;
  fetchFn?: typeof fetch;
};

export type QuickstartHandle = {
  destroy(): Promise<void>;
};

const THEMES = new Set<ThemeOption>(['light', 'dark', 'auto']);

function asTheme(value: string): ThemeOption {
  return THEMES.has(value as ThemeOption) ? (value as ThemeOption) : 'light';
}

function diagnosticsBuiltins(enabled: boolean): BuiltinSettings | undefined {
  return enabled
    ? {
        'console-errors': { enabled: true },
        'failed-requests': { enabled: true },
      }
    : undefined;
}

function setStatus(el: HTMLElement | null, text: string, tone: 'idle' | 'ok' | 'error' = 'idle'): void {
  if (!el) return;
  el.textContent = text;
  if (tone === 'idle') el.removeAttribute('data-tone');
  else el.dataset.tone = tone;
}

export function initQuickstart(deps: QuickstartDeps = {}): QuickstartHandle {
  const doc = deps.document ?? document;
  const nav = deps.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  const makeAnnotator = deps.createAnnotatorFn ?? createAnnotator;
  const runAnnotate = deps.annotateFn ?? annotate;

  const photo = doc.querySelector<HTMLImageElement>('#photo');
  const sendBtn = doc.querySelector<HTMLButtonElement>('#send');
  const copyBtn = doc.querySelector<HTMLButtonElement>('#copy');
  const pageBtn = doc.querySelector<HTMLButtonElement>('#capture-page');
  const received = doc.querySelector<HTMLElement>('#received');
  const copied = doc.querySelector<HTMLElement>('#copied');
  const pageStatus = doc.querySelector<HTMLElement>('#page-status');
  const backdropSelect = doc.querySelector<HTMLSelectElement>('#backdrop');
  const themeSelect = doc.querySelector<HTMLSelectElement>('#theme');
  const diagnosticsToggle = doc.querySelector<HTMLInputElement>('#diagnostics');
  const triggerBtn = doc.querySelector<HTMLButtonElement>('#trigger-diagnostic');
  const diagnosticStatus = doc.querySelector<HTMLElement>('#diagnostic-status');

  if (!photo || !sendBtn || !copyBtn || !received || !copied) {
    throw new Error('Quick start page is missing required elements');
  }

  let currentTheme: ThemeOption = asTheme(themeSelect?.value ?? 'light');
  let diagnosticsEnabled = diagnosticsToggle?.checked ?? false;
  let activeSource: 'photo' | 'page' | null = null;
  let shownInRun = false;
  let pageErrorInRun = false;
  let pendingRebuild = false;
  let annotator: Annotator = buildAnnotator();

  function show({ text, image, attachments }: SendResult): void {
    const pictures = [image, ...attachments.map(({ blob }) => blob)].flatMap((blob) => {
      if (!blob) return [];
      const picture = new Image();
      picture.src = URL.createObjectURL(blob);
      picture.onload = () => URL.revokeObjectURL(picture.src);
      return [picture];
    });
    const markdown = doc.createElement('pre');
    markdown.textContent = text;
    received!.replaceChildren(
      ...(image ? [] : ['No image: its site does not allow reading the pixels.']),
      ...pictures,
      markdown,
    );
  }

  function buildAnnotator(): Annotator {
    const builtins = diagnosticsBuiltins(diagnosticsEnabled);
    return makeAnnotator({
      theme: currentTheme,
      ...(builtins && { builtins }),
      onSend: (result) => {
        show(result);
        shownInRun = true;
      },
      onClose: (reason) => {
        const source = activeSource;
        const sentToHandler = shownInRun;
        const hadPageError = pageErrorInRun;
        activeSource = null;
        shownInRun = false;
        pageErrorInRun = false;
        if (source === 'page' && !hadPageError) {
          if (reason === 'sent') {
            setStatus(
              pageStatus,
              sentToHandler
                ? 'Page annotations sent. See “What onSend received” below.'
                : 'Page annotations exported.',
              'ok',
            );
          } else {
            setStatus(pageStatus, 'Page annotator closed without sending.');
          }
        }
        if (sentToHandler) received?.scrollIntoView?.();
        if (pendingRebuild) {
          pendingRebuild = false;
          void rebuildAnnotator();
        }
      },
      onError: (error) => {
        if (activeSource === 'page') {
          const kind = classifyPageCaptureError(error);
          pageErrorInRun = true;
          setStatus(pageStatus, formatPageCaptureError(kind, 'en'), 'error');
          if (kind === 'cancelled' || kind === 'unsupported') {
            void annotator.close();
          }
          return;
        }
        console.error('Pinmark could not open the image.', error);
      },
    });
  }

  async function rebuildAnnotator(): Promise<void> {
    if (annotator.isActive()) {
      pendingRebuild = true;
      return;
    }
    const previous = annotator;
    annotator = buildAnnotator();
    await previous.destroy();
  }

  function updateDiagnosticIdleStatus(): void {
    setStatus(
      diagnosticStatus,
      diagnosticsEnabled
        ? 'Diagnostics on: buffering recent console warnings/errors and failed requests for Dev info and exports.'
        : 'Diagnostics off. Turn on to capture recent console warnings and failed requests.',
    );
  }

  function updatePageInitialStatus(): void {
    if (!supportsDisplayMedia(nav)) {
      setStatus(pageStatus, formatPageCaptureError('unsupported', 'en'), 'error');
      return;
    }
    setStatus(
      pageStatus,
      'Ready. Click “Capture this page” and choose this tab to try viewport capture, magnetic snapping, and the Retake bar.',
    );
  }

  const applyBackdrop = () => {
    const mode = backdropSelect?.value === 'dark' ? 'dark' : 'light';
    doc.documentElement.dataset.backdrop = mode;
  };

  const onThemeChange = () => {
    currentTheme = asTheme(themeSelect?.value ?? 'light');
    annotator.setTheme(currentTheme);
  };

  const onDiagnosticsChange = () => {
    diagnosticsEnabled = diagnosticsToggle?.checked ?? false;
    updateDiagnosticIdleStatus();
    void rebuildAnnotator();
  };

  const onTriggerDiagnostic = async () => {
    if (!diagnosticsEnabled) {
      diagnosticsEnabled = true;
      if (diagnosticsToggle) diagnosticsToggle.checked = true;
      await rebuildAnnotator();
      // Let host.setup() start the diagnostic collectors before firing synthetic events.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const result = await triggerSyntheticDiagnostics({
      ...(deps.warn && { warn: deps.warn }),
      ...(deps.fetchFn && { fetchFn: deps.fetchFn }),
    });
    setStatus(
      diagnosticStatus,
      `Triggered synthetic warning + failed request (${result.requestOutcome}). Open “Annotate and send” or “Capture this page” within 30s, place a mark, and inspect Dev info or Export → Copy JSON.`,
      'ok',
    );
  };

  const onSendClick = async () => {
    activeSource = 'photo';
    shownInRun = false;
    pageErrorInRun = false;
    await annotator.open(photo);
  };

  const onCopyClick = async () => {
    const builtins = diagnosticsBuiltins(diagnosticsEnabled);
    const reason = await runAnnotate(photo, {
      theme: currentTheme,
      ...(builtins && { builtins }),
    });
    // The picture follows the text as a second copy or as a download, and 'sent' covers both.
    copied.textContent =
      reason === 'sent'
        ? 'Done. The text was copied, and the picture was copied after it or downloaded. Put both into your AI chat.'
        : 'Closed before the text and the picture had both left.';
  };

  const onCapturePageClick = async () => {
    if (!supportsDisplayMedia(nav)) {
      setStatus(pageStatus, formatPageCaptureError('unsupported', 'en'), 'error');
      return;
    }
    activeSource = 'page';
    shownInRun = false;
    pageErrorInRun = false;
    setStatus(pageStatus, 'Waiting for browser tab selection…');
    await annotator.open(doc);
  };

  const life = new AbortController();
  const { signal } = life;

  backdropSelect?.addEventListener('change', applyBackdrop, { signal });
  themeSelect?.addEventListener('change', onThemeChange, { signal });
  diagnosticsToggle?.addEventListener('change', onDiagnosticsChange, { signal });
  triggerBtn?.addEventListener('click', () => void onTriggerDiagnostic(), { signal });
  sendBtn.addEventListener('click', () => void onSendClick(), { signal });
  copyBtn.addEventListener('click', () => void onCopyClick(), { signal });
  pageBtn?.addEventListener('click', () => void onCapturePageClick(), { signal });

  applyBackdrop();
  updateDiagnosticIdleStatus();
  updatePageInitialStatus();

  return {
    async destroy() {
      life.abort();
      await annotator.destroy();
    },
  };
}

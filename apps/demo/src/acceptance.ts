import {
  createConsoleErrorCollector,
  createFailedRequestCollector,
  findMagneticTarget,
} from '@ua/browser';
import type { AnnotationSession } from '@ua/core';
import { createBrowserSetup, createMemoryStorage } from '@ua/plugins-builtin';
import type { Annotator, LanguageOption, ThemeOption } from '@ua/sdk/custom';
import { createAnnotator } from '@ua/sdk/custom';
import { controls, withDemoControls, withSlowDrawing } from './demo-controls.js';
import { openTrap } from './focus-trap.js';
import { hostSnapshot } from './host-snapshot.js';
import { createOutbox } from './outbox.js';
import {
  classifyPageCaptureError,
  formatPageCaptureError,
  supportsDisplayMedia,
  triggerSyntheticDiagnostics,
} from './page-capture-state.js';
import { createWorkbench } from './workbench.js';

const DEMO_ORIGINS = [
  { port: 4331, section: '#no-cors', probeUrl: 'http://localhost:4331/room.png' },
  { port: 4332, section: '#iframe', probeUrl: 'http://localhost:4332/' },
] as const;

export const DEMO_ORIGINS_HINT =
  'Cross-origin demo servers (ports 4331/4332) are not running. Run `pnpm --filter @ua/demo origins` or `pnpm dev:acceptance`.';

export type MonitorOriginsOptions = {
  document?: Document;
  fetchFn?: typeof fetch;
  warn?: (...args: unknown[]) => void;
};

export function monitorCrossOriginHelpers(options: MonitorOriginsOptions = {}): {
  ready: Promise<void>;
  reportUnavailable: (port: 4331 | 4332) => void;
} {
  const doc = options.document ?? document;
  const fetchFn =
    options.fetchFn ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
  const warn = options.warn ?? ((...args: unknown[]) => console.warn(...args));
  const reported = new Set<number>();
  let warned = false;

  function reportUnavailable(port: 4331 | 4332): void {
    if (reported.has(port)) return;
    reported.add(port);
    if (!warned) {
      warned = true;
      warn(`[pinmark demo] ${DEMO_ORIGINS_HINT}`);
    }
    const entry = DEMO_ORIGINS.find((item) => item.port === port);
    const section = entry ? doc.querySelector<HTMLElement>(entry.section) : null;
    if (!section || section.querySelector('[data-origins-hint]') !== null) return;
    const note = doc.createElement('p');
    note.className = 'status-note';
    note.setAttribute('role', 'status');
    note.dataset.tone = 'error';
    note.dataset.originsHint = String(port);
    note.textContent =
      `本地跨域服务未启动（localhost:${port} 无法连接）。请运行 pnpm --filter @ua/demo origins 或 pnpm dev:acceptance。`;
    section.append(note);
  }

  const foreign = doc.querySelector<HTMLImageElement>('#foreign');
  if (foreign) {
    foreign.addEventListener('error', () => reportUnavailable(4331), { once: true });
  }

  const ready = fetchFn
    ? Promise.all(
        DEMO_ORIGINS.map(({ port, probeUrl }) =>
          fetchFn(probeUrl, { mode: 'no-cors', cache: 'no-store' }).then(
            () => undefined,
            () => reportUnavailable(port),
          ),
        ),
      ).then(() => undefined)
    : Promise.resolve();

  return { ready, reportUnavailable };
}

function get<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Missing ${selector}`);
  return el;
}

function initAcceptance(): void {
  const rawFetch = typeof fetch === 'function' ? fetch.bind(globalThis) : undefined;
  const origins = monitorCrossOriginHelpers({ ...(rawFetch && { fetchFn: rawFetch }) });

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
  const pageStatus = get<HTMLElement>('#page-status');
  const diagnosticStatus = get<HTMLElement>('#diagnostic-status');
  const diagnosticsCheckbox = settings.elements.namedItem('diagnostics') as HTMLInputElement | null;

  // Kept across annotators, so that reopening an image restores its draft. Disposing would empty it.
  const memory = { ...createMemoryStorage(), dispose: undefined };
  // Shared diagnostic collectors stay active while diagnostics is switched on so pre-open warnings/404s are captured.
  const consoleCollector = createConsoleErrorCollector({ maxEntries: 50, windowMs: 120_000 });
  const requestCollector = createFailedRequestCollector({ maxEntries: 50, windowMs: 120_000 });
  let diagnosticsOn = false;
  let current: Annotator | null = null;
  let launches = 0;

  function setNote(el: HTMLElement, text: string, tone: 'idle' | 'ok' | 'error' = 'idle'): void {
    el.textContent = text;
    if (tone === 'idle') el.removeAttribute('data-tone');
    else el.dataset.tone = tone;
  }

  function syncDiagnostics(enabled: boolean): void {
    if (enabled === diagnosticsOn) return;
    diagnosticsOn = enabled;
    if (enabled) {
      consoleCollector.start();
      requestCollector.start();
      setNote(diagnosticStatus, '诊断采集已开启：标注时会自动关联最近 30 秒内的控制台报错与失败请求。');
    } else {
      consoleCollector.stop();
      requestCollector.stop();
      setNote(diagnosticStatus, '诊断采集未开启。勾选上方“采集控制台与请求报错”后即可在开发信息面板与导出中查看。');
    }
  }

  type Launch = {
    layout?: 'fullscreen' | 'inline';
    /** The page shows the same picture several times; each copy keeps its own draft. */
    scopeKey: string;
    onSessionChange?: (session: AnnotationSession) => void;
    onClose?: (reason: 'sent' | 'dismissed') => void;
  };

  async function open(target: Element | Blob | Document, launch: Launch): Promise<void> {
    const mine = ++launches;
    await current?.destroy();
    // Two images in a row: only the newest one gets a layer.
    if (mine !== launches) return;
    const isPage = target === document;
    const values = new FormData(settings);
    const storage = values.get('storage');
    const diagnostics = values.has('diagnostics');
    const theme = (values.get('theme') as ThemeOption | null) ?? 'light';
    syncDiagnostics(diagnostics);

    const setup = createBrowserSetup({
      ports: diagnostics
        ? {
            consoleCollector: {
              start: () => consoleCollector.start(),
              stop: () => undefined,
              query: (q) => consoleCollector.query(q),
              clear: () => consoleCollector.clear(),
            },
            requestCollector: {
              start: () => requestCollector.start(),
              stop: () => undefined,
              query: (q) => requestCollector.query(q),
              clear: () => requestCollector.clear(),
            },
          }
        : {},
      settings: {
        'indexeddb-history': { enabled: storage === 'history' },
        'console-errors': { enabled: diagnostics },
        'failed-requests': { enabled: diagnostics },
      },
      historyDb: 'pinmark-demo',
    });
    const plugins = [hostSnapshot(), ...setup.plugins]
      .filter(({ kind }) => kind !== 'storage' || storage === 'history')
      .map((plugin) => withDemoControls(plugin, outbox.show));
    let hadPageError = false;
    current = createAnnotator({
      plugins: storage === 'memory' ? [...plugins, memory] : plugins,
      compositor: withSlowDrawing(setup.compositor),
      environment: setup.environment,
      ...launch,
      theme,
      language: values.get('language') as LanguageOption,
      outputs: { send: String(values.get('output')) },
      resolveMagneticTarget: (point) => {
        const ignoreHost = document.querySelector('pinmark-annotator') ?? undefined;
        return findMagneticTarget(point, { document, ...(ignoreHost && { ignoreHost }) });
      },
      onActiveChange: (active) => document.body.toggleAttribute('data-annotating', active),
      onClose: (reason) => {
        launch.onClose?.(reason);
        if (isPage && !hadPageError) {
          setNote(
            pageStatus,
            reason === 'sent' ? '整页标注已输出，可在右侧查看结果。' : '已关闭整页标注。',
            reason === 'sent' ? 'ok' : 'idle',
          );
        }
      },
      onError: (error) => {
        if (isPage) {
          hadPageError = true;
          const kind = classifyPageCaptureError(error);
          setNote(pageStatus, formatPageCaptureError(kind, 'zh'), 'error');
          if (kind === 'cancelled' || kind === 'unsupported') {
            void current?.close();
          }
          return;
        }
        if (target instanceof HTMLImageElement && target.id === 'foreign' && target.naturalWidth === 0) {
          origins.reportUnavailable(4331);
        }
        console.warn('Annotator could not open', error);
      },
    });
    await current.open(target);
  }

  settings.addEventListener('change', () => {
    const values = new FormData(settings);
    controls.slow = values.has('slow');
    controls.failDelivery = values.has('fail');
    syncDiagnostics(values.has('diagnostics'));
    const theme = (values.get('theme') as ThemeOption | null) ?? 'light';
    current?.setTheme(theme);
  });
  // Browsers restore form fields on reload without firing `change`.
  settings.dispatchEvent(new Event('change'));

  if (!supportsDisplayMedia()) {
    setNote(pageStatus, formatPageCaptureError('unsupported', 'zh'), 'error');
  } else {
    setNote(pageStatus, '就绪：点击“截取当前页面”并选择当前标签页，即可体验磁吸对齐与重新截屏条。');
  }
  if (!diagnosticsOn) {
    setNote(diagnosticStatus, '诊断采集未开启。勾选上方“采集控制台与请求报错”后即可在开发信息面板与导出中查看。');
  }

  get('#capture-page').addEventListener('click', () => {
    if (!supportsDisplayMedia()) {
      setNote(pageStatus, formatPageCaptureError('unsupported', 'zh'), 'error');
      return;
    }
    setNote(pageStatus, '正在等待选择当前标签页…');
    void open(document, { layout: 'fullscreen', scopeKey: 'demo:page' });
  });

  get('#trigger-diagnostic').addEventListener('click', () => {
    if (!diagnosticsOn) {
      if (diagnosticsCheckbox) diagnosticsCheckbox.checked = true;
      syncDiagnostics(true);
    }
    void triggerSyntheticDiagnostics().then(({ requestOutcome }) => {
      setNote(
        diagnosticStatus,
        `已触发示例控制台警告与失败请求（${requestOutcome}）。30 秒内打开任意标注并落点，可在“开发信息”面板和导出内容中看到。`,
        'ok',
      );
    });
  });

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
}

if (typeof document !== 'undefined' && document.querySelector('#settings') !== null) {
  initAcceptance();
}

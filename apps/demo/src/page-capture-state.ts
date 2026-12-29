export type PageCaptureErrorKind = 'unsupported' | 'cancelled' | 'wrong-tab' | 'failed';

export type SyntheticDiagnosticResult = {
  warningMessage: string;
  requestUrl: string;
  requestOutcome: string;
};

export const SYNTHETIC_WARNING =
  '[pinmark demo] Sample synthetic warning for Dev-Info Inspector';
export const SYNTHETIC_REQUEST_URL = '/__pinmark-demo-404.json';

export function supportsDisplayMedia(
  nav: Pick<Navigator, 'mediaDevices'> | undefined = typeof navigator !== 'undefined'
    ? navigator
    : undefined,
): boolean {
  return typeof nav?.mediaDevices?.getDisplayMedia === 'function';
}

export function classifyPageCaptureError(error: unknown): PageCaptureErrorKind {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth++) {
    if (seen.has(current)) break;
    seen.add(current);
    if (typeof current === 'object') {
      const record = current as {
        code?: unknown;
        name?: unknown;
        message?: unknown;
        cause?: unknown;
      };
      if (record.code === 'CAPTURE_UNSUPPORTED') return 'unsupported';
      if (record.code === 'CAPTURE_WRONG_TAB') return 'wrong-tab';
      if (record.name === 'NotAllowedError' || record.name === 'AbortError') return 'cancelled';
      if (
        typeof record.message === 'string' &&
        /permission denied|not allowed|cancel(?:led|ed)/i.test(record.message)
      ) {
        return 'cancelled';
      }
      current = record.cause;
    } else {
      break;
    }
  }
  return 'failed';
}

export function formatPageCaptureError(kind: PageCaptureErrorKind, locale: 'en' | 'zh'): string {
  if (locale === 'zh') {
    switch (kind) {
      case 'unsupported':
        return '当前浏览器环境不支持标签页截屏（getDisplayMedia）。请在受支持浏览器的 HTTPS 或 localhost 页面上试用，或直接标注上方图片。';
      case 'cancelled':
        return '已取消截屏。下次弹出选择框时请选择当前标签页。';
      case 'wrong-tab':
        return '你选择了其他标签页。请重新点击并在选择框中选中当前标签页。';
      case 'failed':
        return '页面截屏失败。请重试，或先标注上方图片体验箭头、拖动与开发信息面板。';
    }
  }
  switch (kind) {
    case 'unsupported':
      return 'Browser tab capture (getDisplayMedia) is unavailable here. Use a supported browser over HTTPS or localhost, or annotate the image above.';
    case 'cancelled':
      return 'Page capture cancelled. Choose this tab when prompted to try viewport annotation.';
    case 'wrong-tab':
      return 'A different tab was selected. Try again and choose the current tab.';
    case 'failed':
      return 'Page capture failed. Try again, or annotate the image above.';
  }
}

export async function triggerSyntheticDiagnostics(deps?: {
  warn?: (...args: unknown[]) => void;
  fetchFn?: typeof fetch;
}): Promise<SyntheticDiagnosticResult> {
  const warn = deps?.warn ?? ((...args: unknown[]) => console.warn(...args));
  const fetchFn = deps?.fetchFn ?? ((input, init) => fetch(input, init));
  warn(SYNTHETIC_WARNING);
  let requestOutcome = 'network error (status 0)';
  try {
    const response = await fetchFn(SYNTHETIC_REQUEST_URL, {
      headers: { Accept: 'application/json' },
    });
    requestOutcome = `HTTP ${response.status}`;
  } catch {
    // Expected when offline or when a mocked fetch rejects; failed-requests records status 0.
  }
  return {
    warningMessage: SYNTHETIC_WARNING,
    requestUrl: SYNTHETIC_REQUEST_URL,
    requestOutcome,
  };
}

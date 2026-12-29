import type { AnnotationItem, AnnotationSession, DomEnrichment, DomMatch } from '@ua/core';
import { writeClipboard } from './clipboard.js';
import { h, iconButton, setAttr } from './dom.js';
import type { Strings } from './strings.js';

export type InspectorCopyFn = (text: string) => Promise<void>;

export type InspectorPopoverOptions = {
  session: Readonly<AnnotationSession>;
  selectedId?: string | null;
  strings: Strings;
  signal: AbortSignal;
  onClose(): void;
  /** Optional clipboard writer override for tests or custom hosts. */
  onCopy?: InspectorCopyFn;
};

export type InspectorPopover = {
  el: HTMLElement;
  update(next: { session: Readonly<AnnotationSession>; selectedId?: string | null }): void;
  focus(): void;
  destroy(): void;
};

type ConsoleEntry = { level: 'error' | 'warn'; message: string; at?: number; source?: string };
type RequestEntry = { method: string; url: string; status: number; at?: number };

const COPIED_MS = 1500;

async function defaultCopy(text: string): Promise<void> {
  if (typeof navigator.clipboard?.write === 'function' && typeof ClipboardItem !== 'undefined') {
    await writeClipboard(
      'text/plain',
      Promise.resolve(new Blob([text], { type: 'text/plain' })),
      () => undefined,
    );
    return;
  }
  if (typeof navigator.clipboard?.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  throw new Error('Clipboard is not available');
}

function readConsoleEntries(extras: AnnotationItem['enrichment']['extras']): ConsoleEntry[] {
  const bucket = extras?.['console-errors'];
  if (!bucket || !Array.isArray(bucket.entries)) return [];
  const entries: ConsoleEntry[] = [];
  for (const raw of bucket.entries) {
    if (!raw || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;
    const message = typeof record.message === 'string' ? record.message : '';
    if (message === '') continue;
    const level = record.level === 'warn' ? 'warn' : 'error';
    const entry: ConsoleEntry = { level, message };
    if (typeof record.at === 'number') entry.at = record.at;
    if (typeof record.source === 'string' && record.source !== '') entry.source = record.source;
    entries.push(entry);
  }
  return entries;
}

function readRequestEntries(extras: AnnotationItem['enrichment']['extras']): RequestEntry[] {
  const bucket = extras?.['failed-requests'];
  if (!bucket || !Array.isArray(bucket.entries)) return [];
  const entries: RequestEntry[] = [];
  for (const raw of bucket.entries) {
    if (!raw || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;
    const method = typeof record.method === 'string' ? record.method : '';
    const url = typeof record.url === 'string' ? record.url : '';
    const status = typeof record.status === 'number' ? record.status : Number.NaN;
    if (method === '' || url === '' || !Number.isFinite(status)) continue;
    const entry: RequestEntry = { method, url, status };
    if (typeof record.at === 'number') entry.at = record.at;
    entries.push(entry);
  }
  return entries;
}

function formatInteractiveState(state: DomMatch['interactiveState']): string[] {
  if (!state) return [];
  const chips: string[] = [];
  for (const [key, value] of Object.entries(state)) {
    if (value === undefined) continue;
    chips.push(value === true ? key : `${key}=${String(value)}`);
  }
  return chips;
}

function formatSourceLocation(source: NonNullable<DomMatch['source']>): string | null {
  if (!source.relativeFilePath) return null;
  if (source.line !== undefined && source.column !== undefined) {
    return `${source.relativeFilePath}:${source.line}:${source.column}`;
  }
  if (source.line !== undefined) return `${source.relativeFilePath}:${source.line}`;
  return source.relativeFilePath;
}

function resolveSelectedItem(
  session: Readonly<AnnotationSession>,
  selectedId: string | null | undefined,
): AnnotationItem | undefined {
  if (typeof selectedId === 'string') {
    return session.items.find((item) => item.id === selectedId);
  }
  return session.items.at(-1);
}

/**
 * Floating developer-info inspector popover displaying per-item DOM metadata (and arrow `toDom`),
 * source component stack / props, computed styles, and correlated console/network diagnostics
 * with one-click copy chips.
 */
export function createInspectorPopover(options: InspectorPopoverOptions): InspectorPopover {
  const words = options.strings.inspector;
  const copyFn = options.onCopy ?? defaultCopy;
  const life = new AbortController();
  const { signal } = life;

  const timers = new Set<ReturnType<typeof setTimeout>>();
  const clearTimers = () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };

  const seqBadge = h('span', { class: 'inspector-badge', hidden: true });
  const titleEl = h('h3', { class: 'inspector-title' }, words.title);
  const closeBtn = iconButton('close', words.close);
  const header = h(
    'header',
    { class: 'inspector-header' },
    h('div', { class: 'inspector-title-group' }, titleEl, seqBadge),
    closeBtn,
  );
  const body = h('div', { class: 'inspector-body' });
  const el = h(
    'section',
    {
      class: 'inspector float',
      role: 'dialog',
      'aria-label': words.title,
      tabindex: -1,
    },
    header,
    body,
  );

  function copyButton(label: string, value: string): HTMLButtonElement {
    const btn = h(
      'button',
      {
        type: 'button',
        class: 'inspector-copy',
        'aria-label': `${words.copy} ${label}`,
        'data-copy-value': value,
      },
      words.copy,
    );
    btn.addEventListener(
      'click',
      () => {
        void Promise.resolve(copyFn(value))
          .then(() => {
            if (signal.aborted) return;
            btn.textContent = words.copied;
            setAttr(btn, 'data-copied', true);
            const timer = setTimeout(() => {
              timers.delete(timer);
              if (signal.aborted) return;
              btn.textContent = words.copy;
              setAttr(btn, 'data-copied', false);
            }, COPIED_MS);
            timers.add(timer);
          })
          .catch(() => undefined);
      },
      { signal },
    );
    return btn;
  }

  function copyRow(label: string, value: string): HTMLElement {
    return h(
      'div',
      { class: 'inspector-row' },
      h('span', { class: 'inspector-label' }, label),
      h(
        'div',
        { class: 'inspector-copy-row' },
        h('code', { class: 'inspector-code' }, value),
        copyButton(label, value),
      ),
    );
  }

  function confidenceLabel(level: DomMatch['confidence']): string {
    if (level === 'high') return words.confidenceHigh;
    if (level === 'low') return words.confidenceLow;
    return words.confidenceStale;
  }

  function renderDomSection(heading: string, dom: DomEnrichment): HTMLElement {
    const section = h('div', { class: 'inspector-section' });
    const title = h('h4', { class: 'inspector-section-title' }, heading);
    section.append(title);

    if (dom.status === 'cross_origin_iframe') {
      const detail = dom.iframeHost ? `${words.crossOriginIframe} (${dom.iframeHost})` : words.crossOriginIframe;
      section.append(h('code', { class: 'inspector-code' }, detail));
      return section;
    }

    if (dom.status === 'detached') {
      const detail = dom.fallbackTag ? `${words.detached} (<${dom.fallbackTag}>)` : words.detached;
      section.append(h('span', { class: 'inspector-label' }, detail));
      if (dom.fallbackSelector) section.append(copyRow(words.selector, dom.fallbackSelector));
      return section;
    }

    if (dom.status === 'unavailable' || dom.matches.length === 0) {
      const detail = dom.status === 'unavailable' && dom.reason ? `${words.unavailable}: ${dom.reason}` : words.unavailable;
      section.append(h('span', { class: 'inspector-label' }, detail));
      return section;
    }

    const match = dom.matches[0]!;
    title.append(
      h('span', { class: 'inspector-chip' }, `<${match.tagName.toLowerCase()}>`),
      h(
        'span',
        { class: 'inspector-badge', 'data-level': match.confidence },
        confidenceLabel(match.confidence),
      ),
    );

    section.append(copyRow(words.selector, match.cssSelector));

    if (match.testId) {
      section.append(copyRow(words.testId, match.testId));
    }

    const ariaParts: string[] = [];
    if (match.role) ariaParts.push(`role=${match.role}`);
    if (match.ariaLabel) ariaParts.push(`aria-label=${match.ariaLabel}`);
    if (ariaParts.length > 0) {
      section.append(copyRow(words.aria, ariaParts.join(' · ')));
    }

    const stateChips = formatInteractiveState(match.interactiveState);
    if (stateChips.length > 0) {
      section.append(
        h(
          'div',
          { class: 'inspector-row' },
          h('span', { class: 'inspector-label' }, words.state),
          h(
            'div',
            { class: 'inspector-chips' },
            ...stateChips.map((chip) => h('span', { class: 'inspector-chip' }, chip)),
          ),
        ),
      );
    }

    if (match.source) {
      const { source } = match;
      const stackText =
        source.componentStack.length > 0
          ? `${source.framework}: ${source.componentStack.join(' › ')}`
          : source.framework;
      section.append(copyRow(words.source, stackText));

      const location = formatSourceLocation(source);
      if (location) {
        section.append(
          h(
            'div',
            { class: 'inspector-copy-row' },
            h('code', { class: 'inspector-code' }, location),
            copyButton(words.source, location),
          ),
        );
      }

      const safeEntries = source.safeProps ? Object.entries(source.safeProps) : [];
      const propKeys = source.propKeys ?? [];
      if (safeEntries.length > 0 || propKeys.length > 0) {
        const shownKeys = new Set(safeEntries.map(([key]) => key));
        const chips: HTMLElement[] = [
          ...safeEntries.map(([key, val]) =>
            h('span', { class: 'inspector-chip' }, `${key}=${String(val)}`),
          ),
          ...propKeys
            .filter((key) => !shownKeys.has(key))
            .map((key) => h('span', { class: 'inspector-chip' }, key)),
        ];
        const copyText =
          safeEntries.length > 0
            ? JSON.stringify(source.safeProps)
            : propKeys.join(', ');
        section.append(
          h(
            'div',
            { class: 'inspector-row' },
            h('span', { class: 'inspector-label' }, words.props),
            h(
              'div',
              { class: 'inspector-copy-row' },
              h('div', { class: 'inspector-chips' }, ...chips),
              copyButton(words.props, copyText),
            ),
          ),
        );
      }
    }

    const styleEntries = match.computedStyles ? Object.entries(match.computedStyles) : [];
    if (styleEntries.length > 0) {
      const cssSummary = styleEntries.map(([prop, val]) => `${prop}: ${val};`).join(' ');
      section.append(
        h(
          'div',
          { class: 'inspector-row' },
          h('span', { class: 'inspector-label' }, words.styles),
          h(
            'div',
            { class: 'inspector-copy-row' },
            h(
              'div',
              { class: 'inspector-chips' },
              ...styleEntries.map(([prop, val]) =>
                h('span', { class: 'inspector-chip' }, `${prop}: ${val}`),
              ),
            ),
            copyButton(words.styles, cssSummary),
          ),
        ),
      );
    }

    return section;
  }

  function renderConsoleSection(entries: readonly ConsoleEntry[]): HTMLElement {
    return h(
      'div',
      { class: 'inspector-section' },
      h(
        'h4',
        { class: 'inspector-section-title' },
        words.consoleErrors,
        h('span', { class: 'inspector-badge', 'data-level': 'error' }, String(entries.length)),
      ),
      h(
        'ul',
        { class: 'inspector-list' },
        ...entries.map((entry) => {
          const text = entry.source ? `${entry.message} (${entry.source})` : entry.message;
          return h(
            'li',
            { class: 'inspector-entry' },
            h('span', { class: 'inspector-badge', 'data-level': entry.level }, entry.level),
            h('span', { class: 'inspector-entry-text' }, text),
            copyButton(words.consoleErrors, text),
          );
        }),
      ),
    );
  }

  function renderRequestsSection(entries: readonly RequestEntry[]): HTMLElement {
    return h(
      'div',
      { class: 'inspector-section' },
      h(
        'h4',
        { class: 'inspector-section-title' },
        words.failedRequests,
        h('span', { class: 'inspector-badge', 'data-level': 'error' }, String(entries.length)),
      ),
      h(
        'ul',
        { class: 'inspector-list' },
        ...entries.map((entry) => {
          const statusLabel = entry.status === 0 ? 'ERR' : String(entry.status);
          const text = `${entry.method} ${entry.url} (${statusLabel})`;
          return h(
            'li',
            { class: 'inspector-entry' },
            h('span', { class: 'inspector-badge', 'data-level': 'error' }, statusLabel),
            h('span', { class: 'inspector-entry-text' }, `${entry.method} ${entry.url}`),
            copyButton(words.failedRequests, text),
          );
        }),
      ),
    );
  }

  function render(session: Readonly<AnnotationSession>, selectedId: string | null | undefined): void {
    clearTimers();
    body.replaceChildren();
    const item = resolveSelectedItem(session, selectedId);
    if (!item) {
      seqBadge.hidden = true;
      body.append(h('p', { class: 'inspector-empty' }, words.empty));
      return;
    }

    seqBadge.hidden = false;
    seqBadge.textContent = `#${item.seq}`;

    const sections: HTMLElement[] = [];
    if (item.enrichment.dom) {
      sections.push(renderDomSection(words.target, item.enrichment.dom));
    }
    if (item.enrichment.toDom) {
      sections.push(renderDomSection(words.destination, item.enrichment.toDom));
    }
    const consoleEntries = readConsoleEntries(item.enrichment.extras);
    if (consoleEntries.length > 0) {
      sections.push(renderConsoleSection(consoleEntries));
    }
    const requestEntries = readRequestEntries(item.enrichment.extras);
    if (requestEntries.length > 0) {
      sections.push(renderRequestsSection(requestEntries));
    }

    if (sections.length === 0) {
      body.append(h('p', { class: 'inspector-empty' }, words.empty));
      return;
    }
    body.append(...sections);
  }

  function destroy(): void {
    if (signal.aborted) return;
    clearTimers();
    life.abort();
    el.remove();
  }

  options.signal.addEventListener('abort', destroy, { once: true });
  closeBtn.addEventListener('click', () => options.onClose(), { signal });
  el.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) options.onClose();
    },
    { signal },
  );

  render(options.session, options.selectedId);

  return {
    el,
    update: ({ session, selectedId }) => render(session, selectedId),
    focus: () => el.focus({ preventScroll: true }),
    destroy,
  };
}

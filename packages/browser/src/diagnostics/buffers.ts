export type DiagnosticEntryConsole = {
  level: 'error' | 'warn';
  message: string;
  at: number;
  source?: string;
};

export type DiagnosticEntryRequest = {
  method: string;
  url: string;
  status: number;
  at: number;
};

export type DiagnosticQueryOptions = {
  since?: number;
  until?: number;
  limit?: number;
};

export interface DiagnosticCollector<T> {
  start(): void;
  stop(): void;
  query(options?: DiagnosticQueryOptions): T[];
  clear(): void;
}

export type ConsoleCollectorOptions = {
  maxEntries?: number;
  windowMs?: number;
  target?: Window;
  now?: () => number;
};

export type RequestCollectorOptions = {
  maxEntries?: number;
  windowMs?: number;
  target?: Window;
  now?: () => number;
};

const DEFAULT_MAX_ENTRIES = 100;
const MAX_MESSAGE_CHARS = 400;
const MAX_SERIALIZE_DEPTH = 6;

type Timestamped = { at: number };

class RingBuffer<T extends Timestamped> {
  private entries: T[] = [];
  private readonly maxEntries: number;
  private readonly windowMs: number | undefined;
  private readonly now: () => number;

  constructor(maxEntries: number, windowMs: number | undefined, now: () => number) {
    this.maxEntries = Math.max(0, Math.floor(maxEntries));
    this.windowMs = windowMs !== undefined && Number.isFinite(windowMs) && windowMs > 0 ? windowMs : undefined;
    this.now = now;
  }

  push(entry: T): void {
    if (this.maxEntries === 0) return;
    this.entries.push(entry);
    if (this.windowMs !== undefined) {
      const cutoff = entry.at - this.windowMs;
      while (this.entries.length > 0 && this.entries[0]!.at < cutoff) {
        this.entries.shift();
      }
    }
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
  }

  query(options: DiagnosticQueryOptions = {}): T[] {
    const { since, until, limit } = options;
    const effectiveSince =
      since ?? (this.windowMs !== undefined ? this.now() - this.windowMs : undefined);
    const matched = this.entries.filter(
      (entry) =>
        (effectiveSince === undefined || entry.at >= effectiveSince) &&
        (until === undefined || entry.at <= until),
    );
    if (limit !== undefined) {
      if (limit <= 0) return [];
      return matched.slice(-Math.floor(limit)).map((e) => ({ ...e }));
    }
    return matched.map((e) => ({ ...e }));
  }

  clear(): void {
    this.entries = [];
  }
}

function truncateMessage(text: string, maxChars = MAX_MESSAGE_CHARS): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1)}…`;
}

function serializeValue(
  value: unknown,
  ancestors: Set<object>,
  depth: number,
  budget: number,
): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'symbol') return String(value);
  if (typeof value === 'function') return `[Function${value.name ? ` ${value.name}` : ''}]`;

  if (value instanceof Error) {
    const name = value.name || 'Error';
    return value.message ? `${name}: ${value.message}` : name;
  }

  if (typeof value === 'object') {
    if (ancestors.has(value)) return '[Circular]';
    if (depth >= MAX_SERIALIZE_DEPTH) return Array.isArray(value) ? '[Array]' : '[Object]';

    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        let out = '[';
        for (let i = 0; i < value.length; i++) {
          if (i > 0) out += ', ';
          if (out.length > budget) {
            out += '…';
            break;
          }
          let item: unknown;
          try {
            item = value[i];
          } catch {
            out += '[Thrown]';
            continue;
          }
          out +=
            typeof item === 'string'
              ? JSON.stringify(item)
              : serializeValue(item, ancestors, depth + 1, budget - out.length);
        }
        return `${out}]`;
      }

      let keys: string[];
      try {
        keys = Object.keys(value);
      } catch {
        return '[Object]';
      }
      if (keys.length === 0) {
        try {
          const tag = Object.prototype.toString.call(value);
          return tag === '[object Object]' ? '{}' : tag;
        } catch {
          return '{}';
        }
      }

      let out = '{';
      for (let i = 0; i < keys.length; i++) {
        if (i > 0) out += ', ';
        if (out.length > budget) {
          out += '…';
          break;
        }
        const key = keys[i]!;
        let prop: unknown;
        try {
          prop = (value as Record<string, unknown>)[key];
        } catch {
          out += `${JSON.stringify(key)}:[Thrown]`;
          continue;
        }
        const rendered =
          typeof prop === 'string'
            ? JSON.stringify(prop)
            : serializeValue(prop, ancestors, depth + 1, budget - out.length);
        out += `${JSON.stringify(key)}:${rendered}`;
      }
      return `${out}}`;
    } finally {
      ancestors.delete(value);
    }
  }

  return String(value);
}

function formatArgs(args: readonly unknown[]): string {
  let out = '';
  const ancestors = new Set<object>();
  for (let i = 0; i < args.length; i++) {
    if (i > 0) out += ' ';
    if (out.length > MAX_MESSAGE_CHARS) break;
    out += serializeValue(args[i], ancestors, 0, MAX_MESSAGE_CHARS + 32 - out.length);
  }
  return truncateMessage(out);
}

/**
 * Buffers `console.error`, `console.warn`, window `error`, and `unhandledrejection` events in a
 * bounded ring buffer. `start()` and `stop()` are idempotent and restore patched methods cleanly.
 */
export function createConsoleErrorCollector(
  options: ConsoleCollectorOptions = {},
): DiagnosticCollector<DiagnosticEntryConsole> {
  const { maxEntries = DEFAULT_MAX_ENTRIES, windowMs, now = () => Date.now() } = options;
  const target = options.target ?? (typeof window !== 'undefined' ? window : undefined);
  const buffer = new RingBuffer<DiagnosticEntryConsole>(maxEntries, windowMs, now);

  let started = false;
  let runId = 0;
  let patchedConsole: Console | undefined;
  let origError: Console['error'] | undefined;
  let origWarn: Console['warn'] | undefined;
  let wrappedError: Console['error'] | undefined;
  let wrappedWarn: Console['warn'] | undefined;

  const onWindowError = (event: Event) => {
    if (!started) return;
    const errEvent = event as ErrorEvent;
    const message =
      errEvent.error instanceof Error
        ? truncateMessage(serializeValue(errEvent.error, new Set(), 0, MAX_MESSAGE_CHARS + 32))
        : truncateMessage(errEvent.message || 'Uncaught error');
    const filename = typeof errEvent.filename === 'string' ? errEvent.filename : '';
    const line = typeof errEvent.lineno === 'number' && errEvent.lineno > 0 ? `:${errEvent.lineno}` : '';
    const col =
      line && typeof errEvent.colno === 'number' && errEvent.colno > 0 ? `:${errEvent.colno}` : '';
    const source = filename ? truncateMessage(`${filename}${line}${col}`, 200) : undefined;
    buffer.push({
      level: 'error',
      message,
      at: now(),
      ...(source !== undefined && { source }),
    });
  };

  const onUnhandledRejection = (event: Event) => {
    if (!started) return;
    const rejEvent = event as PromiseRejectionEvent;
    const message =
      rejEvent.reason !== undefined
        ? formatArgs([rejEvent.reason])
        : 'Unhandled promise rejection';
    buffer.push({
      level: 'error',
      message,
      at: now(),
      source: 'unhandledrejection',
    });
  };

  return {
    start() {
      if (started) return;
      started = true;
      const mine = ++runId;

      const targetConsole =
        (target as (Window & { console?: Console }) | undefined)?.console ?? console;
      patchedConsole = targetConsole;
      origError = targetConsole.error;
      origWarn = targetConsole.warn;
      const savedError = origError;
      const savedWarn = origWarn;

      wrappedError = (...args: unknown[]) => {
        if (started && mine === runId) {
          buffer.push({ level: 'error', message: formatArgs(args), at: now() });
        }
        return savedError?.apply(targetConsole, args);
      };

      wrappedWarn = (...args: unknown[]) => {
        if (started && mine === runId) {
          buffer.push({ level: 'warn', message: formatArgs(args), at: now() });
        }
        return savedWarn?.apply(targetConsole, args);
      };

      targetConsole.error = wrappedError;
      targetConsole.warn = wrappedWarn;

      target?.addEventListener?.('error', onWindowError);
      target?.addEventListener?.('unhandledrejection', onUnhandledRejection);
    },

    stop() {
      if (!started) return;
      started = false;

      if (patchedConsole) {
        if (origError && patchedConsole.error === wrappedError) {
          patchedConsole.error = origError;
        }
        if (origWarn && patchedConsole.warn === wrappedWarn) {
          patchedConsole.warn = origWarn;
        }
      }
      patchedConsole = undefined;
      origError = undefined;
      origWarn = undefined;
      wrappedError = undefined;
      wrappedWarn = undefined;

      target?.removeEventListener?.('error', onWindowError);
      target?.removeEventListener?.('unhandledrejection', onUnhandledRejection);
    },

    query(queryOptions) {
      return buffer.query(queryOptions);
    },

    clear() {
      buffer.clear();
    },
  };
}

function resolveFetchMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase();
  if (
    typeof input === 'object' &&
    input !== null &&
    'method' in input &&
    typeof (input as { method: unknown }).method === 'string'
  ) {
    return (input as { method: string }).method.toUpperCase();
  }
  return 'GET';
}

function resolveFetchUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (
    typeof input === 'object' &&
    input !== null &&
    'url' in input &&
    typeof (input as { url: unknown }).url === 'string'
  ) {
    return (input as { url: string }).url;
  }
  return String(input);
}

/**
 * Buffers failed `fetch` and `XMLHttpRequest` calls (`status >= 400`, network errors, or timeouts
 * recorded as `status: 0`) in a bounded ring buffer. `start()` and `stop()` are idempotent and
 * restore patched globals cleanly.
 */
export function createFailedRequestCollector(
  options: RequestCollectorOptions = {},
): DiagnosticCollector<DiagnosticEntryRequest> {
  const { maxEntries = DEFAULT_MAX_ENTRIES, windowMs, now = () => Date.now() } = options;
  const target = options.target ?? (typeof window !== 'undefined' ? window : undefined);
  const buffer = new RingBuffer<DiagnosticEntryRequest>(maxEntries, windowMs, now);
  const xhrMeta = new WeakMap<XMLHttpRequest, { method: string; url: string }>();

  let started = false;
  let runId = 0;
  let fetchHost: { fetch: typeof fetch } | undefined;
  let origFetch: typeof fetch | undefined;
  let wrappedFetch: typeof fetch | undefined;
  let xhrProto: XMLHttpRequest | undefined;
  let origXhrOpen: XMLHttpRequest['open'] | undefined;
  let origXhrSend: XMLHttpRequest['send'] | undefined;
  let wrappedXhrOpen: XMLHttpRequest['open'] | undefined;
  let wrappedXhrSend: XMLHttpRequest['send'] | undefined;

  return {
    start() {
      if (started) return;
      started = true;
      const mine = ++runId;

      const host =
        target && typeof target.fetch === 'function'
          ? (target as { fetch: typeof fetch })
          : typeof globalThis.fetch === 'function'
            ? (globalThis as { fetch: typeof fetch })
            : undefined;

      if (host) {
        fetchHost = host;
        origFetch = host.fetch;
        const boundOrigFetch = origFetch;
        wrappedFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
          if (!started || mine !== runId) {
            return boundOrigFetch.call(host, input, init);
          }
          const method = resolveFetchMethod(input, init);
          const url = resolveFetchUrl(input);
          const pending = boundOrigFetch.call(host, input, init);
          return pending.then(
            (response) => {
              if (started && mine === runId && response.status >= 400) {
                buffer.push({
                  method,
                  url: response.url || url,
                  status: response.status,
                  at: now(),
                });
              }
              return response;
            },
            (error: unknown) => {
              if (started && mine === runId) {
                buffer.push({ method, url, status: 0, at: now() });
              }
              throw error;
            },
          );
        }) as typeof fetch;
        host.fetch = wrappedFetch;
      }

      const XhrCtor =
        (target as (Window & { XMLHttpRequest?: typeof XMLHttpRequest }) | undefined)
          ?.XMLHttpRequest ??
        (typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest : undefined);

      if (XhrCtor?.prototype) {
        xhrProto = XhrCtor.prototype;
        origXhrOpen = xhrProto.open;
        origXhrSend = xhrProto.send;
        const savedOpen = origXhrOpen;
        const savedSend = origXhrSend;

        wrappedXhrOpen = function open(
          this: XMLHttpRequest,
          method: string,
          url: string | URL,
          async: boolean = true,
          username?: string | null,
          password?: string | null,
        ) {
          if (started && mine === runId) {
            xhrMeta.set(this, {
              method: String(method || 'GET').toUpperCase(),
              url: typeof url === 'string' ? url : String(url),
            });
          }
          if (username === undefined && password === undefined) {
            return savedOpen.call(this, method, url, async);
          }
          return savedOpen.call(this, method, url, async, username ?? null, password ?? null);
        };

        wrappedXhrSend = function send(
          this: XMLHttpRequest,
          body?: Document | XMLHttpRequestBodyInit | null,
        ) {
          if (!started || mine !== runId) {
            return savedSend.call(this, body);
          }
          let recorded = false;

          const recordFailure = (status: number) => {
            if (recorded || !started || mine !== runId) return;
            recorded = true;
            const meta = xhrMeta.get(this);
            buffer.push({
              method: meta?.method ?? 'GET',
              url: this.responseURL || meta?.url || '',
              status,
              at: now(),
            });
          };

          const cleanup = () => {
            this.removeEventListener('load', onLoad);
            this.removeEventListener('error', onError);
            this.removeEventListener('timeout', onTimeout);
            this.removeEventListener('abort', onDone);
            this.removeEventListener('loadend', onDone);
          };

          const onLoad = () => {
            if (this.status >= 400) recordFailure(this.status);
            cleanup();
          };
          const onError = () => {
            recordFailure(0);
            cleanup();
          };
          const onTimeout = () => {
            recordFailure(0);
            cleanup();
          };
          const onDone = () => {
            cleanup();
          };

          this.addEventListener('load', onLoad);
          this.addEventListener('error', onError);
          this.addEventListener('timeout', onTimeout);
          this.addEventListener('abort', onDone);
          this.addEventListener('loadend', onDone);

          return savedSend.call(this, body);
        };

        xhrProto.open = wrappedXhrOpen;
        xhrProto.send = wrappedXhrSend;
      }
    },

    stop() {
      if (!started) return;
      started = false;

      if (fetchHost && origFetch && fetchHost.fetch === wrappedFetch) {
        fetchHost.fetch = origFetch;
      }
      fetchHost = undefined;
      origFetch = undefined;
      wrappedFetch = undefined;

      if (xhrProto) {
        if (origXhrOpen && xhrProto.open === wrappedXhrOpen) {
          xhrProto.open = origXhrOpen;
        }
        if (origXhrSend && xhrProto.send === wrappedXhrSend) {
          xhrProto.send = origXhrSend;
        }
      }
      xhrProto = undefined;
      origXhrOpen = undefined;
      origXhrSend = undefined;
      wrappedXhrOpen = undefined;
      wrappedXhrSend = undefined;
    },

    query(queryOptions) {
      return buffer.query(queryOptions);
    },

    clear() {
      buffer.clear();
    },
  };
}

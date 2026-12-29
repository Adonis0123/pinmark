import type { AttachmentLimits } from './attachment-limits.js';
import { resolveAttachmentLimits } from './attachment-limits.js';
import {
  assertNoHiddenPicture,
  assertStoredAssets,
  attachmentsOf,
  verifyAttachments,
} from './attachments.js';
import type { SessionDeps } from './deps.js';
import type { StorageOperation } from './errors.js';
import {
  assertNever,
  CaptureError,
  OutputError,
  PluginError,
  RedactionError,
  StorageError,
} from './errors.js';
import { fenceUntrusted } from './fence.js';
import { formatPct, formatShape } from './format.js';
import {
  findEnvContext,
  formatAnnotatedMarkdown,
  formatImageEditPrompt,
  formatSessionJson,
  selectItems,
} from './formatters.js';
import type { RedactionLedger, RedactionRules } from './redact.js';
import { createRedactionLedger, redactOutputPayload } from './redact.js';
import { applyEnrichment } from './session.js';
import type {
  AnnotationFrame,
  AnnotationItem,
  AnnotationSession,
  AnnotatorPlugin,
  CapturePlugin,
  CaptureResult,
  CaptureSource,
  EnricherPlugin,
  HostKind,
  ImageAsset,
  ImageCompositor,
  OutputAttachment,
  OutputHelpers,
  OutputImageHelpers,
  OutputPayload,
  OutputPlugin,
  PluginCapability,
  StoragePlugin,
  SurfaceMeta,
} from './types.js';
import {
  assertAttachments,
  assertBBoxPct,
  assertFrame,
  ENV_CONTEXT_PLUGIN_ID,
  isBlob,
  isPlainObject,
  PLUGIN_ID_PATTERN,
  validateSession,
} from './validate.js';

export const DEFAULT_ENRICHER_TIMEOUT_MS = 3000;

const HOSTS: readonly HostKind[] = ['sdk', 'extension'];
const CAPABILITIES: readonly PluginCapability[] = [
  'read:clean-image',
  'read:redacted-image',
  'read:dom',
  'network',
];
const REQUIRED_METHODS: Record<AnnotatorPlugin['kind'], readonly string[]> = {
  capture: ['canCapture', 'capture'],
  enricher: ['enrichItem'],
  storage: [
    'saveDraft',
    'loadDraft',
    'clearDraft',
    'pushHistory',
    'listHistory',
    'purgeExpired',
  ],
  output: ['format', 'deliver'],
};

export type PluginHostOptions = {
  host: HostKind;
  plugins?: readonly AnnotatorPlugin[];
  /** From the browser kernel. Without it, only outputs that need no bitmap work succeed. */
  compositor?: ImageCompositor;
  redactionRules?: Partial<RedactionRules>;
  enricherTimeoutMs?: number;
  /** Failures that do not stop the user: enricher errors, failed prepare or dispose. */
  onWarning?: (error: PluginError) => void;
} & SessionDeps;

export type SetupReport = {
  ready: string[];
  /** These plugins stay registered but are skipped until `setup()` succeeds for them. */
  failed: PluginError[];
};

export type EnrichmentOutcome = {
  pluginId: string;
  /** `stale`: the item changed meanwhile, call `enrichItem` again. */
  status: 'applied' | 'stale' | 'item-missing' | 'failed' | 'timeout' | 'aborted';
  error?: unknown;
};

export type EnrichItemRequest = {
  itemId: string;
  /** Must return the latest session; read again whenever a result arrives. */
  getSession: () => AnnotationSession;
  /** Store the new session synchronously. Called once per applied result. */
  commit: (next: AnnotationSession) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type OutputRequest = { itemIds?: readonly string[]; signal?: AbortSignal };

/** What will leave the device, exactly. Show `payload` as the preview, then deliver this object. */
export type PreparedOutput = {
  readonly pluginId: string;
  readonly payload: OutputPayload;
};

export interface PluginHost {
  /** Limits for reference images, with the defaults filled in. */
  readonly attachmentLimits: Readonly<AttachmentLimits>;
  register(plugin: AnnotatorPlugin): void;
  /** Runs `setup` for plugins that are not ready yet. Safe to call again after `register`. */
  setup(): Promise<SetupReport>;
  /** Aborts running work and disposes plugins in reverse order. The host is unusable afterwards. */
  dispose(): Promise<void>;
  /** Ready plugins, in registration order. */
  list<K extends AnnotatorPlugin['kind']>(kind: K): Array<Extract<AnnotatorPlugin, { kind: K }>>;

  /** Uses the given plugin, or the first one whose `canCapture` accepts the target. */
  capture(
    target: unknown,
    options?: { pluginId?: string; signal?: AbortSignal },
  ): Promise<CaptureResult>;
  /** Registers a frame captured elsewhere, e.g. by the extension background process. */
  attachFrame(result: CaptureResult, options?: { target?: unknown }): void;
  releaseFrame(frameId: string): void;

  enrichItem(request: EnrichItemRequest): Promise<EnrichmentOutcome[]>;

  saveDraft(session: AnnotationSession, options?: SaveDraftOptions): Promise<void>;
  loadDraft(scopeKey: string, options?: StorageOptions): Promise<AnnotationSession | null>;
  clearDraft(scopeKey: string, options?: StorageOptions): Promise<void>;
  pushHistory(session: AnnotationSession, options?: StorageOptions): Promise<void>;
  listHistory(
    scopeKey: string,
    options?: StorageOptions & { limit?: number },
  ): Promise<AnnotationSession[]>;
  purgeExpired(options?: StorageOptions): Promise<number>;

  /** `format` then redaction. Rejects with `OutputError` or `RedactionError`. */
  prepareOutput(
    pluginId: string,
    session: Readonly<AnnotationSession>,
    options?: OutputRequest,
  ): Promise<PreparedOutput>;
  /** Calls `deliver` before returning, so it may run inside a click handler. */
  deliverOutput(prepared: PreparedOutput, options?: { signal?: AbortSignal }): Promise<unknown>;
  /** `prepareOutput` followed by `deliverOutput`. */
  runOutput(
    pluginId: string,
    session: Readonly<AnnotationSession>,
    options?: OutputRequest,
  ): Promise<unknown>;
}

export type StorageOptions = {
  /** Defaults to the first registered storage plugin. */
  pluginId?: string;
  signal?: AbortSignal;
};

export type SaveDraftOptions = StorageOptions & {
  /**
   * Asked right before the store is called. Painting over hidden areas takes time, and the user may
   * hide more meanwhile. When it returns false, nothing is written and the save resolves.
   */
  isCurrent?: () => boolean;
};

type FrameRuntime = {
  prepared: Map<string, unknown>;
  runtimeCapabilities: CaptureResult['runtimeCapabilities'];
};

/** Deep copy of plain data, frozen, so a plugin cannot change the caller's session. */
function snapshot<T>(value: T): T {
  if (Array.isArray(value)) return Object.freeze(value.map(snapshot)) as T;
  if (!isPlainObject(value) || isBlob(value)) return value;
  return Object.freeze(
    Object.fromEntries(Object.entries(value).map(([k, v]) => [k, snapshot(v)])),
  ) as T;
}

/** Query, fragment and user name can hold secrets. Only http(s) has a path worth keeping. */
function withoutSecrets(address: string): string {
  if (!URL.canParse(address)) return 'about:blank';
  const { protocol, origin, pathname } = new URL(address);
  return protocol === 'http:' || protocol === 'https:' ? origin + pathname : 'about:blank';
}

function storableSurface(surface: SurfaceMeta): SurfaceMeta {
  switch (surface.kind) {
    case 'viewport':
      return { ...surface, pageUrl: withoutSecrets(surface.pageUrl) };
    case 'media':
      return {
        ...surface,
        ...(surface.srcUrl !== undefined && { srcUrl: withoutSecrets(surface.srcUrl) }),
      };
    default:
      return assertNever(surface);
  }
}

function storableAsset(asset: ImageAsset): ImageAsset {
  switch (asset.kind) {
    case 'url':
      return { ...asset, url: withoutSecrets(asset.url) };
    case 'blob':
      return asset;
    default:
      return assertNever(asset);
  }
}

/** Every address that core knows of, as it may be stored. */
function withStorableAddresses(session: AnnotationSession): AnnotationSession {
  const frames = session.frames.map((frame): AnnotationFrame => ({
    ...frame,
    surface: storableSurface(frame.surface),
    asset: storableAsset(frame.asset),
  }));
  const items = session.items.map((item): AnnotationItem => {
    const { extras } = item.enrichment;
    const page = extras?.[ENV_CONTEXT_PLUGIN_ID];
    if (typeof page?.url !== 'string') return item;
    const env = { ...page, url: withoutSecrets(page.url) };
    return {
      ...item,
      enrichment: { ...item.enrichment, extras: { ...extras, [ENV_CONTEXT_PLUGIN_ID]: env } },
    };
  });
  const { environment } = session;
  return {
    ...session,
    frames,
    items,
    ...(environment && { environment: { ...environment, url: withoutSecrets(environment.url) } }),
  };
}

/**
 * What an output plugin gets to see. The surface of a page repeats the facts of the environment, and
 * its scope key holds the address, so without an environment neither reaches a plugin. The size of
 * the bitmap stays: the picture shows it anyway. The formatters of core leave out the same facts.
 */
function withoutPageFacts(session: Readonly<AnnotationSession>): Readonly<AnnotationSession> {
  if (session.environment ?? findEnvContext(session.items)) return session;
  const items = session.items.map((item): AnnotationItem => {
    const { extras } = item.enrichment;
    if (!extras || !Object.hasOwn(extras, ENV_CONTEXT_PLUGIN_ID)) return item;
    const { [ENV_CONTEXT_PLUGIN_ID]: _malformed, ...rest } = extras;
    return { ...item, enrichment: { ...item.enrichment, extras: rest } };
  });
  if (session.frames.every(({ surface }) => surface.kind !== 'viewport')) return { ...session, items };
  const frames = session.frames.map((frame): AnnotationFrame => {
    const { surface } = frame;
    switch (surface.kind) {
      case 'media':
        return frame;
      case 'viewport': {
        const { bitmapW, bitmapH } = surface.geometry;
        return {
          ...frame,
          surface: {
            kind: 'viewport',
            pageUrl: 'about:blank',
            pageTitle: '',
            geometry: { bitmapW, bitmapH, cssRect: { x: 0, y: 0, w: bitmapW, h: bitmapH } },
            dpr: 1,
            scrollX: 0,
            scrollY: 0,
          },
        };
      }
      default:
        return assertNever(surface);
    }
  });
  return { ...session, scopeKey: `session:${session.id}`, frames, items };
}

/** Controller that follows `parents`; call `release` to drop the listeners. */
function linkSignals(parents: ReadonlyArray<AbortSignal | undefined>) {
  const controller = new AbortController();
  const listeners = parents.flatMap((parent) => {
    if (!parent) return [];
    const onAbort = () => controller.abort(parent.reason);
    if (parent.aborted) onAbort();
    else parent.addEventListener('abort', onAbort, { once: true });
    return [() => parent.removeEventListener('abort', onAbort)];
  });
  return { controller, release: () => listeners.forEach((off) => off()) };
}

/** Rejects on abort even when `work` ignores the signal. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function validatePlugin(plugin: AnnotatorPlugin, host: HostKind): void {
  const id: unknown = plugin.id;
  if (typeof id !== 'string' || !PLUGIN_ID_PATTERN.test(id)) {
    throw new PluginError(`Invalid plugin id "${String(id)}"`);
  }
  if (!Object.hasOwn(REQUIRED_METHODS, plugin.kind)) {
    throw new PluginError(`Plugin "${id}" has an unknown kind "${String(plugin.kind)}"`, id);
  }
  const members = plugin as unknown as Record<string, unknown>;
  const missing = REQUIRED_METHODS[plugin.kind].filter((m) => typeof members[m] !== 'function');
  if (missing.length > 0) {
    throw new PluginError(`Plugin "${id}" does not implement ${missing.join(', ')}`, id);
  }
  if (!Array.isArray(plugin.supports) || !plugin.supports.every((h) => HOSTS.includes(h))) {
    throw new PluginError(`Plugin "${id}" has an invalid supports list`, id);
  }
  if (!plugin.supports.includes(host)) {
    throw new PluginError(`Plugin "${id}" does not support the "${host}" host`, id);
  }
  if (plugin.capabilities?.some((c) => !CAPABILITIES.includes(c))) {
    throw new PluginError(`Plugin "${id}" declares an unknown capability`, id);
  }
}

export function createPluginHost(options: PluginHostOptions): PluginHost {
  const { host, compositor, redactionRules, onWarning } = options;
  const defaultTimeout = options.enricherTimeoutMs ?? DEFAULT_ENRICHER_TIMEOUT_MS;
  const attachmentLimits = resolveAttachmentLimits(options.attachmentLimits);
  const deps: SessionDeps = {
    ...(options.now && { now: options.now }),
    ...(options.idGen && { idGen: options.idGen }),
  };
  const plugins = new Map<string, AnnotatorPlugin>();
  const ready = new Set<string>();
  const frames = new Map<string, FrameRuntime>();
  const prepared = new WeakSet<PreparedOutput>();
  const lifetime = new AbortController();
  let setupQueue: Promise<unknown> = Promise.resolve();

  function assertAlive(): void {
    if (lifetime.signal.aborted) throw new PluginError('Plugin host is disposed');
  }

  function warn(message: string, pluginId: string, cause: unknown): PluginError {
    const error = new PluginError(message, pluginId, { cause });
    onWarning?.(error);
    return error;
  }

  function list<K extends AnnotatorPlugin['kind']>(kind: K) {
    return [...plugins.values()].filter(
      (p): p is Extract<AnnotatorPlugin, { kind: K }> => p.kind === kind && ready.has(p.id),
    );
  }

  function pick<K extends AnnotatorPlugin['kind']>(kind: K, pluginId: string) {
    assertAlive();
    const plugin = list(kind).find((p) => p.id === pluginId);
    if (plugin) return plugin;
    const why = !plugins.has(pluginId)
      ? 'is not registered'
      : ready.has(pluginId)
        ? `is not a ${kind} plugin`
        : 'is not ready, call setup() first';
    throw new PluginError(`Plugin "${pluginId}" ${why}`, pluginId);
  }

  function register(plugin: AnnotatorPlugin): void {
    assertAlive();
    validatePlugin(plugin, host);
    if (plugins.has(plugin.id)) {
      throw new PluginError(`Plugin id "${plugin.id}" is already registered`, plugin.id);
    }
    plugins.set(plugin.id, plugin);
  }

  async function runSetup(): Promise<SetupReport> {
    const failed: PluginError[] = [];
    for (const plugin of plugins.values()) {
      if (ready.has(plugin.id)) continue;
      try {
        assertAlive();
        await plugin.setup?.({ host });
      } catch (cause) {
        failed.push(new PluginError(`Plugin "${plugin.id}" failed to set up`, plugin.id, { cause }));
        continue;
      }
      ready.add(plugin.id);
    }
    return { ready: [...ready], failed };
  }

  function setup(): Promise<SetupReport> {
    // Queued: overlapping calls must not run the same plugin's setup twice.
    const run = setupQueue.then(runSetup);
    setupQueue = run;
    return run;
  }

  async function dispose(): Promise<void> {
    if (lifetime.signal.aborted) return;
    lifetime.abort(new PluginError('Plugin host is disposed'));
    await setupQueue;
    for (const plugin of [...plugins.values()].reverse()) {
      if (!ready.has(plugin.id)) continue;
      try {
        await plugin.dispose?.();
      } catch (cause) {
        warn(`Plugin "${plugin.id}" failed to dispose`, plugin.id, cause);
      }
    }
    ready.clear();
    frames.clear();
  }

  function prepareEnrichers(target: unknown): Map<string, unknown> {
    const values = new Map<string, unknown>();
    for (const plugin of list('enricher')) {
      try {
        if (plugin.prepare) values.set(plugin.id, plugin.prepare({ target }));
      } catch (cause) {
        warn(`Enricher "${plugin.id}" failed to prepare`, plugin.id, cause);
      }
    }
    return values;
  }

  function findCapturePlugin(target: unknown, pluginId: string | undefined): CapturePlugin {
    if (pluginId !== undefined) return pick('capture', pluginId);
    const plugin = list('capture').find((p) => p.canCapture(target));
    if (!plugin) throw new PluginError('No ready capture plugin accepts this target');
    return plugin;
  }

  async function capture(
    target: unknown,
    opts: { pluginId?: string; signal?: AbortSignal } = {},
  ): Promise<CaptureResult> {
    assertAlive();
    const plugin = findCapturePlugin(target, opts.pluginId);
    const preparedValues = prepareEnrichers(target);
    const { controller, release } = linkSignals([opts.signal, lifetime.signal]);
    try {
      const { signal } = controller;
      signal.throwIfAborted();
      const result = await untilAborted(plugin.capture(target, signal), signal);
      assertFrame(result.frame);
      frames.set(result.frame.id, {
        prepared: preparedValues,
        runtimeCapabilities: result.runtimeCapabilities,
      });
      return result;
    } catch (cause) {
      throw new CaptureError(`Capture with "${plugin.id}" failed`, plugin.id, { cause });
    } finally {
      release();
    }
  }

  function attachFrame(result: CaptureResult, opts: { target?: unknown } = {}): void {
    assertAlive();
    assertFrame(result.frame);
    frames.set(result.frame.id, {
      prepared: prepareEnrichers(opts.target),
      runtimeCapabilities: result.runtimeCapabilities,
    });
  }

  async function enrichItem(request: EnrichItemRequest): Promise<EnrichmentOutcome[]> {
    assertAlive();
    const session = request.getSession();
    const item = session.items.find((i) => i.id === request.itemId);
    const frame = session.frames.find((f) => f.id === item?.frameId);
    if (!item || !frame) throw new PluginError(`Unknown annotation id: ${request.itemId}`);

    const timeoutMs = request.timeoutMs ?? defaultTimeout;
    const runtime = frames.get(frame.id);
    const frozenItem = snapshot(item);
    const frozenFrame = snapshot(frame);
    // Shared single-value fields: the plugin registered first wins, whatever the finish order.
    const owners: { dom?: number; toDom?: number; cropAsset?: number } = {};

    const runOne = async (plugin: EnricherPlugin, rank: number): Promise<EnrichmentOutcome> => {
      const { controller, release } = linkSignals([request.signal, lifetime.signal]);
      const { signal } = controller;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new PluginError(`Enricher "${plugin.id}" timed out`, plugin.id));
      }, timeoutMs);
      try {
        signal.throwIfAborted();
        const work = plugin.enrichItem(frozenItem, {
          sessionMeta: {
            id: session.id,
            scopeKey: session.scopeKey,
            revision: session.revision,
          },
          frame: frozenFrame,
          prepared: runtime?.prepared.get(plugin.id),
          ...(runtime?.runtimeCapabilities && {
            runtimeCapabilities: runtime.runtimeCapabilities,
          }),
          signal,
        });
        const patch = { ...(await untilAborted(Promise.resolve(work), signal)) };
        for (const field of ['dom', 'toDom', 'cropAsset'] as const) {
          if (patch[field] && (owners[field] ?? Infinity) < rank) delete patch[field];
        }
        const result = applyEnrichment(
          request.getSession(),
          { itemId: item.id, baseRevision: item.revision, pluginId: plugin.id, patch },
          deps,
        );
        if (!result.applied) return { pluginId: plugin.id, status: result.reason };
        for (const field of ['dom', 'toDom', 'cropAsset'] as const) {
          if (patch[field]) owners[field] = rank;
        }
        request.commit(result.session);
        return { pluginId: plugin.id, status: 'applied' };
      } catch (cause) {
        const status = timedOut ? 'timeout' : signal.aborted ? 'aborted' : 'failed';
        if (status !== 'aborted') warn(`Enricher "${plugin.id}" ${status}`, plugin.id, cause);
        return { pluginId: plugin.id, status, error: cause };
      } finally {
        clearTimeout(timer);
        release();
      }
    };
    return Promise.all(list('enricher').map(runOne));
  }

  async function withStorage<T>(
    operation: StorageOperation,
    opts: StorageOptions,
    run: (plugin: StoragePlugin, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    assertAlive();
    const id = opts.pluginId ?? list('storage')[0]?.id;
    if (id === undefined) throw new PluginError('No ready storage plugin');
    const plugin = pick('storage', id);
    const { controller, release } = linkSignals([opts.signal, lifetime.signal]);
    try {
      controller.signal.throwIfAborted();
      return await untilAborted(run(plugin, controller.signal), controller.signal);
    } catch (cause) {
      throw new StorageError(`Storage "${id}" failed on ${operation}`, id, operation, { cause });
    } finally {
      release();
    }
  }

  /** The one form in which a session reaches a store, for drafts and history alike. */
  const storable = (session: AnnotationSession, signal: AbortSignal) =>
    withoutMaskedPixels(withStorableAddresses(session), signal);

  /**
   * Stored copies must not keep pixels the user masked, so masks are burned into the image. A
   * linked image has no local pixels and is stored as is; its masks still block image output.
   */
  async function withoutMaskedPixels(
    session: AnnotationSession,
    signal: AbortSignal,
  ): Promise<AnnotationSession> {
    if (session.frames.every((f) => f.redactionMasks.length === 0)) return session;
    // Once the picture is redrawn, nothing is left to recognize a copy of the original by.
    await assertNoHiddenPicture(session);
    const masked = new Set<string>();
    const burned: AnnotationFrame[] = [];
    for (const frame of session.frames) {
      const { asset, redactionMasks: masks } = frame;
      if (masks.length === 0) {
        burned.push(frame);
        continue;
      }
      masked.add(frame.id);
      switch (asset.kind) {
        case 'url':
          burned.push(frame);
          break;
        case 'blob': {
          if (!compositor) throw new RedactionError('Cannot store a masked image without a compositor');
          const blob = await compositor.redact({ asset, masks, signal });
          burned.push({ ...frame, asset: { ...asset, blob, mime: blob.type || 'image/png' } });
          break;
        }
        default:
          assertNever(asset);
      }
    }
    const items = session.items.map((item) => {
      if (!masked.has(item.frameId) || !item.enrichment.cropAsset) return item;
      const { cropAsset: _dropped, ...enrichment } = item.enrichment;
      return { ...item, enrichment };
    });
    return { ...session, frames: burned, items };
  }

  const isLive = (session: AnnotationSession) =>
    session.expiresAt === undefined || session.expiresAt > (deps.now ?? Date.now)();

  function createHelpers(
    session: Readonly<AnnotationSession>,
    items: readonly AnnotationItem[],
    attachments: readonly OutputAttachment[],
    ledger: RedactionLedger,
    signal: AbortSignal,
  ): OutputHelpers {
    const [frame] = session.frames;
    if (!frame) throw new PluginError('Session has no frame');
    const { asset, redactionMasks: masks } = frame;
    const draw = async (run: (c: ImageCompositor) => Promise<Blob>): Promise<Blob> => {
      if (!compositor) throw new PluginError('This output needs an image compositor');
      signal.throwIfAborted();
      const drawn = await run(compositor);
      // Wrapped before marking, so that receivers see a type and the identity stays known.
      const blob = drawn.type === '' ? new Blob([drawn], { type: 'image/png' }) : drawn;
      ledger.mark(blob);
      return blob;
    };
    const images: OutputImageHelpers = {
      outputAsset: async () => {
        if (masks.length === 0) return asset;
        const blob = await draw((c) => c.redact({ asset, masks, signal }));
        let source: CaptureSource;
        switch (asset.kind) {
          case 'blob':
            source = asset.source;
            break;
          case 'url':
            source = 'original-media';
            break;
          default:
            return assertNever(asset);
        }
        return { kind: 'blob', blob, mime: blob.type || 'image/png', source };
      },
      annotated: () => draw((c) => c.annotate({ asset, masks, items, signal })),
      crop: async (region) => {
        assertBBoxPct(region);
        return draw((c) => c.crop({ asset, masks, region, signal }));
      },
    };
    const rules = redactionRules ? { rules: redactionRules } : {};
    return {
      text: {
        formatPct,
        formatShape,
        fenceUntrusted,
        formatImageEditPrompt,
        formatAnnotatedMarkdown: (s, opts) => formatAnnotatedMarkdown(s, { ...opts, ...rules }),
        formatSessionJson: (s, opts) => formatSessionJson(s, { ...opts, ...rules }),
      },
      images,
      attachments,
    };
  }

  async function prepareOutput(
    pluginId: string,
    session: Readonly<AnnotationSession>,
    opts: OutputRequest = {},
  ): Promise<PreparedOutput> {
    const plugin: OutputPlugin<unknown> = pick('output', pluginId);
    const view = snapshot(withoutPageFacts(session));
    const items = selectItems(view, opts.itemIds);
    const ledger = createRedactionLedger();
    const { controller, release } = linkSignals([opts.signal, lifetime.signal]);
    const { signal } = controller;
    let payload: OutputPayload;
    let attachments: readonly OutputAttachment[];
    try {
      signal.throwIfAborted();
      for (const item of items) assertAttachments(attachmentsOf(view, item), attachmentLimits);
      // Taken from the session before the plugin runs, so a plugin cannot add to it.
      attachments = await verifyAttachments(view, items);
      const helpers = createHelpers(view, items, attachments, ledger, signal);
      const work = plugin.format(
        view,
        { ...(opts.itemIds && { itemIds: [...opts.itemIds] }), signal },
        helpers,
      );
      payload = await untilAborted(Promise.resolve(work), signal);
    } catch (cause) {
      throw new OutputError(`Output "${pluginId}" failed to format`, pluginId, 'format', { cause });
    } finally {
      release();
    }
    const output: PreparedOutput = Object.freeze({
      pluginId,
      payload: snapshot(
        redactOutputPayload(payload, {
          hasRedactionMasks: view.frames.some((f) => f.redactionMasks.length > 0),
          isRedactedImage: ledger.has,
          attachments,
          session: view,
          ...(redactionRules && { rules: redactionRules }),
        }),
      ),
    });
    prepared.add(output);
    return output;
  }

  function deliverOutput(
    output: PreparedOutput,
    opts: { signal?: AbortSignal } = {},
  ): Promise<unknown> {
    // No `await` before `plugin.deliver`: clipboard access needs the caller's user activation.
    const { pluginId } = output;
    let plugin: OutputPlugin<unknown>;
    try {
      if (!prepared.has(output)) {
        throw new RedactionError('Only the result of prepareOutput can be delivered');
      }
      plugin = pick('output', pluginId);
    } catch (error) {
      return Promise.reject(error);
    }
    const { controller, release } = linkSignals([opts.signal, lifetime.signal]);
    const { signal } = controller;
    let work: Promise<unknown>;
    try {
      signal.throwIfAborted();
      work = Promise.resolve(plugin.deliver(output.payload, { signal }));
    } catch (cause) {
      work = Promise.reject(cause);
    }
    return untilAborted(work, signal)
      .catch((cause: unknown) => {
        throw new OutputError(`Output "${pluginId}" failed to deliver`, pluginId, 'deliver', {
          cause,
        });
      })
      .finally(release);
  }

  for (const plugin of options.plugins ?? []) register(plugin);

  return {
    attachmentLimits,
    register,
    setup,
    dispose,
    list,
    capture,
    attachFrame,
    releaseFrame: (frameId) => {
      frames.delete(frameId);
    },
    enrichItem,
    saveDraft: (session, opts = {}) =>
      withStorage('saveDraft', opts, async (p, signal) => {
        const stored = await storable(session, signal);
        signal.throwIfAborted();
        if (opts.isCurrent?.() !== false) await p.saveDraft(stored, signal);
      }),
    loadDraft: (scopeKey, opts = {}) =>
      withStorage('loadDraft', opts, async (p, signal) => {
        const draft = await p.loadDraft(scopeKey, signal);
        if (draft === null) return null;
        const session = validateSession(draft, { attachmentLimits });
        if (!isLive(session)) return null;
        await assertStoredAssets(session);
        return session;
      }),
    clearDraft: (scopeKey, opts = {}) =>
      withStorage('clearDraft', opts, async (p) => p.clearDraft(scopeKey)),
    pushHistory: (session, opts = {}) =>
      withStorage('pushHistory', opts, async (p, signal) =>
        p.pushHistory(await storable(session, signal), signal),
      ),
    listHistory: (scopeKey, opts = {}) =>
      withStorage('listHistory', opts, async (p) => {
        const entries: AnnotationSession[] = [];
        for (const entry of await p.listHistory(scopeKey, opts.limit)) {
          try {
            const session = validateSession(entry, { attachmentLimits });
            if (!isLive(session)) continue;
            await assertStoredAssets(session);
            entries.push(session);
          } catch (cause) {
            // One damaged entry must not hide the rest of the history.
            warn(`Storage "${p.id}" returned an invalid history entry`, p.id, cause);
          }
        }
        return entries;
      }),
    purgeExpired: (opts = {}) =>
      withStorage('purgeExpired', opts, async (p) => p.purgeExpired((deps.now ?? Date.now)())),
    prepareOutput,
    deliverOutput,
    runOutput: async (pluginId, session, opts = {}) => {
      const output = await prepareOutput(pluginId, session, opts);
      return deliverOutput(output, opts.signal ? { signal: opts.signal } : {});
    },
  };
}

import type {
  AnnotationFrame,
  AnnotationSession,
  AnnotatorPlugin,
  CaptureResult,
  EnvContext,
  PluginHostOptions,
  StoragePlugin,
} from '@ua/core';
import { createPluginHost, isBlob, isPinmarkError, PluginError } from '@ua/core';
import type { SnapdomFn } from '@ua/plugins-builtin';
import type {
  AnnotatorHandle,
  AnnotatorStatusHandle,
  HoverTarget,
  LanguageOption,
  MountAnnotatorOptions,
  OutputRoles,
  ResolvedTheme,
  RetakeEngine,
  ThemeOption,
} from '@ua/ui';
import {
  imageFromClipboardEvent,
  isEditable,
  mountAnnotator,
  mountAnnotatorStatus,
  resolveTheme,
  stringsFor,
} from '@ua/ui';
import { blobTarget } from './blob-target.js';
import { findContainer } from './container.js';
import { createDraftOwner } from './draft-owner.js';
import { elementOf, isPageTargetLike, pageDocumentOf } from './element-of.js';
import { ALREADY_OPEN, coverPage, isPageCovered } from './one-layer.js';
import type { DraftScope } from './scope-key.js';
import { draftScopeOf } from './scope-key.js';
import type { SendContext, SendResult } from './send-output.js';
import { createSendOutput, SEND_OUTPUT_ID } from './send-output.js';
import { forAnnotator, rebase } from './stored-session.js';

export type CloseReason = 'sent' | 'dismissed';

export type CustomAnnotatorOptions = {
  plugins: readonly AnnotatorPlugin[];
  /**
   * Receives what the user sent, and makes this the preselected output of the send preview.
   * Return a promise to show progress; when it rejects, the user sees the reason, keeps the
   * annotations and can try again. Not called when the user picks another output there. It never
   * runs twice at a time. `context.signal` aborts when the user leaves before it is done: pass it
   * to `fetch`, otherwise the content may still arrive.
   */
  onSend?(result: SendResult, context: SendContext): unknown;
  /**
   * Draws every image that is sent or exported, and hidden areas. `createBrowserSetup()` of
   * the main entry returns it together with the plugins. When the pixels of an image are off
   * limits, reject with a `SecurityError`: `onSend` then gets the text alone.
   */
  compositor?: PluginHostOptions['compositor'];
  redactionRules?: PluginHostOptions['redactionRules'];
  enricherTimeoutMs?: number;
  /** Limits for reference images. Default: 4 per annotation, 10 MiB each, PNG, JPEG, WebP, GIF. */
  attachmentLimits?: PluginHostOptions['attachmentLimits'];
  /**
   * Opens an image that is pasted anywhere on the page, except into a text field. Off by default,
   * because the page may use the shortcut itself. Works until `destroy()`. While the annotator is
   * open, a pasted image is a reference image, whatever this is set to.
   */
  openOnPaste?: boolean;
  layout?: 'fullscreen' | 'inline';
  /** Visual color theme (`'light' | 'dark' | 'auto'`). Default: `'light'`. */
  theme?: ThemeOption;
  /**
   * Runtime-injected DOM snapshot function (e.g. from `@zumer/snapdom`) used by the built-in
   * `page-screenshot-snapdom` capture plugin. Never bundled by Pinmark.
   */
  snapdom?: SnapdomFn;
  /**
   * Enables live-page magnetic hover highlight and edge-midpoint snapping.
   * Default: `true` on viewport/page frames, `false` on media (`<img>`, `<canvas>`, `<video>`, `Blob`) frames.
   */
  magneticSnap?: boolean;
  /**
   * Custom magnetic target resolver for live-page snapping. The main entry wires this automatically
   * to `findMagneticTarget` while ignoring `<pinmark-annotator>`.
   */
  resolveMagneticTarget?: MountAnnotatorOptions['resolveMagneticTarget'];
  /**
   * What the annotator speaks. Default: `auto`, which is Chinese in a Chinese browser and English
   * in any other. Decided each time the annotator opens.
   */
  language?: LanguageOption;
  /** Where the layer is attached. Default: the topmost dialog around the target, else `body`. */
  container?: HTMLElement | ShadowRoot;
  /**
   * Plugin ids behind the buttons. `send` defaults to `onSend`, then to the numbered image and its
   * text for an AI chat (`ai-clipboard-som`), then to the first output.
   */
  outputs?: OutputRoles;
  /**
   * Names the picture for drafts and history, for one without an address or whose address changes.
   * Default: the address of the image; its query is stored as a digest only.
   */
  scopeKey?: string;
  /**
   * Asks before closing with annotations that were neither sent nor exported. Default: whenever
   * opening the same picture again would not bring them back.
   */
  confirmClose?: boolean;
  /** Read each time the annotator opens. */
  environment?: EnvContext | (() => EnvContext | undefined);
  /** Lets the host pause its own shortcuts while the annotator is open. */
  onActiveChange?(active: boolean): void;
  onSessionChange?(session: AnnotationSession): void;
  onClose?(reason: CloseReason): void;
  /** Capturing or opening failed. The user already sees a message. Default: `console.error`. */
  onError?(error: unknown): void;
  /** Problems that do not stop the user, such as a failed enricher. */
  onWarning?(error: PluginError): void;
};

/** `Target`: what the capture plugins accept. A `Blob` reaches them as `{ element, blob }`. */
export type Annotator<Target = unknown> = {
  /**
   * Resolves when the layer is ready, or once opening failed or was cancelled. Does nothing while
   * open: call `close()` first to replace the image.
   */
  open(target: Target): Promise<void>;
  /**
   * Takes the layer away at once. Resolves when the last write to the storage is through; closing
   * again returns the same promise.
   */
  close(): Promise<void>;
  /**
   * Closes, waits for the last write of every picture and disposes the plugins. The annotator cannot
   * be opened again. Every call returns the same promise.
   */
  destroy(): Promise<void>;
  isActive(): boolean;
  /** Switches the active color theme immediately (if open) and for future openings. */
  setTheme(theme: ThemeOption): ResolvedTheme;
};

/** Captures faster than this show no progress view. */
const STATUS_DELAY_MS = 150;

const OVERLAY_SELECTOR = 'pinmark-annotator';

const ENGINE_PLUGIN_IDS: Record<RetakeEngine, string> = {
  'display-media': 'page-screenshot-display-media',
  snapdom: 'page-screenshot-snapdom',
};

/**
 * Hides annotator overlays visually without collapsing layout or moving focus, returning a
 * restore callback that puts previous inline styles back.
 */
export function hideOverlays(
  container?: HTMLElement | ShadowRoot,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): () => void {
  const overlays = new Set<HTMLElement>();
  if (doc) {
    for (const el of doc.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)) overlays.add(el);
  }
  if (container) {
    for (const el of container.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)) overlays.add(el);
  }
  const saved = [...overlays].map((el) => ({
    el,
    opacity: el.style.getPropertyValue('opacity'),
    opacityPriority: el.style.getPropertyPriority('opacity'),
    pointerEvents: el.style.getPropertyValue('pointer-events'),
    pointerEventsPriority: el.style.getPropertyPriority('pointer-events'),
  }));
  for (const { el } of saved) {
    el.style.setProperty('opacity', '0', 'important');
    el.style.setProperty('pointer-events', 'none', 'important');
  }
  return () => {
    for (const item of saved) {
      if (item.opacity === '') item.el.style.removeProperty('opacity');
      else item.el.style.setProperty('opacity', item.opacity, item.opacityPriority);
      if (item.pointerEvents === '') item.el.style.removeProperty('pointer-events');
      else {
        item.el.style.setProperty(
          'pointer-events',
          item.pointerEvents,
          item.pointerEventsPriority,
        );
      }
    }
  };
}

function expectedSize(el: Element): { w: number; h: number } {
  if (el instanceof HTMLImageElement) return { w: el.naturalWidth, h: el.naturalHeight };
  const { width, height } = el.getBoundingClientRect();
  return { w: width, h: height };
}

/** For the developer: what was passed, without its content. */
function nameOf(target: unknown): string {
  const element = elementOf(target);
  if (element) return `<${element.localName}>`;
  if (isPageTargetLike(target)) {
    const engine = 'engine' in target ? target.engine : undefined;
    return engine ? `page (${engine})` : 'page';
  }
  return target === null ? 'null' : typeof target;
}

export type CaptureContext = {
  container: HTMLElement | ShadowRoot;
  document: Document | undefined;
};

export type InternalAnnotatorWiring = {
  sourceLocation: boolean;
  resolveMagneticTarget?: (
    point: { x: number; y: number },
    context: { container: HTMLElement | ShadowRoot; document: Document },
  ) => HoverTarget | null;
  onCaptureContext?: (context: CaptureContext | null) => void;
};

export function createAnnotator<Target = unknown>(
  options: CustomAnnotatorOptions,
): Annotator<Target> {
  return createAnnotatorWith(options, { sourceLocation: false });
}

/** `sourceLocation`: whether the enricher for page elements is set to collect source files. */
export function createAnnotatorWith<Target>(
  options: CustomAnnotatorOptions,
  wiring: InternalAnnotatorWiring,
): Annotator<Target> {
  const { onWarning } = options;
  const { sourceLocation } = wiring;
  /** By frame id, as a slow storage may still write the last picture when the next one opens. */
  const pictures = new Map<string, string>();
  const drafts = createDraftOwner();
  const plugins = options.plugins.map((plugin) =>
    plugin.kind === 'storage'
      ? forAnnotator(plugin, (frame) => pictures.get(frame), drafts.track)
      : plugin,
  );
  if (options.onSend) plugins.push(createSendOutput((...given) => options.onSend?.(...given)));
  const host = createPluginHost({
    host: 'sdk',
    plugins,
    ...(options.compositor && { compositor: options.compositor }),
    ...(options.redactionRules && { redactionRules: options.redactionRules }),
    ...(options.enricherTimeoutMs !== undefined && {
      enricherTimeoutMs: options.enricherTimeoutMs,
    }),
    ...(options.attachmentLimits && { attachmentLimits: options.attachmentLimits }),
    ...(onWarning && { onWarning: (error) => onWarning(error) }),
  });
  const setup = host.setup().then(({ failed }) => failed.forEach((error) => onWarning?.(error)));

  let currentTheme: ThemeOption = options.theme ?? 'light';
  let active = false;
  let destroyed = false;
  let opening: AbortController | null = null;
  let layerLife: AbortController | null = null;
  let status: AnnotatorStatusHandle | null = null;
  let mounted: AnnotatorHandle | null = null;
  let frameId: string | null = null;
  let uncover: (() => void) | null = null;
  /** Every picture that was closed, up to its last write. */
  let closing: Promise<void> = Promise.resolve();
  let ended: Promise<void> | null = null;
  const life = new AbortController();

  function releaseFrame(): void {
    if (frameId !== null) host.releaseFrame(frameId);
    frameId = null;
  }

  function setActive(next: boolean): void {
    if (active === next) return;
    active = next;
    if (!next) uncover?.();
    options.onActiveChange?.(next);
  }

  function reset(): void {
    opening?.abort();
    opening = null;
    layerLife?.abort();
    layerLife = null;
    wiring.onCaptureContext?.(null);
    status?.destroy();
    status = null;
    releaseFrame();
    leaveDraft();
    setActive(false);
  }

  function leaveDraft(): void {
    const layer = mounted;
    mounted = null;
    drafts.giveBack(async () => layer?.written());
    closing = drafts.settled();
  }

  /** The layer itself falls back to one fixed id, which the host may have left out. */
  function outputRoles(): OutputRoles {
    const ids = host.list('output').map(({ id }) => id);
    const wanted = [options.outputs?.send, options.onSend && SEND_OUTPUT_ID, 'ai-clipboard-som'];
    const send = wanted.find((id) => id !== undefined && ids.includes(id)) ?? ids[0];
    return { ...options.outputs, ...(send !== undefined && { send }) };
  }

  /** Stores check the age when reading; the records themselves would stay on the disk. */
  function purgeExpired(): void {
    if (host.list('storage').length === 0) return;
    host.purgeExpired().catch((error: unknown) => {
      if (!destroyed && isPinmarkError(error)) onWarning?.(error as PluginError);
    });
  }

  /** The store that the host uses, as the caller gave it. */
  function storeInUse(): StoragePlugin | undefined {
    const id = host.list('storage')[0]?.id;
    return options.plugins.find(
      (plugin): plugin is StoragePlugin => plugin.kind === 'storage' && plugin.id === id,
    );
  }

  async function loadDraft(
    frame: AnnotationFrame,
    { key, picture }: DraftScope,
    signal: AbortSignal,
  ) {
    try {
      const draft = await host.loadDraft(key, { signal });
      const own =
        draft &&
        rebase(draft, frame, {
          picture: options.scopeKey === undefined ? picture : { any: true },
          enrichers: host.list('enricher'),
          sourceLocation,
        });
      // Whatever the store returned, the layer may write under the key that it owns only.
      return own && { ...own, scopeKey: key };
    } catch (error) {
      // A damaged draft must not keep the user from annotating.
      if (!signal.aborted && isPinmarkError(error)) onWarning?.(error as PluginError);
      return null;
    }
  }

  function report(error: unknown): void {
    if (options.onError) options.onError(error);
    else console.error('Pinmark could not open the image.', error);
  }

  /** For openings that no caller waits for. */
  function openLater(target: unknown): void {
    open(target).catch(report);
  }

  function trackPendingFrame(
    pending: CaptureResult['pendingFrame'],
    lifeSignal: AbortSignal,
  ): CaptureResult['pendingFrame'] {
    if (!pending) return undefined;
    // Prevent unhandled rejections if the layer closes before the background capture settles.
    void pending.catch(() => undefined);
    return pending.then((upgraded) => {
      if (lifeSignal.aborted) {
        if (upgraded.frame.id !== frameId) host.releaseFrame(upgraded.frame.id);
        return upgraded;
      }
      frameId = upgraded.frame.id;
      return upgraded;
    });
  }

  async function open(target: unknown): Promise<void> {
    if (destroyed) throw new Error('This annotator is destroyed');
    if (active) return;
    if (isPageCovered()) throw new Error(ALREADY_OPEN);
    const element = elementOf(target);
    const isPage = isPageTargetLike(target);
    const targetDoc =
      pageDocumentOf(target) ??
      element?.ownerDocument ??
      (typeof document !== 'undefined' ? document : undefined);
    const container = options.container ?? findContainer(element);
    if (options.layout !== 'inline') uncover = coverPage(container);
    setActive(true);
    const run = new AbortController();
    opening = run;
    layerLife = run;
    wiring.onCaptureContext?.({ container, document: targetDoc });
    const { signal } = run;
    const { language, opening: words } = stringsFor(options.language);
    const cancel = () => {
      if (opening !== run) return;
      reset();
      options.onClose?.('dismissed');
    };
    const showStatus = () => {
      status ??= mountAnnotatorStatus(container, {
        language,
        theme: currentTheme,
        ...(options.layout && { layout: options.layout }),
        ...(element && { mediaSize: expectedSize(element) }),
        onCancel: cancel,
        onRetry: () => {
          reset();
          openLater(target);
        },
      });
      return status;
    };
    const timer = setTimeout(showStatus, STATUS_DELAY_MS);
    // Otherwise a slow setup would bring up the progress view after the user has left.
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    const image = isBlob(target) ? blobTarget(target) : null;
    let failure = image ? words.brokenFile : words.failed;
    try {
      await setup;
      purgeExpired();
      const subject = image?.target ?? target;
      const matchedCapture = host.list('capture').find((plugin) => plugin.canCapture(subject));
      if (!matchedCapture) {
        failure = words.unsupported;
        throw new PluginError(
          `No capture plugin accepts this target: ${nameOf(target)}. ` +
            'The built-in ones take <img>, <canvas>, <video>, Blob, File, Document and { kind: "page" }',
        );
      }
      const captured = await host.capture(subject, { signal });
      void captured.pendingFrame?.catch(() => undefined);
      const { frame } = captured;
      // From here on the host keeps data for this frame, so leaving at any later point frees it.
      if (signal.aborted) return host.releaseFrame(frame.id);
      frameId = frame.id;
      const scope = await draftScopeOf(frame, options.scopeKey);
      if (scope.picture !== undefined) pictures.set(frame.id, scope.picture);
      const store = storeInUse();
      const refusal = store ? await drafts.take(store, scope.key, signal) : null;
      const isOwner = store !== undefined && refusal === null;
      const draft = isOwner ? await loadDraft(frame, scope, signal) : null;
      signal.throwIfAborted();
      const environment =
        typeof options.environment === 'function' ? options.environment() : options.environment;
      const isViewportFrame = frame.surface.kind === 'viewport';
      const magneticSnap = options.magneticSnap ?? isViewportFrame;
      const resolveMagneticTarget: MountAnnotatorOptions['resolveMagneticTarget'] = !magneticSnap
        ? undefined
        : (options.resolveMagneticTarget ??
          (wiring.resolveMagneticTarget && targetDoc
            ? (point) => wiring.resolveMagneticTarget!(point, { container, document: targetDoc })
            : undefined));

      const readyCaptureIds = new Set(host.list('capture').map(({ id }) => id));
      const retakeEngines: RetakeEngine[] = [];
      if (isPage) {
        if (readyCaptureIds.has(ENGINE_PLUGIN_IDS.snapdom)) retakeEngines.push('snapdom');
        if (readyCaptureIds.has(ENGINE_PLUGIN_IDS['display-media'])) {
          retakeEngines.push('display-media');
        }
      }
      const targetEngine: RetakeEngine | undefined =
        isPage && typeof target === 'object' && target !== null && 'engine' in target
          ? target.engine
          : undefined;
      const activeRetakeEngine: RetakeEngine | undefined = !isPage
        ? undefined
        : (targetEngine ??
          (matchedCapture.id === ENGINE_PLUGIN_IDS.snapdom
            ? 'snapdom'
            : matchedCapture.id === ENGINE_PLUGIN_IDS['display-media']
              ? 'display-media'
              : retakeEngines[0]));

      const onRetake: MountAnnotatorOptions['onRetake'] = isPage
        ? async (engine) => {
            if (destroyed || run.signal.aborted) return null;
            const nextEngine = engine ?? activeRetakeEngine;
            const pluginId =
              nextEngine !== undefined && readyCaptureIds.has(ENGINE_PLUGIN_IDS[nextEngine])
                ? ENGINE_PLUGIN_IDS[nextEngine]
                : undefined;
            const isObjectPageTarget =
              typeof target === 'object' && target !== null && 'kind' in target && target.kind === 'page';
            const retakeTarget =
              pluginId !== undefined || isObjectPageTarget
                ? {
                    ...(isObjectPageTarget ? target : { kind: 'page' as const }),
                    ...(targetDoc && !isObjectPageTarget && { document: targetDoc }),
                    live: false,
                    ...(nextEngine !== undefined && { engine: nextEngine }),
                  }
                : target;
            const restore = hideOverlays(container, targetDoc);
            try {
              const nextCaptured = await host.capture(retakeTarget, {
                ...(pluginId !== undefined && { pluginId }),
                signal: run.signal,
              });
              void nextCaptured.pendingFrame?.catch(() => undefined);
              if (run.signal.aborted) {
                host.releaseFrame(nextCaptured.frame.id);
                return null;
              }
              frameId = nextCaptured.frame.id;
              const nextPending = trackPendingFrame(nextCaptured.pendingFrame, run.signal);
              return nextPending ? { ...nextCaptured, pendingFrame: nextPending } : nextCaptured;
            } finally {
              restore();
            }
          }
        : undefined;

      const pendingFrame = trackPendingFrame(captured.pendingFrame, run.signal);
      status?.destroy();
      status = null;
      const layer = mountAnnotator(container, {
        host: 'sdk',
        frame,
        pluginHost: host,
        theme: currentTheme,
        language,
        scopeKey: scope.key,
        ...(options.layout === 'inline' && element && { layout: 'inline', target: element }),
        ...(draft && { initialSession: draft }),
        ...(environment && { environment }),
        ...(pendingFrame && { pendingFrame }),
        magneticSnap,
        ...(resolveMagneticTarget && { resolveMagneticTarget }),
        ...(onRetake && { onRetake }),
        ...(retakeEngines.length > 0 && { retakeEngines }),
        ...(activeRetakeEngine && { activeRetakeEngine }),
        outputs: outputRoles(),
        persist: isOwner,
        // Without an address of its own the picture has no earlier annotations to miss.
        ...(refusal && scope.restorable && {
          notice: refusal === 'in-use' ? words.draftInUse : words.noDrafts,
        }),
        confirmClose: options.confirmClose ?? !(isOwner && scope.restorable),
        onSessionChange: (session) => options.onSessionChange?.(session),
        onClose: (reason) => {
          // Reported once its writes are through. Another picture may be open by then.
          if (mounted === layer) reset();
          options.onClose?.(reason);
        },
      });
      mounted = layer;
      opening = null;
    } catch (error) {
      if (signal.aborted) return;
      releaseFrame();
      leaveDraft();
      showStatus().fail(failure, { canRetry: failure !== words.unsupported });
      report(error);
    } finally {
      clearTimeout(timer);
      image?.release();
    }
  }

  function close(): Promise<void> {
    if (active) {
      void mounted?.destroy();
      reset();
    }
    return closing;
  }

  function setTheme(theme: ThemeOption): ResolvedTheme {
    currentTheme = theme;
    if (mounted) return mounted.setTheme(theme);
    if (status) return status.setTheme(theme);
    return resolveTheme(theme);
  }

  async function end(): Promise<void> {
    destroyed = true;
    life.abort();
    await close();
    await host.dispose();
  }

  if (options.openOnPaste) {
    document.addEventListener(
      'paste',
      (event) => {
        if (active || isPageCovered() || event.defaultPrevented || isEditable(event.composedPath()[0])) return;
        const image = imageFromClipboardEvent(event);
        if (!image) return;
        event.preventDefault();
        openLater(image);
      },
      { signal: life.signal },
    );
  }

  return {
    open,
    close,
    isActive: () => active,
    setTheme,
    destroy: () => (ended ??= end()),
  };
}

import type {
  AnnotationFrame,
  AnnotationSession,
  AnnotatorPlugin,
  EnvContext,
  PluginHostOptions,
  StoragePlugin,
} from '@ua/core';
import { createPluginHost, isBlob, isPinmarkError, PluginError } from '@ua/core';
import type { AnnotatorHandle, AnnotatorStatusHandle, LanguageOption, OutputRoles } from '@ua/ui';
import {
  imageFromClipboardEvent,
  isEditable,
  mountAnnotator,
  mountAnnotatorStatus,
  stringsFor,
} from '@ua/ui';
import { blobTarget } from './blob-target.js';
import { findContainer } from './container.js';
import { createDraftOwner } from './draft-owner.js';
import { elementOf } from './element-of.js';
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
};

/** Captures faster than this show no progress view. */
const STATUS_DELAY_MS = 150;

function expectedSize(el: Element): { w: number; h: number } {
  if (el instanceof HTMLImageElement) return { w: el.naturalWidth, h: el.naturalHeight };
  const { width, height } = el.getBoundingClientRect();
  return { w: width, h: height };
}

/** For the developer: what was passed, without its content. */
function nameOf(target: unknown): string {
  const element = elementOf(target);
  if (element) return `<${element.localName}>`;
  return target === null ? 'null' : typeof target;
}

export function createAnnotator<Target = unknown>(
  options: CustomAnnotatorOptions,
): Annotator<Target> {
  return createAnnotatorWith(options, { sourceLocation: false });
}

/** `sourceLocation`: whether the enricher for page elements is set to collect source files. */
export function createAnnotatorWith<Target>(
  options: CustomAnnotatorOptions,
  { sourceLocation }: { sourceLocation: boolean },
): Annotator<Target> {
  const { onWarning } = options;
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

  let active = false;
  let destroyed = false;
  let opening: AbortController | null = null;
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

  async function open(target: unknown): Promise<void> {
    if (destroyed) throw new Error('This annotator is destroyed');
    if (active) return;
    if (isPageCovered()) throw new Error(ALREADY_OPEN);
    const element = elementOf(target);
    const container = options.container ?? findContainer(element);
    if (options.layout !== 'inline') uncover = coverPage(container);
    setActive(true);
    const run = new AbortController();
    opening = run;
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
      if (!host.list('capture').some((plugin) => plugin.canCapture(subject))) {
        failure = words.unsupported;
        throw new PluginError(
          `No capture plugin accepts this target: ${nameOf(target)}. ` +
            'The built-in one takes <img>, <canvas>, <video>, Blob and File',
        );
      }
      const { frame } = await host.capture(subject, { signal });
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
      status?.destroy();
      status = null;
      const layer = mountAnnotator(container, {
        host: 'sdk',
        frame,
        pluginHost: host,
        language,
        scopeKey: scope.key,
        ...(options.layout === 'inline' && element && { layout: 'inline', target: element }),
        ...(draft && { initialSession: draft }),
        ...(environment && { environment }),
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
    destroy: () => (ended ??= end()),
  };
}

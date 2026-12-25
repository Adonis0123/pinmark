import type { AnnotationFrame, CaptureResult, ImageCompositor } from '@ua/core';
import { createPluginHost, createSession, ENV_CONTEXT_PLUGIN_ID, setEnvironment } from '@ua/core';
import type { FetchImage, SessionStorePort } from '@ua/plugins-builtin';
import { createPixelResolver, createPlugins, withLazyPixels } from '@ua/plugins-builtin';
import type { CanvasRequest } from '../messaging/messages.js';
import {
  isCaptureId,
  isClaimReply,
  isDomReply,
  isImageReply,
} from '../messaging/messages.js';
import type { PixelStore } from '../pixel-store.js';
import type { MountAnnotator } from '../ports.js';
import type { SettingsStore } from '../settings.js';
import { outputRoles, withoutHistory } from '../settings.js';
import { repairSettings } from '../repair-settings.js';
import type { LanguageOption } from '../strings.js';
import { stringsFor } from '../strings.js';

export type CanvasDeps = {
  root: HTMLElement;
  captureId: string | null;
  sendMessage: (message: CanvasRequest) => Promise<unknown>;
  pixels: PixelStore;
  settings: Pick<SettingsStore, 'load'>;
  mountAnnotator: MountAnnotator;
  compositor?: ImageCompositor;
  historyStore?: SessionStorePort;
  /** What the frame and the layer in it speak. Default: `auto`. */
  language?: LanguageOption;
};

const SCOPE_NOTE_MS = 4000;

function scopeOf(pageUrl: string): string {
  return URL.canParse(pageUrl) ? new URL(pageUrl).origin : 'unknown';
}

/** Builds the canvas inside the extension frame. Resolves once it is usable or has failed. */
export async function startCanvas(deps: CanvasDeps): Promise<void> {
  const { root, captureId, sendMessage, pixels } = deps;
  const { language, locale, canvas: words } = stringsFor(deps.language);
  document.documentElement.lang = locale;
  const status = document.createElement('div');
  status.className = 'canvas-status';
  const text = document.createElement('p');
  text.setAttribute('role', 'status');
  text.textContent = words.loading;
  status.append(text);
  root.append(status);

  const fail = (message: string, onClose?: () => void) => {
    status.classList.add('is-error');
    text.setAttribute('role', 'alert');
    text.textContent = message;
    if (!onClose) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = words.close;
    button.addEventListener('click', onClose);
    status.append(button);
    button.focus();
  };

  if (!isCaptureId(captureId)) return fail(words.notFound);
  const claim = await sendMessage({ type: 'claim-capture', captureId }).catch(() => undefined);
  if (!isClaimReply(claim)) {
    // This frame owns nothing, so it cannot close itself either; the page removes it shortly.
    return fail(words.taken);
  }
  const close = () => {
    void sendMessage({ type: 'close-canvas', captureId }).catch(() => undefined);
  };

  try {
    const blob = await pixels.take(captureId);
    if (!blob) throw new Error('The screenshot is gone');
    const { surface, sensitiveRects, uninspectableRects = [] } = claim;
    const frame: AnnotationFrame = {
      id: captureId,
      surface,
      asset: { kind: 'blob', blob, mime: 'image/png', source: 'browser-screenshot' },
      redactionMasks: sensitiveRects,
      ...(uninspectableRects.length > 0 && { uninspectableRects }),
    };

    const fetchImage: FetchImage = async (url) => {
      const reply = await sendMessage({ type: 'fetch-image', captureId, url });
      const image = isImageReply(reply) ? await pixels.take(reply.imageId) : undefined;
      if (!image) throw new Error('The image could not be fetched');
      return image;
    };
    const resolver = createPixelResolver(fetchImage);
    const settings = withoutHistory(repairSettings(await deps.settings.load()));
    const { plugins, skipped } = createPlugins(
      'extension',
      {
        pixels: resolver,
        collectEnv: () => claim.environment,
        ...(deps.historyStore && { sessionStore: deps.historyStore }),
      },
      settings.plugins,
    );
    const pluginHost = createPluginHost({
      host: 'extension',
      plugins,
      ...(deps.compositor && { compositor: withLazyPixels(deps.compositor, resolver) }),
    });
    const { failed } = await pluginHost.setup();
    // The session carries it to every output, so the switch of the plugin has to count here as well.
    const environment = pluginHost.list('enricher').some(({ id }) => id === ENV_CONTEXT_PLUGIN_ID)
      ? claim.environment
      : undefined;

    const runtimeCapabilities: CaptureResult['runtimeCapabilities'] = {
      resolveDomAt: async (shape) => {
        const reply = await sendMessage({ type: 'resolve-dom', captureId, shape });
        return isDomReply(reply)
          ? reply.dom
          : { status: 'unavailable', reason: 'The page did not answer' };
      },
    };
    pluginHost.attachFrame({ frame, runtimeCapabilities });
    const session = createSession({ scopeKey: scopeOf(surface.pageUrl), frame });

    const outputs = pluginHost.list('output').map(({ id }) => id);

    const container = document.createElement('div');
    container.className = 'canvas-container';
    root.append(container);
    deps.mountAnnotator(container, {
      host: 'extension',
      frame,
      pluginHost,
      layout: 'fullscreen',
      language,
      outputs: outputRoles(outputs, settings.sendTo),
      initialSession: environment ? setEnvironment(session, environment) : session,
      // Every capture starts a new session in a new frame, so no draft is ever loaded again.
      confirmClose: true,
      ...(environment && { environment }),
      onClose: () => {
        void pluginHost.dispose();
        close();
      },
    });

    const problems = [
      ...skipped.map(({ id, reason }) => words.problem(id, words.skipped[reason])),
      ...failed.map(({ pluginId }) => words.startFailed(pluginId)),
    ];
    status.classList.add('is-note');
    text.textContent = [words.scope, ...problems].join(words.join);
    setTimeout(() => status.remove(), SCOPE_NOTE_MS);
  } catch {
    root.querySelector('.canvas-container')?.remove();
    fail(words.failed, close);
  }
}

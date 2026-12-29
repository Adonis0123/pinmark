import { captureDisplayMediaViewport } from '@ua/browser';
import type { CapturePlugin } from '@ua/core';
import { defaultIdGen } from '@ua/core';
import { EMPTY_SCHEMA } from './config-schema.js';
import { definePluginMeta, named, pluginBase } from './meta.js';
import {
  buildPageFrame,
  createPageDomResolver,
  hideDocOverlays,
  unwrapPageTarget,
} from './page-capture-shared.js';
import type { BuiltinPorts } from './ports.js';
import { isPageTarget } from './ports.js';

export const pageScreenshotDisplayMediaMeta = definePluginMeta({
  id: 'page-screenshot-display-media',
  kind: 'capture',
  ...named(
    { en: 'Page capture (screen share)', zh: '网页截屏（屏幕共享）' },
    {
      en: 'Captures the current browser tab viewport via screen share with live DOM lookup.',
      zh: '嵌入式 SDK 用：通过浏览器的屏幕共享取一帧画面，并关联页面元素信息。',
    },
  ),
  supports: ['sdk'],
  capabilities: ['read:clean-image', 'read:dom'],
  defaultEnabled: true,
  status: 'ready',
  configSchema: EMPTY_SCHEMA,
});

export type DisplayMediaPluginOptions = Pick<BuiltinPorts, 'hideOverlay' | 'getDisplayMedia'> & {
  allowProdReact?: boolean;
  locateSource?: (element: Element) => unknown;
};

function acceptsTarget(target: unknown): boolean {
  if (!isPageTarget(target)) return false;
  if ('nodeType' in target && target.nodeType === 9) return true;
  const engine = (target as { engine?: 'display-media' | 'snapdom' }).engine;
  return engine === undefined || engine === 'display-media';
}

export function createDisplayMediaCapture(
  options: DisplayMediaPluginOptions = {},
): CapturePlugin & { readonly id: 'page-screenshot-display-media' } {
  return {
    ...pluginBase(pageScreenshotDisplayMediaMeta),
    kind: 'capture',
    canCapture: acceptsTarget,
    async capture(target, signal) {
      if (!acceptsTarget(target)) {
        throw new Error('Expected a page target for display-media capture');
      }
      const parsed = unwrapPageTarget(target);
      if (!parsed) {
        throw new Error('No document available for display-media capture');
      }
      signal.throwIfAborted();
      const { document: doc } = parsed;
      const captured = await captureDisplayMediaViewport({
        document: doc,
        hideOverlay: options.hideOverlay ?? (() => hideDocOverlays(doc)),
        ...(options.getDisplayMedia && { getDisplayMedia: options.getDisplayMedia }),
        signal,
      });
      const frame = buildPageFrame(defaultIdGen(), captured);
      const resolveDom = createPageDomResolver(
        doc,
        () => captured.snapshot,
        () => captured.surface.geometry.cssRect,
        options,
      );
      return {
        frame,
        runtimeCapabilities: { resolveDomAt: resolveDom },
      };
    },
  };
}

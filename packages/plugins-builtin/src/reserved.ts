import type { AnnotatorPlugin, CapturePlugin, EnricherPlugin } from '@ua/core';
import { PluginError } from '@ua/core';
import { EMPTY_SCHEMA } from './config-schema.js';
import type { PluginMeta } from './meta.js';
import { pluginBase } from './meta.js';

/** Shape reserved for `extras['console-errors'].entries`. */
export type ConsoleErrorEntry = {
  level: 'error' | 'warn';
  message: string;
  at: number;
  source?: string;
};

/** Shape reserved for `extras['failed-requests'].entries`. */
export type FailedRequestEntry = {
  method: string;
  url: string;
  /** 0 when there was no response. */
  status: number;
  at: number;
};

const slot = (
  meta: Pick<PluginMeta, 'id' | 'kind' | 'label' | 'description' | 'supports' | 'capabilities'>,
): PluginMeta => ({ ...meta, defaultEnabled: false, status: 'reserved', configSchema: EMPTY_SCHEMA });

export const consoleErrorsMeta = slot({
  id: 'console-errors',
  kind: 'enricher',
  label: '控制台报错',
  description: '附上最近的控制台报错。',
  supports: ['sdk', 'extension'],
  capabilities: ['read:dom'],
});

export const failedRequestsMeta = slot({
  id: 'failed-requests',
  kind: 'enricher',
  label: '失败的网络请求',
  description: '附上最近失败的网络请求摘要。',
  supports: ['sdk', 'extension'],
  capabilities: ['read:dom'],
});

export const pageScreenshotSnapdomMeta = slot({
  id: 'page-screenshot-snapdom',
  kind: 'capture',
  label: '网页截屏（重绘 DOM）',
  description: '嵌入式 SDK 用：把网页元素重新画成图片。',
  supports: ['sdk'],
  capabilities: ['read:dom', 'read:clean-image'],
});

export const pageScreenshotDisplayMediaMeta = slot({
  id: 'page-screenshot-display-media',
  kind: 'capture',
  label: '网页截屏（屏幕共享）',
  description: '嵌入式 SDK 用：通过浏览器的屏幕共享取一帧画面。',
  supports: ['sdk'],
  capabilities: ['read:clean-image'],
});

function notImplemented(meta: PluginMeta): PluginError {
  return new PluginError(`Plugin "${meta.id}" is not implemented yet`, meta.id);
}

/** `setup` rejects, so the host reports the plugin as failed and never calls it. */
function reservedBase(meta: PluginMeta): Omit<AnnotatorPlugin, 'kind'> {
  return {
    ...pluginBase(meta),
    setup: () => {
      throw notImplemented(meta);
    },
  };
}

const reservedEnricher = (meta: PluginMeta) => (): EnricherPlugin => ({
  ...reservedBase(meta),
  kind: 'enricher',
  enrichItem: async () => {
    throw notImplemented(meta);
  },
});

const reservedCapture = (meta: PluginMeta) => (): CapturePlugin => ({
  ...reservedBase(meta),
  kind: 'capture',
  canCapture: () => false,
  capture: async () => {
    throw notImplemented(meta);
  },
});

export const createConsoleErrorsEnricher = reservedEnricher(consoleErrorsMeta);
export const createFailedRequestsEnricher = reservedEnricher(failedRequestsMeta);
export const createSnapdomCapture = reservedCapture(pageScreenshotSnapdomMeta);
export const createDisplayMediaCapture = reservedCapture(pageScreenshotDisplayMediaMeta);

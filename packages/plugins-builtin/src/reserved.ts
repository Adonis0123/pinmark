/**
 * Backward-compatible re-exports for the four plugin slots that were originally reserved in v0.1
 * and are now implemented as ready built-in plugins.
 */
export { consoleErrorsMeta, createConsoleErrorsEnricher } from './console-errors.js';
export type { ConsoleErrorEntry } from './console-errors.js';
export { createFailedRequestsEnricher, failedRequestsMeta } from './failed-requests.js';
export type { FailedRequestEntry } from './failed-requests.js';
export {
  createDisplayMediaCapture,
  pageScreenshotDisplayMediaMeta,
} from './page-screenshot-display-media.js';
export { createSnapdomCapture, pageScreenshotSnapdomMeta } from './page-screenshot-snapdom.js';

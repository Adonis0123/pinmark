/** Entry for hosts that choose every plugin themselves. Built-in plugin factories are tree-shakeable. */
export { createAnnotator } from './create-annotator.js';
export type { Annotator, CustomAnnotatorOptions } from './create-annotator.js';
export type {
  AnnotationFrame,
  CapturePlugin,
  EnricherPlugin,
  OutputHelpers,
  OutputPayload,
  OutputPlugin,
  StoragePlugin,
} from '@ua/core';
export * from './shared-exports.js';

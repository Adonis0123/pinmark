/** Entry for hosts that choose every plugin themselves. It never loads the built-in ones. */
export { createAnnotator } from './create-annotator.js';
export type { Annotator, CloseReason, CustomAnnotatorOptions } from './create-annotator.js';
export type { SendContext, SendResult } from './send-output.js';
export { findContainer } from './container.js';
export { formatItemLine } from '@ua/core';
export { imageFromClipboardEvent, imageFromDataTransfer, isEditable } from '@ua/ui';
export type { LanguageOption, OutputRoles } from '@ua/ui';
export type {
  AnnotationFrame,
  AnnotationSession,
  AnnotatorPlugin,
  AttachmentLimits,
  CapturePlugin,
  CaptureResult,
  EnricherPlugin,
  EnvContext,
  ImageCompositor,
  OutputHelpers,
  OutputPayload,
  OutputPlugin,
  PluginError,
  RedactionRules,
  StoragePlugin,
} from '@ua/core';

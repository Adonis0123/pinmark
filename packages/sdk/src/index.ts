export { annotate } from './annotate.js';
export type { AnnotateOptions } from './annotate.js';
export { createAnnotator } from './browser-annotator.js';
export type {
  Annotator,
  AnnotatorTarget,
  BuiltinPluginId,
  BuiltinSettings,
  CreateAnnotatorOptions,
} from './browser-annotator.js';
export type { CloseReason } from './create-annotator.js';
export type { SendContext, SendResult } from './send-output.js';
export { findContainer } from './container.js';
export { createBrowserSetup } from '@ua/plugins-builtin';
export type { BrowserSetup, BrowserSetupOptions } from '@ua/plugins-builtin';
export { formatItemLine } from '@ua/core';
export { imageFromClipboardEvent, imageFromDataTransfer, isEditable } from '@ua/ui';
export type { LanguageOption, OutputRoles } from '@ua/ui';
export type {
  AnnotationSession,
  AnnotatorPlugin,
  AttachmentLimits,
  EnvContext,
  ImageCompositor,
  PluginError,
  RedactionRules,
} from '@ua/core';

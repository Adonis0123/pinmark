/** Entry for hosts that choose every plugin themselves. Built-in plugin factories are tree-shakeable. */
export { createAnnotator } from './create-annotator.js';
export type { Annotator, CloseReason, CustomAnnotatorOptions } from './create-annotator.js';
export type { SendContext, SendResult } from './send-output.js';
export { findContainer } from './container.js';
export { formatItemLine, formatSessionJson } from '@ua/core';
export { imageFromClipboardEvent, imageFromDataTransfer, isEditable } from '@ua/ui';
export type {
  HoverTarget,
  LanguageOption,
  OutputRoles,
  ResolvedTheme,
  RetakeEngine,
  ThemeOption,
} from '@ua/ui';
export {
  createConsoleErrorsEnricher,
  createDisplayMediaCapture,
  createFailedRequestsEnricher,
  createJsonExport,
  createSnapdomCapture,
  isPageTarget,
} from '@ua/plugins-builtin';
export type {
  ConsoleErrorEntry,
  ConsoleErrorsOptions,
  DisplayMediaPluginOptions,
  FailedRequestEntry,
  FailedRequestsOptions,
  JsonExportAction,
  JsonExportOptions,
  JsonExportReceipt,
  PageTarget,
  PageTargetObject,
  SnapdomFn,
  SnapdomPluginOptions,
} from '@ua/plugins-builtin';
export type {
  AnnotationFrame,
  AnnotationSession,
  AnnotationShape,
  AnnotatorPlugin,
  ArrowShape,
  AttachmentLimits,
  CapturePlugin,
  CaptureResult,
  EnricherPlugin,
  EnvContext,
  ImageCompositor,
  InteractiveState,
  OutputHelpers,
  OutputPayload,
  OutputPlugin,
  PluginError,
  RedactionRules,
  StoragePlugin,
} from '@ua/core';

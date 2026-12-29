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
export {
  createBrowserSetup,
  createConsoleErrorsEnricher,
  createDisplayMediaCapture,
  createFailedRequestsEnricher,
  createJsonExport,
  createSnapdomCapture,
  isPageTarget,
} from '@ua/plugins-builtin';
export type {
  BrowserSetup,
  BrowserSetupOptions,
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
export type {
  AnnotationSession,
  AnnotationShape,
  AnnotatorPlugin,
  ArrowShape,
  AttachmentLimits,
  CaptureResult,
  EnvContext,
  ImageCompositor,
  InteractiveState,
  PluginError,
  RedactionRules,
} from '@ua/core';

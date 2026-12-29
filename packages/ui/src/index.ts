export { mountAnnotator } from './annotator.js';
export { mountAnnotatorStatus } from './status.js';
export type { AnnotatorStatusHandle, AnnotatorStatusOptions } from './status.js';
export { defaultScopeKey } from './scope.js';
export { imageFromClipboardEvent, imageFromDataTransfer, isEditable } from './transfer.js';
export type {
  AnnotatorHandle,
  LanguageOption,
  MountAnnotatorOptions,
  OutputRoles,
} from './options.js';
export { stringsFor } from './strings.js';
export type { Language, Strings } from './strings.js';
export { applyTheme, resolveTheme } from './theme.js';
export type { ResolvedTheme, ThemeOption } from './theme.js';
export { deepActiveElement } from './layers.js';
export { createRetakeBar } from './retake.js';
export type { RetakeBar, RetakeBarOptions, RetakeEngine, RetakeState } from './retake.js';
export { createInspectorPopover } from './inspector.js';
export type { InspectorCopyFn, InspectorPopover, InspectorPopoverOptions } from './inspector.js';
export { createHoverHighlight } from './hover-highlight.js';
export type { HoverHighlight, HoverHighlightOptions, HoverTarget } from './hover-highlight.js';
export type { Tool } from './capsule.js';

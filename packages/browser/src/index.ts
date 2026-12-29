export { createImageCompositor } from './image/compositor.js';
export type { ImageCompositorOptions } from './image/compositor.js';
export { ImageUnreadableError, isImageUnreadableError } from './image/errors.js';
export type { ImageUnreadableReason } from './image/errors.js';
export { layoutMarks, MARK_COLOR, MARK_OUTLINE_COLOR } from './image/marks.js';
export type { MarkItem, MarkLayout } from './image/marks.js';
export { blackoutPixels, cropPixelRect } from './image/pixels.js';
export type { BitmapSize } from './image/pixels.js';

export { prepareDomSnapshot, recheckSnapshot } from './dom/snapshot.js';
export type {
  DomSnapshot,
  PrepareSnapshotOptions,
  RecheckSnapshotOptions,
  SnapshotDetails,
  SnapshotNode,
} from './dom/snapshot.js';
export { isGeneratedId } from './dom/describe.js';
export { findMagneticTarget, seenBoxOf } from './dom/magnet.js';
export type { FindMagneticTargetOptions, MagneticTarget } from './dom/magnet.js';
export { isPrivateElement, isSensitiveField } from './dom/privacy-predicates.js';
export { MAX_ATTRIBUTE, MAX_TEXT, RAW_TEXT_LIMIT, readInteractiveState } from './dom/reader.js';
export { resolveArrowEnds, resolveDomAt } from './dom/resolve.js';
export type { ResolveDomOptions } from './dom/resolve.js';
export { measureViewport } from './dom/viewport.js';
export type { ViewportSize } from './dom/viewport.js';

export { readElementSource } from './source/read.js';
export type { ReadSourceOptions } from './source/read.js';
export { SAFE_PROP_ALLOWLIST, sanitizeElementSource } from './source/sanitize.js';
export type { ElementSource, RawElementSource } from './source/sanitize.js';

export { createIndexedDbStore } from './storage/indexed-db.js';
export type { IndexedDbStore, IndexedDbStoreOptions } from './storage/indexed-db.js';

export { captureDisplayMediaViewport } from './capture/display-media.js';
export type {
  DisplayMediaCaptureOptions,
  ViewportCaptureOutput,
} from './capture/display-media.js';
export { captureSnapdomViewport } from './capture/snapdom.js';
export type { SnapdomCaptureOptions, SnapdomFn, SnapdomResult } from './capture/snapdom.js';

export {
  createConsoleErrorCollector,
  createFailedRequestCollector,
} from './diagnostics/buffers.js';
export type {
  ConsoleCollectorOptions,
  DiagnosticCollector,
  DiagnosticEntryConsole,
  DiagnosticEntryRequest,
  DiagnosticQueryOptions,
  RequestCollectorOptions,
} from './diagnostics/buffers.js';

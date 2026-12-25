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
export { MAX_ATTRIBUTE, MAX_TEXT } from './dom/reader.js';
export { resolveDomAt } from './dom/resolve.js';
export type { ResolveDomOptions } from './dom/resolve.js';
export { measureViewport } from './dom/viewport.js';
export type { ViewportSize } from './dom/viewport.js';

export { readElementSource } from './source/read.js';
export { sanitizeElementSource } from './source/sanitize.js';
export type { ElementSource, RawElementSource } from './source/sanitize.js';

export { createIndexedDbStore } from './storage/indexed-db.js';
export type { IndexedDbStore, IndexedDbStoreOptions } from './storage/indexed-db.js';

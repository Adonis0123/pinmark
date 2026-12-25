import type { AnnotationShape, BBoxPct, DomEnrichment } from '@ua/core';
import type { mountAnnotator } from '@ua/ui';

export type { AnnotatorHandle, MountAnnotatorOptions } from '@ua/ui';
export type MountAnnotator = typeof mountAnnotator;

/** Both lists are percentages of the viewport. */
export type PageScan<Snapshot> = {
  snapshot: Snapshot;
  /** Get blacked out. */
  sensitiveRects: BBoxPct[];
  /** Could not be searched for sensitive fields. The user is told before anything is sent. */
  uninspectableRects: BBoxPct[];
};

/** DOM access inside the annotated page, implemented by `@ua/browser`. */
export interface PageDomPort<Snapshot = unknown> {
  /**
   * Runs right before the screenshot. Throwing cancels the capture, because nobody knows then what
   * must be hidden.
   */
  prepare(): PageScan<Snapshot>;
  /**
   * Runs right after the screenshot. The snapshot is marked stale if things moved, and the areas
   * cover the positions before and after. Throwing cancels the capture as well.
   */
  recheck(snapshot: Snapshot): PageScan<Snapshot>;
  resolveAt(
    shape: AnnotationShape,
    options: {
      snapshot: Snapshot;
      /**
       * Called with the matched element. Returns raw, untrusted source information if it has any.
       * Left out when the user did not ask for it.
       */
      locateSource?: (element: Element) => unknown;
      /** Takes the overlay out of hit testing while `run` (and its promise) is working. */
      withOverlayHidden: <T>(run: () => T) => T;
    },
  ): Promise<DomEnrichment>;
}

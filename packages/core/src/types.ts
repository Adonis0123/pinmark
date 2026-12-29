/** Percent coordinates, 0..100, full float precision. Round only when formatting output. */
export type PointPct = { x: number; y: number };

/** Percent rectangle. Finite, each value 0..100, x+w<=100 and y+h<=100 (see `assertBBoxPct`). */
export type BBoxPct = { x: number; y: number; w: number; h: number };

/** Signed perpendicular sagitta at midpoint as % of chord length, clamped to [-50, 50]. 0/omitted = straight. */
export type ArrowShape = {
  kind: 'arrow';
  fromPct: PointPct;
  toPct: PointPct;
  bend?: number;
};

export type AnnotationShape =
  | { kind: 'pin'; pointPct: PointPct }
  | { kind: 'box'; bboxPct: BBoxPct }
  | ArrowShape;

export type CaptureSource = 'original-media' | 'browser-screenshot' | 'host-callback';

export type ImageAsset =
  | { kind: 'blob'; blob: Blob; mime: string; source: CaptureSource }
  | { kind: 'url'; url: string; reason: 'cors' | 'tainted' | 'host-only' };

export type CaptureGeometry = {
  bitmapW: number;
  bitmapH: number;
  /**
   * CSS rectangle the bitmap covers: the content box for media, the viewport for pages.
   * For pages `w`/`h` must be the fractional viewport size including the scrollbar gutter.
   * Measure it with a fixed `100vw x 100vh` probe; `innerWidth`/`innerHeight` are integers and
   * shift points by up to about 1 CSS px at 110%..150% zoom.
   */
  cssRect: { x: number; y: number; w: number; h: number };
};

export type SurfaceMeta =
  | {
      kind: 'media';
      mediaType: 'image' | 'canvas' | 'video';
      naturalW: number;
      naturalH: number;
      mediaTimeSec?: number;
      srcUrl?: string;
    }
  | {
      kind: 'viewport';
      pageUrl: string;
      pageTitle: string;
      geometry: CaptureGeometry;
      /** Diagnostics only. Never use it to convert coordinates. */
      dpr: number;
      scrollX: number;
      scrollY: number;
    };

export type InteractiveState = {
  disabled?: boolean;
  checked?: boolean | 'mixed';
  expanded?: boolean;
  selected?: boolean;
  pressed?: boolean | 'mixed';
  invalid?: boolean;
  required?: boolean;
  readonly?: boolean;
};

export type DomMatch = {
  tagName: string;
  cssSelector: string;
  confidence: 'high' | 'low' | 'stale';
  testId?: string;
  role?: string;
  ariaLabel?: string;
  /** Visible text only, at most 120 characters. */
  textSnippet?: string;
  textTruncated?: boolean;
  interactiveState?: InteractiveState;
  /** Allowlisted 10-12 properties. */
  computedStyles?: Record<string, string>;
  source?: {
    framework: 'react' | 'vue' | 'svelte' | 'solid' | 'preact';
    /** Repository-relative. Machine-specific prefixes must be stripped. */
    relativeFilePath?: string;
    line?: number;
    column?: number;
    componentStack: string[];
    /** Opt-in: sanitized own prop names (max 16). */
    propKeys?: string[];
    /** Opt-in: strictly allowlisted non-sensitive primitive enum props. */
    safeProps?: Record<string, string | number | boolean>;
  };
};

export type DomEnrichment =
  | { status: 'matched'; capturedAt: number; matches: DomMatch[] }
  | { status: 'cross_origin_iframe'; iframeHost?: string }
  | { status: 'detached'; fallbackSelector?: string; fallbackTag?: string }
  | { status: 'unavailable'; reason?: string };

/** Pixel area to black out, marked by the user or detected automatically. */
export type RedactionMaskRect = BBoxPct;

export type AnnotationFrame = {
  id: string;
  surface: SurfaceMeta;
  /** Clean original. When `redactionMasks` is not empty, outgoing images must be redrawn first. */
  asset: ImageAsset;
  redactionMasks: RedactionMaskRect[];
  /**
   * Areas of the picture, in the same percentages, that could not be searched for sensitive fields,
   * e.g. closed shadow roots. Set by whoever takes a picture of page content. Users are told before
   * anything leaves; nothing is hidden automatically.
   */
  uninspectableRects?: RedactionMaskRect[];
};

export type AssetId = string;

/** Where an asset came from decides which exit rule applies. Pictures of the page are not here yet. */
export type SessionAssetOrigin = 'user-attachment';

/**
 * A picture the session owns. Items point to it by id, so it stays the same asset after it was
 * stored, read back or sent to another process. There is no place for the original file name on
 * purpose: it may hold private data. Make one with `createAttachment`.
 */
export type SessionAsset = {
  id: AssetId;
  blob: Blob;
  mime: string;
  origin: SessionAssetOrigin;
  /** Natural size in px, when known. */
  w?: number;
  h?: number;
  byteLength: number;
};

export type AnnotationItem = {
  id: string;
  frameId: string;
  seq: number;
  shape: AnnotationShape;
  comment: string;
  /**
   * Reference images of this comment, in the order shown. Ids in `session.assets`, never shared
   * with another item. Left out when there are none.
   */
  attachmentIds?: AssetId[];
  createdAt: number;
  /** Bumped by user edits only, never by enrichment, so parallel enrichers stay valid. */
  revision: number;
  enrichment: {
    dom?: DomEnrichment;
    /** Target endpoint DOM for `arrow` shapes (`toPct`). */
    toDom?: DomEnrichment;
    cropAsset?: { kind: 'blob'; blob: Blob; mime: string };
    /** First-level key is the plugin id. */
    extras?: Record<string, Record<string, unknown>>;
  };
};

export type AnnotationSession = {
  id: string;
  /** Isolates drafts and history per host scope. */
  scopeKey: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
  /** Exactly one in v1; the array is reserved for multi-frame sessions. */
  frames: AnnotationFrame[];
  items: AnnotationItem[];
  /** Only assets that an item references. `addItem` and the like keep both in step. */
  assets: Record<AssetId, SessionAsset>;
  /** Same for the whole session, with or without items. Set it with `setEnvironment`. */
  environment?: EnvContext;
};

export type HostKind = 'sdk' | 'extension';

/** Declared for review and settings UI. Core validates the names but does not sandbox plugins. */
export type PluginCapability = 'read:clean-image' | 'read:redacted-image' | 'read:dom' | 'network';

export interface PluginBase {
  /** `[A-Za-z0-9][A-Za-z0-9._-]*`, unique per host. */
  readonly id: string;
  readonly supports: HostKind[];
  readonly capabilities?: PluginCapability[];
  readonly configSchema?: Record<string, unknown>;
  setup?(ctx: { host: HostKind }): Promise<void> | void;
  dispose?(): Promise<void> | void;
}

export interface CaptureResult {
  frame: AnnotationFrame;
  /** Runtime only. Resolves when background HD capture replaces an initial live placeholder frame. */
  pendingFrame?: Promise<CaptureResult>;
  /** Runtime only. Never serialize or store it. */
  runtimeCapabilities?: {
    resolveDomAt?: (shape: AnnotationShape, signal: AbortSignal) => Promise<DomEnrichment>;
  };
}

export interface CapturePlugin extends PluginBase {
  readonly kind: 'capture';
  canCapture(target?: unknown): boolean;
  capture(target: unknown, signal: AbortSignal): Promise<CaptureResult>;
}

export interface EnricherPlugin extends PluginBase {
  readonly kind: 'enricher';
  /** Synchronous, runs right before capture. The host keeps the return value per plugin id. */
  prepare?(ctx: { target?: unknown }): unknown;
  enrichItem(
    item: Readonly<AnnotationItem>,
    ctx: {
      sessionMeta: Pick<AnnotationSession, 'id' | 'scopeKey' | 'revision'>;
      frame: Readonly<AnnotationFrame>;
      prepared?: unknown;
      runtimeCapabilities?: CaptureResult['runtimeCapabilities'];
      signal: AbortSignal;
    },
  ): Promise<Partial<AnnotationItem['enrichment']>>;
}

export interface StoragePlugin extends PluginBase {
  readonly kind: 'storage';
  /**
   * Names the data behind this plugin. A stored draft has one owner at a time, and the name tells
   * which annotators, also in other tabs, would share it: plugins that reach the same data must give
   * the same one. Default: the plugin id. `null` says that only this very object reaches the data,
   * as with memory.
   */
  readonly storeName?: string | null;
  saveDraft(session: AnnotationSession, signal: AbortSignal): Promise<void>;
  loadDraft(scopeKey: string, signal: AbortSignal): Promise<AnnotationSession | null>;
  clearDraft(scopeKey: string): Promise<void>;
  pushHistory(session: AnnotationSession, signal: AbortSignal): Promise<void>;
  listHistory(scopeKey: string, limit?: number): Promise<AnnotationSession[]>;
  purgeExpired(now?: number): Promise<number>;
}

/**
 * A reference image on its way out. `assetId` is what lets it pass: core looks it up in the session
 * and sends the registered blob under the name core made, whatever `blob` and `filename` say.
 */
export type OutputAttachment = {
  assetId: AssetId;
  /** `seq` of the annotation. */
  seq: number;
  /** Position within the annotation, from 1. */
  index: number;
  blob: Blob;
  /** `ref-<seq>-<index>.<ext>`, the name that the formatted text uses. */
  filename: string;
};

export type OutputPayload =
  | { kind: 'text'; text: string }
  | { kind: 'json'; data: Record<string, unknown>; filename: string }
  | { kind: 'image'; image: ImageAsset; filename: string }
  | {
      kind: 'bundle';
      text: string;
      annotatedPng?: Blob;
      cleanAsset?: ImageAsset;
      crops?: Array<{ seq: number; blob: Blob }>;
      attachments?: OutputAttachment[];
    }
  | {
      kind: 'multipart';
      metadata: Record<string, unknown>;
      /** `assetId` marks a reference image, see `OutputAttachment`. */
      files: Array<{ field: string; filename: string; blob: Blob; assetId?: AssetId }>;
    };

/**
 * Where a delivery ends on this device. With `clipboard` only text or one picture fits, so reference
 * images are saved as files. `clipboard-and-download`: the text is copied and the pictures are saved.
 * `sendsTo` is the web address of whoever receives the content instead. Previews show only its scheme
 * and host, because the rest can be a secret.
 */
export type OutputDelivery =
  | 'clipboard'
  | 'download'
  | 'clipboard-and-download'
  | { sendsTo: string };

/**
 * Words for the person, in every language that the layer speaks. An error that a plugin throws may
 * carry them as `wordings`: the layer then shows those instead of `message`, which stays English.
 */
export type Wordings = { readonly en: string; readonly zh: string };

/**
 * A session counts as sent, and its draft is cleared, only when the payload that `deliver` gets
 * holds all of it. Anything less keeps the session open:
 *
 * - Every comment, in one of the two forms that redaction passes unchanged. Either as the line that
 *   `formatItemLine` makes of its annotation, from the start of a line to the end of one, in `text`
 *   or in any text inside the `metadata` of a multipart payload: `text.formatAnnotatedMarkdown` and
 *   `text.formatImageEditPrompt` write these lines. Or, in such `metadata`, as a `comment` field
 *   beside the `seq` of its annotation. A line that is shortened, indented, worded in another way
 *   or ended with CRLF has not left, and neither has a `comment` field that is not the comment as
 *   the user wrote it.
 * - Every reference image, by its `assetId`.
 * - The picture, when the output left it out without an `imageProblem` and an export of the menu
 *   can give it: the user is sent there, and the session is sent once the picture has left that
 *   way. An output for the clipboard may leave it to a second copy, which the layer offers right
 *   after the first one.
 */
export interface OutputPlugin<TResult = void> extends PluginBase {
  readonly kind: 'output';
  /** The name in lists. Shown in every language that `labels` leaves out. */
  readonly label: string;
  readonly labels?: Wordings;
  format(
    session: Readonly<AnnotationSession>,
    options: { itemIds?: string[]; signal: AbortSignal },
    helpers: OutputHelpers,
  ): Promise<OutputPayload>;
  /**
   * The part of the payload that `deliver` sends right now. Needed when the payload also carries
   * something for other uses, because previews promise to show exactly what leaves the page.
   */
  outgoing?(payload: OutputPayload): OutputPayload;
  /**
   * The error that kept the picture out of what `format` returned last, when the text goes without
   * it. Previews name the reason from it. Undefined when there is a picture or none was wanted.
   */
  imageProblem?(): unknown;
  /**
   * Names the effect of `deliver` right now, so that buttons do not promise to send what is only
   * copied. Leave it out when the content goes to someone without an address, such as the host app.
   */
  delivery?(): OutputDelivery;
  /** Called synchronously by `deliverOutput`, so clipboard writes keep the user activation. */
  deliver(payload: OutputPayload, options: { signal: AbortSignal }): Promise<TResult>;
}

export type AnnotatorPlugin =
  | CapturePlugin
  | EnricherPlugin
  | StoragePlugin
  | OutputPlugin<unknown>;

/**
 * Bitmap work that core cannot do. The browser kernel implements it and the host app injects it into
 * `createPluginHost`. Every method must black out all `masks` before drawing anything else, and
 * must reject when it cannot read the pixels. Results are PNG blobs; an empty type is read as PNG.
 */
export interface ImageCompositor {
  redact(input: {
    asset: ImageAsset;
    masks: readonly RedactionMaskRect[];
    signal: AbortSignal;
  }): Promise<Blob>;
  /** Numbered set-of-marks image. */
  annotate(input: {
    asset: ImageAsset;
    masks: readonly RedactionMaskRect[];
    items: ReadonlyArray<Pick<AnnotationItem, 'seq' | 'shape'>>;
    signal: AbortSignal;
  }): Promise<Blob>;
  crop(input: {
    asset: ImageAsset;
    masks: readonly RedactionMaskRect[];
    region: BBoxPct;
    signal: AbortSignal;
  }): Promise<Blob>;
}

export type FormatOptions = {
  /** Limits output to these items; original `seq` numbers are kept. Unknown ids throw. */
  itemIds?: readonly string[] | undefined;
};

export type MarkdownFormatOptions = FormatOptions & {
  /** Wins over `session.environment`, which wins over an item's `extras['env-context']`. */
  environment?: EnvContext | undefined;
  /** UTF-8 byte ceiling for progressive untrusted-data trimming. Default 32_768; 0 disables trimming. */
  maxBytes?: number | undefined;
};

/**
 * Image helpers bound to one session, its masks and the selected items.
 *
 * With masks, return the blobs from `format` exactly as received: never clone, store or send them
 * to another process first, or the output is blocked. See "图片与遮挡" in the README.
 */
export interface OutputImageHelpers {
  /** Original asset untouched when there are no masks, otherwise a redrawn PNG. */
  outputAsset(): Promise<ImageAsset>;
  annotated(): Promise<Blob>;
  crop(region: BBoxPct): Promise<Blob>;
}

export interface OutputHelpers {
  readonly text: {
    formatPct(value: number): string;
    formatShape(shape: AnnotationShape): string;
    fenceUntrusted(data: unknown): string;
    formatImageEditPrompt(session: Readonly<AnnotationSession>, options?: FormatOptions): string;
    formatAnnotatedMarkdown(
      session: Readonly<AnnotationSession>,
      options?: MarkdownFormatOptions,
    ): string;
    formatSessionJson(
      session: Readonly<AnnotationSession>,
      options?: MarkdownFormatOptions,
    ): Record<string, unknown>;
  };
  readonly images: OutputImageHelpers;
  /** Reference images of the selected items. Masks do not apply: the user supplied them. */
  readonly attachments: readonly OutputAttachment[];
}

/**
 * Browser and system facts, printed in the separate Environment section. Stored as
 * `session.environment`; an `env-context` enricher may also write it to its extras bucket.
 */
export type EnvContext = {
  browser: { name: string; version: string };
  os: { name: string; platform: string; version?: string };
  language: string;
  timeZone: string;
  /** CSS px. */
  viewport: { w: number; h: number };
  /** Screen resolution as reported by the browser. */
  screen: { w: number; h: number };
  dpr: number;
  /** 1 means 100%. Leave it out when the host cannot measure it. */
  pageZoom?: number;
  /** Redacted by the collector, and again on output. */
  url: string;
  title: string;
};

/**
 * Identity of a page at capture time. Take one before and one after the screenshot call and
 * discard the frame unless `isSameCaptureOwnership` returns true.
 *
 * A `captureId` may be claimed once only: the extension must refuse a second claim, because any
 * page can embed the same extension frame URL again.
 */
export type CaptureOwnership = {
  captureId: string;
  windowId: number;
  tabId: number;
  documentId: string;
  /**
   * Counter bumped on every tab activation or navigation. Without it, switching away and back
   * during the capture is undetectable because all ids match again.
   */
  switchCount: number;
};

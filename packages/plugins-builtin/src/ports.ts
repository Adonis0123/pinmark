import type {
  AnnotationShape,
  DomEnrichment,
  EnvContext,
  ImageAsset,
  StoragePlugin,
  Wordings,
} from '@ua/core';

/**
 * The picture did not arrive although the site did not refuse it. The message is shown to the user.
 * `canRetry` is false when the same request gets the same answer, like that of a missing file.
 */
export class ImageRequestError extends Error {
  readonly canRetry: boolean;
  /** Undefined when the reason is known in one language only. */
  readonly wordings: Wordings | undefined;

  constructor(reason: string | Wordings, options: { cause?: unknown; canRetry?: boolean } = {}) {
    super(typeof reason === 'string' ? reason : reason.en, options);
    this.wordings = typeof reason === 'string' ? undefined : reason;
    this.name = 'ImageRequestError';
    this.canRetry = options.canRetry ?? true;
  }
}

/**
 * Downloads the original bytes of an image. Must reject when they cannot be read: with an
 * `ImageRequestError` that says why, or with the `TypeError` of `fetch` or a `SecurityError` when
 * the browser keeps them from the page. Any other error counts as a failure that stays.
 */
export type FetchImage = (url: string, signal: AbortSignal) => Promise<Blob>;

export interface PixelResolver {
  /**
   * Turns a linked image into its original bytes. Returns the linked asset unchanged when the site
   * refuses them. Rejects when aborted, and with an `ImageRequestError` for every other reason.
   */
  resolve(asset: ImageAsset, signal: AbortSignal): Promise<ImageAsset>;
  /** The bytes turned out to be damaged: the next `resolve` asks for them again. */
  forget?(asset: ImageAsset): void;
}

export type MediaElement = HTMLImageElement | HTMLCanvasElement | HTMLVideoElement;

/** Draws the current picture of the element to a PNG. Rejects with `SecurityError` when tainted. */
export type GrabFrame = (element: MediaElement) => Promise<Blob>;

/** DOM hit testing, implemented by the browser kernel. */
export interface DomHitPort {
  /** Synchronous page snapshot taken right before the capture. */
  prepare(target?: unknown): unknown;
  resolveAt(
    shape: AnnotationShape,
    options: { snapshot: unknown; includeSource: boolean; signal: AbortSignal },
  ): Promise<DomEnrichment>;
}

/** Persistent store with the same members as a core `StoragePlugin`, from the browser kernel. */
export type SessionStorePort = Pick<
  StoragePlugin,
  | 'storeName'
  | 'saveDraft'
  | 'loadDraft'
  | 'clearDraft'
  | 'pushHistory'
  | 'listHistory'
  | 'purgeExpired'
>;

export interface ClipboardPort {
  writeText(text: string): Promise<void>;
  /**
   * Must call `navigator.clipboard.write` before returning and pass the promise on, otherwise the
   * user activation of the click is gone by the time the image is ready.
   */
  writePng(png: Blob | Promise<Blob>): Promise<void>;
}

/** Hands a file to the browser's download flow. */
export type SaveFile = (blob: Blob, filename: string) => void;

export type ClipboardAction = 'copy-text' | 'copy-png' | 'download';

/** Everything is optional: a missing port falls back to the browser or disables one plugin. */
export type BuiltinPorts = {
  domHit?: DomHitPort;
  sessionStore?: SessionStorePort;
  /** Default: CORS `fetch`. The extension injects one that goes through its service worker. */
  fetchImage?: FetchImage;
  /**
   * Default: one built on `fetchImage`. Give the same instance to `withLazyPixels`, otherwise a
   * linked image is downloaded twice.
   */
  pixels?: PixelResolver;
  grabFrame?: GrabFrame;
  /** Default: `collectEnvContext()`, which describes the document this code runs in. */
  collectEnv?: () => EnvContext | undefined;
  clipboard?: ClipboardPort;
  saveFile?: SaveFile;
  /** Used by the webhook only. */
  httpFetch?: typeof fetch;
  /** Read synchronously on deliver. Wins over the configured action of the plugin. */
  chooseAction?: (pluginId: string) => ClipboardAction | undefined;
  now?: () => number;
};

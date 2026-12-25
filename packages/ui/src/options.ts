import type {
  AnnotationFrame,
  AnnotationSession,
  CaptureResult,
  EnvContext,
  HostKind,
  PluginHost,
} from '@ua/core';
import type { Language } from './strings.js';

/** `auto` goes by the browser: Chinese for every Chinese locale, English for the rest. */
export type LanguageOption = Language | 'auto';

/**
 * Output plugin ids behind the fixed buttons. An id that is not registered and ready is ignored
 * and the default applies.
 */
export type OutputRoles = {
  /**
   * Preselected in the send preview. The SDK fills it in, see its `outputs` option. A layer that is
   * mounted without it takes `image-edit-prompt`, else the first output.
   */
  send?: string;
  /**
   * Source of "Copy text". Default: the output currently chosen for sending, or another one when
   * that is the screenshot, uses the network or gives no text.
   */
  text?: string;
  /** Must return the numbered PNG together with its Markdown. Default: `ai-clipboard-som`. */
  annotated?: string;
  /**
   * Must return a PNG. For a selected area it receives a session whose only item is a box, and
   * that box is the area to crop; without items it returns the whole image. Default:
   * `screenshot-export`.
   */
  screenshot?: string;
};

export type MountAnnotatorOptions = {
  host: HostKind;
  frame: AnnotationFrame;
  /** `setup()` must have run. The caller owns it and disposes it. */
  pluginHost: PluginHost;
  layout?: 'fullscreen' | 'inline';
  /** What the layer speaks, decided once when it mounts. Default: `auto`. */
  language?: LanguageOption;
  /** The media element to follow in `inline` layout. */
  target?: Element;
  /** Restores a draft. Its own first frame is shown and `frame` is ignored. */
  initialSession?: AnnotationSession;
  /** Pass it only for a frame that was not captured or attached through `pluginHost`. */
  runtimeCapabilities?: CaptureResult['runtimeCapabilities'];
  environment?: EnvContext;
  /** Isolates drafts and history. Default: origin and path of the page or image. */
  scopeKey?: string;
  outputs?: OutputRoles;
  /**
   * Asks before closing with annotations that were neither sent nor exported. For hosts that never
   * load a draft again, where a stored draft is as good as lost.
   */
  confirmClose?: boolean;
  /**
   * `false` for a layer that does not own the stored draft of its picture: it saves and clears
   * nothing and adds nothing to the history. Default: true, so the host has to make sure that no
   * other layer or tab uses the same `scopeKey`, see `StoragePlugin.storeName`.
   */
  persist?: boolean;
  /** One line for the user, shown when the layer opens. */
  notice?: string;
  onSessionChange?(session: AnnotationSession): void;
  onActiveChange?(active: boolean): void;
  onClose?(reason: 'sent' | 'dismissed'): void;
};

export type AnnotatorHandle = {
  getSession(): AnnotationSession;
  /**
   * Takes the layer away at once. Resolves when writes that were running are through, or after 30 s
   * with a store that hangs. Every call returns the same promise.
   */
  destroy(): Promise<void>;
  /** Resolves when no write of this layer runs or waits any more, however long that takes. */
  written(): Promise<void>;
};

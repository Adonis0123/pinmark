import type { AnnotatorPlugin } from '@ua/core';
import type { MediaTarget, PluginSetting } from '@ua/plugins-builtin';
import { createBrowserSetup, PLUGIN_CATALOG } from '@ua/plugins-builtin';
import type { Annotator as CustomAnnotator, CustomAnnotatorOptions } from './create-annotator.js';
import { createAnnotatorWith } from './create-annotator.js';

/**
 * An `<img>`, `<canvas>` or `<video>` (its current frame), or an image as a `File` or `Blob`. Give
 * `{ element, blob }` when the page shows an image and also has its original file.
 */
export type AnnotatorTarget = MediaTarget | Blob;

export type Annotator = CustomAnnotator<AnnotatorTarget>;

/** The README lists what each one does and its `config`. */
export type BuiltinPluginId =
  | 'media-element'
  | 'dom-hybrid-enricher'
  | 'env-context'
  | 'indexeddb-history'
  | 'image-edit-prompt'
  | 'ai-clipboard-som'
  | 'screenshot-export'
  | 'webhook-multipart';

export type BuiltinSettings = { readonly [Id in BuiltinPluginId]?: PluginSetting };

export type CreateAnnotatorOptions = Omit<CustomAnnotatorOptions, 'plugins'> & {
  /**
   * Switches single built-in plugins on or off, or configures them, e.g.
   * `{ 'env-context': { enabled: false } }`. The others keep their defaults. Unknown ids and invalid
   * settings throw. Not used together with `plugins`.
   */
  builtins?: BuiltinSettings;
  /**
   * Stores annotations and their image in IndexedDB for up to 24 hours, so that unsent ones come
   * back after a reload. Off by default: they stay in memory until `destroy()`. Short for the
   * `indexeddb-history` entry of `builtins`, which wins when both are given.
   */
  history?: boolean;
  /** Replaces all built-in plugins. See the `custom` entry to leave them out of the bundle too. */
  plugins?: readonly AnnotatorPlugin[];
};

/** Whether annotations go to the built-in store that outlives the annotator. */
export function keepsHistory({ builtins, history, plugins }: CreateAnnotatorOptions): boolean {
  return !plugins && (builtins?.['indexeddb-history']?.enabled ?? history ?? false);
}

/** A mistyped id would leave a plugin running that the host meant to stop. */
function assertKnown(builtins: BuiltinSettings): void {
  const known = PLUGIN_CATALOG.filter(
    ({ supports, status, required }) => supports.includes('sdk') && status === 'ready' && !required,
  ).map(({ id }) => id);
  const wrong = Object.keys(builtins).find((id) => !known.includes(id));
  if (wrong === undefined) return;
  throw new TypeError(`No built-in plugin "${wrong}" can be set. Known: ${known.join(', ')}`);
}

/** Reusable annotator that works without any options. */
export function createAnnotator(options: CreateAnnotatorOptions = {}): Annotator {
  const { builtins = {}, plugins } = options;
  assertKnown(builtins);
  const setup = createBrowserSetup({
    settings: {
      ...builtins,
      'indexeddb-history': { ...builtins['indexeddb-history'], enabled: keepsHistory(options) },
    },
  });
  const [refused] = setup.skipped;
  if (refused) {
    throw new TypeError(`Built-in plugin "${refused.id}" cannot run: ${refused.reason}`);
  }
  const environment = options.environment ?? (plugins ? undefined : setup.environment);
  const elements = plugins ? undefined : builtins['dom-hybrid-enricher'];
  return createAnnotatorWith<AnnotatorTarget>(
    {
      ...options,
      plugins: plugins ?? setup.plugins,
      compositor: options.compositor ?? setup.compositor,
      ...(environment && { environment }),
    },
    { sourceLocation: elements?.config?.sourceLocation === true },
  );
}

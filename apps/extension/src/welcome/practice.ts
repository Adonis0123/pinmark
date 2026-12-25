import type { AnnotationSession, ImageCompositor } from '@ua/core';
import { createPluginHost, ENV_CONTEXT_PLUGIN_ID } from '@ua/core';
import { collectEnvContext, createPlugins } from '@ua/plugins-builtin';
import type { MountAnnotator } from '../ports.js';
import type { SettingsStore } from '../settings.js';
import { outputRoles } from '../settings.js';
import type { Language } from '../strings.js';

export type StartPractice = (
  image: HTMLImageElement,
  on: {
    change(session: AnnotationSession): void;
    close(reason: 'sent' | 'dismissed'): void;
  },
  /** What the layer speaks: the page around it names its buttons. */
  language: Language,
) => Promise<void>;

/**
 * Puts the real canvas over a picture of the extension's own page, where no script may be
 * injected. Of the saved settings only the one for browser details counts: trying things must not
 * reach a webhook, and must not copy what the user has switched off.
 */
export function createPractice(deps: {
  mountAnnotator: MountAnnotator;
  compositor: ImageCompositor;
  settings: Pick<SettingsStore, 'load'>;
}): StartPractice {
  return async (image, on, language) => {
    const saved = (await deps.settings.load()).plugins[ENV_CONTEXT_PLUGIN_ID] ?? {};
    const collectEnv = () => (saved.enabled === false ? undefined : collectEnvContext());
    const { plugins } = createPlugins(
      'extension',
      { collectEnv },
      { [ENV_CONTEXT_PLUGIN_ID]: saved },
    );
    const pluginHost = createPluginHost({ host: 'extension', plugins, compositor: deps.compositor });
    try {
      await pluginHost.setup();
      const { frame } = await pluginHost.capture(image);
      const environment = collectEnv();
      deps.mountAnnotator(document.body, {
        host: 'extension',
        frame,
        pluginHost,
        layout: 'inline',
        language,
        target: image,
        ...(environment && { environment }),
        outputs: outputRoles(pluginHost.list('output').map(({ id }) => id), undefined),
        onSessionChange: (session) => on.change(session),
        onClose: (reason) => {
          void pluginHost.dispose();
          on.close(reason);
        },
      });
    } catch (error) {
      void pluginHost.dispose();
      throw error;
    }
  };
}

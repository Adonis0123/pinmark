import { defineConfig } from 'wxt';

const ICON = { 16: 'icon/16.png', 32: 'icon/32.png', 48: 'icon/48.png', 128: 'icon/128.png' };

export default defineConfig({
  srcDir: 'src',
  // Visible, because people look for this folder in the "Load unpacked" dialog.
  outDir: 'build',
  outDirTemplate: 'pinmark-extension{{modeSuffix}}',
  imports: false,
  // The file that goes on the GitHub release, which looks for the version of package.json as it is
  // written. `{{version}}` is the one of the manifest, where `1.2.0-beta.1` is cut down to `1.2.0`.
  zip: { artifactTemplate: 'pinmark-extension-{{packageVersion}}.zip' },
  manifest: {
    name: 'pinmark',
    // Chrome fills `__MSG_*__` from `public/_locales`, in the language of its own interface.
    default_locale: 'en',
    description: '__MSG_description__',
    minimum_chrome_version: '120',
    permissions: ['activeTab', 'scripting', 'storage', 'alarms', 'contextMenus'],
    // WXT finds `icons` in `public/icon` by itself, but names the toolbar icon only for a popup.
    action: { default_title: '__MSG_actionTitle__', default_icon: ICON },
    commands: {
      'annotate-tab': {
        suggested_key: { default: 'Alt+Shift+P' },
        description: '__MSG_command__',
      },
    },
    web_accessible_resources: [
      // The page loads only this document; its scripts and styles are same-origin requests of the
      // extension frame itself and need no exposure.
      { resources: ['canvas.html'], matches: ['http://*/*', 'https://*/*'] },
    ],
  },
});

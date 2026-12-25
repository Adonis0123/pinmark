import { PLUGIN_CATALOG } from '@ua/plugins-builtin';
import { renderOptions } from '../../options/app.js';
import { createSettingsStore } from '../../settings.js';
import { manifestLanguage } from '../../strings.js';
import './style.css';

const root = document.querySelector('main');
if (root) {
  void renderOptions({
    root,
    catalog: PLUGIN_CATALOG,
    settings: createSettingsStore(chrome.storage.local),
    menuLanguage: manifestLanguage(chrome),
  });
}

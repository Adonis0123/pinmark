import { COMMAND } from '../../background/background.js';
import { createSettingsStore } from '../../settings.js';
import { manifestLanguage } from '../../strings.js';
import { renderWelcome } from '../../welcome/app.js';
import { createPractice } from '../../welcome/practice.js';
import sample from '../../welcome/practice.png';
import { compositor, mountAnnotator } from '../../wiring/canvas.js';
import './style.css';

const root = document.querySelector('main');
if (root) {
  renderWelcome({
    root,
    sample: { url: sample, w: 1600, h: 1000 },
    startPractice: createPractice({
      mountAnnotator,
      compositor,
      settings: createSettingsStore(chrome.storage.local),
    }),
    isPinned: async () => (await chrome.action.getUserSettings()).isOnToolbar,
    shortcut: async () =>
      (await chrome.commands.getAll()).find(({ name }) => name === COMMAND)?.shortcut,
    menuLanguage: manifestLanguage(chrome),
  });
}

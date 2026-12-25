import { startCanvas } from '../../canvas/app.js';
import { createPixelStore } from '../../pixel-store.js';
import { createSettingsStore } from '../../settings.js';
import { compositor, historyStore, mountAnnotator } from '../../wiring/canvas.js';
import './style.css';

void startCanvas({
  root: document.body,
  captureId: new URLSearchParams(location.search).get('c'),
  sendMessage: (message) => chrome.runtime.sendMessage(message),
  pixels: createPixelStore(),
  settings: createSettingsStore(chrome.storage.local),
  mountAnnotator,
  compositor,
  historyStore,
});

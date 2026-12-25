import { defineBackground } from 'wxt/utils/define-background';
import { createBackground } from '../background/background.js';
import { createPixelStore } from '../pixel-store.js';
import { historyStore } from '../wiring/history.js';

export default defineBackground(() => {
  createBackground({
    chrome,
    pixels: createPixelStore(),
    history: historyStore,
  }).register();
});

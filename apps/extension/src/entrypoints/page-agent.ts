import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { createPageAgent } from '../page/agent.js';
import { pageDom } from '../wiring/page.js';

declare global {
  var __pinmarkAgent: boolean | undefined;
}

export default defineUnlistedScript(() => {
  // Injected on every trigger; a second copy would answer each message twice.
  if (globalThis.__pinmarkAgent) return;
  globalThis.__pinmarkAgent = true;

  const agent = createPageAgent({
    window,
    dom: pageDom,
    canvasUrl: (captureId) => chrome.runtime.getURL(`/canvas.html?c=${captureId}`),
  });
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    // Only the service worker has no tab; the canvas frame and other pages must go through it.
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    void agent.handle(message).then(reply);
    return true;
  });
});

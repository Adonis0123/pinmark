import { createBackground } from '../src/background/background.js';
import type { PixelStore } from '../src/pixel-store.js';
import type { FakeChrome } from './fake-chrome.js';

/** The menu of the page, as the service worker of this browser names it on install. */
export function registeredMenu(fake: FakeChrome): string {
  createBackground({ chrome: fake.chrome, pixels: {} as PixelStore }).register();
  fake.listeners.installed.emit({ reason: 'update' });
  return fake.api.contextMenus.create.mock.calls[0]![0].title;
}

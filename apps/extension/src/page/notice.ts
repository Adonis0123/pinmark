import type { NoticeCode } from '../messaging/messages.js';
import type { Strings } from '../strings.js';
import { showOnTop } from './overlay.js';

const VISIBLE_MS = 6000;
const CSS = `
p{position:fixed;left:50%;top:16px;transform:translateX(-50%);max-width:min(420px,calc(100vw - 32px));
box-sizing:border-box;margin:0;padding:10px 16px;border-radius:12px;background:#fff;color:#0f172a;
font:14px/1.5 system-ui,sans-serif;box-shadow:0 2px 16px rgb(0 0 0/.25);border-left:4px solid #2563eb}`;

export function createNotice(document: Document, { locale, notices }: Strings) {
  let close = () => {};
  return {
    show(code: NoticeCode): void {
      close();
      const { host, root } = showOnTop(document, { fullScreen: false });
      const style = document.createElement('style');
      style.textContent = CSS;
      const message = document.createElement('p');
      message.setAttribute('role', 'status');
      // The page around it may speak another language.
      message.lang = locale;
      message.textContent = notices[code];
      root.append(style, message);
      const timer = setTimeout(() => host.remove(), VISIBLE_MS);
      close = () => {
        clearTimeout(timer);
        host.remove();
      };
    },
    hide: () => close(),
  };
}

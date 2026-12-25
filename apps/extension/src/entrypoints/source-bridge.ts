import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { readMarkedSources } from '../page/source-bridge.js';

/**
 * Injected into the page's own world. The return value reaches the service worker. A file instead
 * of a function, because Chrome copies a function without the modules it uses.
 */
export default defineUnlistedScript(() => readMarkedSources(document));

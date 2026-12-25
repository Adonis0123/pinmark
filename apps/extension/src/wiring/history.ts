import { createIndexedDbStore } from '@ua/browser';

/**
 * One database for the canvas, which writes, and the service worker, which purges. Nothing is
 * opened before the first call.
 */
export const historyStore = createIndexedDbStore({ dbName: 'pinmark-history' });

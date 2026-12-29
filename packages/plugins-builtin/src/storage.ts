import type { AnnotationSession, StoragePlugin } from '@ua/core';
import { EMPTY_SCHEMA } from './config-schema.js';
import { definePluginMeta, pluginBase } from './meta.js';
import type { SessionStorePort } from './ports.js';

export const memoryOnlyMeta = definePluginMeta({
  id: 'memory-only',
  kind: 'storage',
  label: '只存在内存里',
  description: '标注只保留在当前页面，关闭即释放，不写入磁盘。',
  supports: ['sdk', 'extension'],
  capabilities: [],
  defaultEnabled: true,
  status: 'ready',
  required: true,
  configSchema: EMPTY_SCHEMA,
});

export const indexedDbHistoryMeta = definePluginMeta({
  id: 'indexeddb-history',
  kind: 'storage',
  label: '本机历史记录',
  description: '把标注和截图存在本机浏览器里，最多 20 条，24 小时后自动删除。',
  supports: ['sdk', 'extension'],
  capabilities: [],
  defaultEnabled: false,
  status: 'ready',
  configSchema: EMPTY_SCHEMA,
});

/** Sessions hold full screenshots, so memory needs a limit too. */
export const MEMORY_HISTORY_LIMIT = 20;

/**
 * Belongs to one plugin host: disposing that host empties it. Give every host a store of its own.
 */
export function createMemoryStorage(
  options: { now?: () => number } = {},
): StoragePlugin & { readonly id: 'memory-only' } {
  const now = options.now ?? Date.now;
  const drafts = new Map<string, AnnotationSession>();
  /** Newest first. */
  let history: AnnotationSession[] = [];
  const isLive = (session: AnnotationSession, at: number) =>
    session.expiresAt === undefined || session.expiresAt > at;

  return {
    ...pluginBase(memoryOnlyMeta),
    kind: 'storage',
    storeName: null,
    async saveDraft(session, signal) {
      signal.throwIfAborted();
      drafts.set(session.scopeKey, session);
    },
    async loadDraft(scopeKey) {
      const draft = drafts.get(scopeKey);
      return draft && isLive(draft, now()) ? draft : null;
    },
    async clearDraft(scopeKey) {
      drafts.delete(scopeKey);
    },
    async pushHistory(session, signal) {
      signal.throwIfAborted();
      const others = history.filter((entry) => entry.id !== session.id);
      history = [session, ...others].slice(0, MEMORY_HISTORY_LIMIT);
    },
    async listHistory(scopeKey, limit = MEMORY_HISTORY_LIMIT) {
      const at = now();
      const count = limit > 0 ? Math.floor(limit) : 0;
      return history
        .filter((entry) => entry.scopeKey === scopeKey && isLive(entry, at))
        .slice(0, count);
    },
    async purgeExpired(at = now()) {
      const before = drafts.size + history.length;
      for (const [key, draft] of drafts) if (!isLive(draft, at)) drafts.delete(key);
      history = history.filter((entry) => isLive(entry, at));
      return before - drafts.size - history.length;
    },
    dispose() {
      drafts.clear();
      history = [];
    },
  };
}

/** Limits and expiry are the store's job; it receives every call as is. */
export function createIndexedDbHistory(
  store: SessionStorePort,
): StoragePlugin & { readonly id: 'indexeddb-history' } {
  return {
    ...pluginBase(indexedDbHistoryMeta),
    kind: 'storage',
    ...(store.storeName !== undefined && { storeName: store.storeName }),
    saveDraft: (session, signal) => store.saveDraft(session, signal),
    loadDraft: (scopeKey, signal) => store.loadDraft(scopeKey, signal),
    clearDraft: (scopeKey) => store.clearDraft(scopeKey),
    pushHistory: (session, signal) => store.pushHistory(session, signal),
    listHistory: (scopeKey, limit) => store.listHistory(scopeKey, limit),
    purgeExpired: (now) => store.purgeExpired(now),
  };
}

import type { AnnotationSession } from '@ua/core';
import { describe, expect, it, vi } from 'vitest';
import { hostWith, mediaSession, never } from '../test/helpers.js';
import type { SessionStorePort } from './index.js';
import { createIndexedDbHistory, createMemoryStorage } from './index.js';

const entry = (id: string, scopeKey = 'demo', expiresAt?: number): AnnotationSession => ({
  ...mediaSession(),
  id,
  scopeKey,
  ...(expiresAt !== undefined && { expiresAt }),
});
const ids = (sessions: AnnotationSession[]) => sessions.map((s) => s.id);

describe('memory-only', () => {
  it('starts empty, isolates drafts per scope, and forgets everything on dispose', async () => {
    const storage = createMemoryStorage();
    expect(await storage.loadDraft('demo', never)).toBeNull();
    expect(await storage.listHistory('demo')).toEqual([]);
    expect(await storage.purgeExpired()).toBe(0);
    await expect(storage.clearDraft('demo')).resolves.toBeUndefined();

    await storage.saveDraft(entry('a', 'one'), never);
    await storage.saveDraft(entry('b', 'two'), never);
    await storage.clearDraft('one');
    expect(await storage.loadDraft('one', never)).toBeNull();
    expect((await storage.loadDraft('two', never))?.id).toBe('b');

    await storage.pushHistory(entry('a', 'two'), never);
    await storage.dispose?.();
    expect(await storage.loadDraft('two', never)).toBeNull();
    expect(await storage.listHistory('two')).toEqual([]);
  });

  it('lists the newest first, once per session, at most 20', async () => {
    const storage = createMemoryStorage();
    for (let i = 1; i <= 21; i++) await storage.pushHistory(entry(`s${i}`), never);
    await storage.pushHistory(entry('s5'), never);
    const all = ids(await storage.listHistory('demo', 100));
    expect(all).toHaveLength(20);
    expect(all.slice(0, 2)).toEqual(['s5', 's21']);
    expect(all).not.toContain('s1');
    expect(ids(await storage.listHistory('other'))).toEqual([]);
  });

  it('enforces listHistory limit edge cases', async () => {
    const storage = createMemoryStorage();
    for (const id of ['a', 'b', 'c']) await storage.pushHistory(entry(id), never);
    for (const [limit, count] of [
      [0, 0],
      [-1, 0],
      [NaN, 0],
      [1.5, 1],
      [2, 2],
    ] as const) {
      expect(await storage.listHistory('demo', limit), `limit=${String(limit)}`).toHaveLength(count);
    }
  });

  it('hides and purges expired sessions, the exact time included', async () => {
    const storage = createMemoryStorage({ now: () => 100 });
    await storage.saveDraft(entry('d', 'demo', 100), never);
    await storage.pushHistory(entry('old', 'demo', 99), never);
    await storage.pushHistory(entry('new', 'demo', 101), never);
    expect(await storage.loadDraft('demo', never)).toBeNull();
    expect(ids(await storage.listHistory('demo'))).toEqual(['new']);
    expect(await storage.purgeExpired(100)).toBe(2);
    expect(await storage.purgeExpired(100)).toBe(0);
  });
});

describe('indexeddb-history', () => {
  it('forwards calls and storeName to the backing store, and surfaces quota errors as STORAGE', async () => {
    const saved = entry('a');
    const store = {
      storeName: 'indexeddb:x',
      saveDraft: vi.fn(async () => undefined),
      loadDraft: vi.fn(async () => saved),
      clearDraft: vi.fn(async () => undefined),
      pushHistory: vi.fn(async () => undefined),
      listHistory: vi.fn(async () => [saved]),
      purgeExpired: vi.fn(async () => 2),
    } satisfies SessionStorePort;
    const plugin = createIndexedDbHistory(store);
    expect(plugin.storeName).toBe('indexeddb:x');
    expect(createIndexedDbHistory({} as SessionStorePort)).not.toHaveProperty('storeName');
    expect(createMemoryStorage().storeName).toBeNull();

    const host = await hostWith([plugin]);
    await host.saveDraft(saved);
    await host.pushHistory(saved);
    await host.clearDraft('demo');
    expect((await host.loadDraft('demo'))?.id).toBe('a');
    expect(ids(await host.listHistory('demo', { limit: 4 }))).toEqual(['a']);
    expect(await host.purgeExpired()).toBe(2);
    expect(store.saveDraft).toHaveBeenCalledWith(saved, expect.any(AbortSignal));
    expect(store.pushHistory).toHaveBeenCalledWith(saved, expect.any(AbortSignal));
    expect(store.clearDraft).toHaveBeenCalledWith('demo');
    expect(store.listHistory).toHaveBeenCalledWith('demo', 4);

    const full = async () => {
      throw new Error('QuotaExceededError');
    };
    const fullHost = await hostWith([
      createIndexedDbHistory({ saveDraft: full } as unknown as SessionStorePort),
    ]);
    await expect(fullHost.saveDraft(entry('a'))).rejects.toMatchObject({ code: 'STORAGE' });
  });
});

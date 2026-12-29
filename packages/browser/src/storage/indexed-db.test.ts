import 'fake-indexeddb/auto';
import { addItem, createAttachment, createSession, isPinmarkError, StorageError, validateSession } from '@ua/core';
import type { AnnotationSession } from '@ua/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIndexedDbStore } from './indexed-db.js';
import type { IndexedDbStoreOptions } from './indexed-db.js';

const HOUR = 60 * 60 * 1000;
const signal = new AbortController().signal;
let clock = 1_000_000;
let databases = 0;

function open(options: Partial<IndexedDbStoreOptions> = {}) {
  return createIndexedDbStore({ dbName: `test-${databases++}`, now: () => clock, ...options });
}

function session(id: string, scopeKey = 'a', bytes = 10): AnnotationSession {
  const base = createSession({
    scopeKey,
    frame: {
      id: 'f',
      surface: { kind: 'media', mediaType: 'image', naturalW: 10, naturalH: 10 },
      asset: {
        kind: 'blob',
        blob: new Blob([new Uint8Array(bytes).fill(7)], { type: 'image/png' }),
        mime: 'image/png',
        source: 'original-media',
      },
      redactionMasks: [],
    },
  });
  return { ...base, id };
}
const ids = (sessions: AnnotationSession[]) => sessions.map((s) => s.id);

afterEach(() => {
  clock = 1_000_000;
  vi.restoreAllMocks();
});

describe('empty store and storeName', () => {
  it('reads/purges nothing when empty and derives storeName from dbName', async () => {
    const store = open();
    expect(await store.loadDraft('a', signal)).toBeNull();
    expect(await store.listHistory('a')).toEqual([]);
    expect(await store.purgeExpired()).toBe(0);
    await expect(store.clearDraft('a')).resolves.toBeUndefined();

    const [one, again, other] = ['x', 'x', 'y'].map((dbName) => open({ dbName }).storeName);
    expect(one).toBe(again);
    expect(one).not.toBe(other);
  });
});

describe('drafts', () => {
  it('round-trips a session with its image bytes and reference image attachments', async () => {
    const store = open();
    const draft = addItem(session('s'), {
      shape: { kind: 'pin', pointPct: { x: 83, y: 84.9 } },
      comment: '换个被子',
    });
    await store.saveDraft(draft, signal);
    const loaded = validateSession(await store.loadDraft('a', signal));
    expect(loaded.items).toEqual(draft.items);
    const { asset } = loaded.frames[0]!;
    if (asset.kind !== 'blob') throw new Error('expected a blob');
    expect(asset.blob.type).toBe('image/png');
    expect(new Uint8Array(await asset.blob.arrayBuffer())).toEqual(new Uint8Array(10).fill(7));

    const refStore = open();
    const bytes = [...'RIFF\0\0\0\0WEBP'].map((ch) => ch.charCodeAt(0)).concat(0, 255, 7);
    const file = new File([new Uint8Array(bytes)], 'bob@corp.com.webp', { type: 'image/webp' });
    const withRef = addItem(session('s-ref'), {
      shape: { kind: 'pin', pointPct: { x: 1, y: 2 } },
      comment: 'like this',
      attachments: [await createAttachment({ blob: file })],
    });
    await refStore.saveDraft(withRef, signal);
    const loadedRef = validateSession(await refStore.loadDraft('a', signal));
    const [id = ''] = loadedRef.items[0]!.attachmentIds!;
    expect(id).toBe(withRef.items[0]!.attachmentIds![0]);
    expect(loadedRef.assets[id]).toMatchObject({ mime: 'image/webp', byteLength: bytes.length });
    expect([...new Uint8Array(await loadedRef.assets[id]!.blob.arrayBuffer())]).toEqual(bytes);
  });

  it('keeps one draft per scope, isolates scopes, and survives closing the connection', async () => {
    const store = open();
    await store.saveDraft(session('old'), signal);
    await store.saveDraft(session('new'), signal);
    await store.saveDraft(session('other', 'b'), signal);
    await store.clearDraft('b');
    expect((await store.loadDraft('a', signal))?.id).toBe('new');
    expect(await store.loadDraft('b', signal)).toBeNull();

    store.close();
    expect((await store.loadDraft('a', signal))?.id).toBe('new');
  });
});

describe('expiry', () => {
  it('hides expired entries before purge and honours an earlier session expiresAt', async () => {
    const store = open();
    await store.saveDraft(session('d'), signal);
    await store.pushHistory(session('h'), signal);
    clock += 24 * HOUR - 1;
    expect((await store.loadDraft('a', signal))?.id).toBe('d');
    expect(ids(await store.listHistory('a'))).toEqual(['h']);
    clock += 1;
    expect(await store.loadDraft('a', signal)).toBeNull();
    expect(await store.listHistory('a')).toEqual([]);

    const shortStore = open();
    await shortStore.pushHistory({ ...session('h-short'), expiresAt: clock + 5 }, signal);
    clock += 5;
    expect(await shortStore.listHistory('a')).toEqual([]);
  });

  it('purges expired entries only and returns their number', async () => {
    const store = open();
    await store.saveDraft(session('d'), signal);
    await store.pushHistory(session('h1'), signal);
    await store.pushHistory(session('h2', 'b'), signal);
    clock += 23 * HOUR;
    await store.pushHistory(session('h3'), signal);
    expect(await store.purgeExpired(clock)).toBe(0);
    expect(await store.purgeExpired(clock + HOUR)).toBe(3);
    expect(await store.purgeExpired(clock + HOUR)).toBe(0);
    expect(ids(await store.listHistory('a'))).toEqual(['h3']);
  });
});

describe('history limits', () => {
  it('evicts the oldest on the 21st write, counts per scope, and promotes re-pushed sessions', async () => {
    const store = open();
    for (let i = 1; i <= 20; i++) await store.pushHistory(session(`s${i}`), signal);
    expect(ids(await store.listHistory('a')).at(-1)).toBe('s1');
    await store.pushHistory(session('s21'), signal);
    const list = ids(await store.listHistory('a', 100));
    expect(list).toHaveLength(20);
    expect([list[0], list.at(-1)]).toEqual(['s21', 's2']);

    const perScope = open({ maxEntries: 1 });
    await perScope.pushHistory(session('a1'), signal);
    await perScope.pushHistory(session('b1', 'b'), signal);
    await perScope.pushHistory(session('b2', 'b'), signal);
    expect(ids(await perScope.listHistory('a'))).toEqual(['a1']);
    expect(ids(await perScope.listHistory('b'))).toEqual(['b2']);

    const dedup = open();
    for (const id of ['x', 'y', 'x']) await dedup.pushHistory(session(id), signal);
    expect(ids(await dedup.listHistory('a'))).toEqual(['x', 'y']);
  });

  it('evicts oldest entries across scopes by maxBytes, keeps drafts over history, and refuses oversized sessions', async () => {
    const store = open({ maxBytes: 25_000 });
    await store.pushHistory(session('b1', 'b', 10_000), signal);
    await store.pushHistory(session('a1', 'a', 10_000), signal);
    await store.pushHistory(session('a2', 'a', 10_000), signal);
    expect(await store.listHistory('b')).toEqual([]);
    expect(ids(await store.listHistory('a'))).toEqual(['a2', 'a1']);

    const draftPriority = open({ maxBytes: 25_000 });
    await draftPriority.saveDraft(session('draft', 'b', 10_000), signal);
    await draftPriority.pushHistory(session('h1', 'a', 10_000), signal);
    await draftPriority.pushHistory(session('h2', 'a', 10_000), signal);
    expect(ids(await draftPriority.listHistory('a'))).toEqual(['h2']);
    expect((await draftPriority.loadDraft('b', signal))?.id).toBe('draft');

    const capped = open({ maxBytes: 5_000 });
    await capped.pushHistory(session('small'), signal);
    const pending = capped.pushHistory(session('huge', 'a', 10_000), signal);
    await expect(pending).rejects.toBeInstanceOf(StorageError);
    expect(ids(await capped.listHistory('a'))).toEqual(['small']);
  });

  it('counts the bytes of reference images', async () => {
    const store = open({ maxBytes: 15_000 });
    const bytes = new Uint8Array(10_000);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const asset = await createAttachment({ blob: new Blob([bytes], { type: 'image/png' }) });
    const withImage = (id: string) =>
      addItem(session(id), {
        shape: { kind: 'pin', pointPct: { x: 1, y: 2 } },
        comment: 'like this',
        attachments: [asset],
      });
    await store.pushHistory(withImage('h1'), signal);
    await store.pushHistory(withImage('h2'), signal);
    expect(ids(await store.listHistory('a'))).toEqual(['h2']);
    const tooBig = open({ maxBytes: 9_000 }).saveDraft(withImage('d'), signal);
    await expect(tooBig).rejects.toBeInstanceOf(StorageError);
  });

  it('enforces listHistory limit across valid, fractional, zero, negative, and NaN values', async () => {
    const store = open();
    for (const id of ['s1', 's2', 's3']) await store.pushHistory(session(id), signal);
    const limits: Array<[number, string[]]> = [
      [2, ['s3', 's2']],
      [1.9, ['s3']],
      [0, []],
      [-1, []],
      [Number.NaN, []],
    ];
    for (const [limit, expected] of limits) {
      expect(ids(await store.listHistory('a', limit)), String(limit)).toEqual(expected);
    }
  });

  it('rejects non-positive, NaN, and infinite limit options', () => {
    for (const value of [0, -1, Number.NaN, Infinity]) {
      expect(() => open({ maxEntries: value }), `maxEntries=${value}`).toThrow(RangeError);
      expect(() => open({ maxBytes: value }), `maxBytes=${value}`).toThrow(RangeError);
      expect(() => open({ ttlMs: value }), `ttlMs=${value}`).toThrow(RangeError);
    }
  });
});

describe('failures', () => {
  const quota = () => new DOMException('disk full', 'QuotaExceededError');

  it('maps rejected writes and commit-time transaction failures to StorageError', async () => {
    const store = open({ pluginId: 'my-store' });
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw quota();
    });
    const error = await store.saveDraft(session('s'), signal).catch((e: unknown) => e);
    expect(isPinmarkError(error, 'STORAGE')).toBe(true);
    expect(error).toMatchObject({
      pluginId: 'my-store',
      operation: 'saveDraft',
      cause: { name: 'QuotaExceededError' },
    });
    vi.restoreAllMocks();

    const txStore = open();
    await txStore.pushHistory(session('kept'), signal);
    const add = IDBObjectStore.prototype.add;
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value) {
      const tx = this.transaction;
      Object.defineProperty(tx, 'error', { get: quota });
      const request = add.call(this, value);
      request.addEventListener('success', () => tx.abort());
      return request;
    });
    await expect(txStore.pushHistory(session('lost'), signal)).rejects.toMatchObject({
      code: 'STORAGE',
      operation: 'pushHistory',
      cause: { name: 'QuotaExceededError' },
    });
    vi.restoreAllMocks();
    expect(ids(await txStore.listHistory('a'))).toEqual(['kept']);
  });

  it('maps unavailable database with recovery on next call and respects AbortSignal', async () => {
    const store = open();
    vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    await expect(store.listHistory('a')).rejects.toBeInstanceOf(StorageError);
    expect(await store.listHistory('a')).toEqual([]);

    const abortStore = open();
    const controller = new AbortController();
    const pending = abortStore.saveDraft(session('s'), controller.signal);
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
    expect(await abortStore.loadDraft('a', signal)).toBeNull();
  });
});

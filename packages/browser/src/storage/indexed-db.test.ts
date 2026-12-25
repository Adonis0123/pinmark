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

describe('empty store', () => {
  it('reads nothing and purges nothing', async () => {
    const store = open();
    expect(await store.loadDraft('a', signal)).toBeNull();
    expect(await store.listHistory('a')).toEqual([]);
    expect(await store.purgeExpired()).toBe(0);
    await expect(store.clearDraft('a')).resolves.toBeUndefined();
  });
});

describe('storeName', () => {
  it('is the same for everyone who opens the same database, and only then', () => {
    const [one, again, other] = ['x', 'x', 'y'].map((dbName) => open({ dbName }).storeName);
    expect(one).toBe(again);
    expect(one).not.toBe(other);
  });
});

describe('drafts', () => {
  it('round-trips a session with its image bytes', async () => {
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
  });

  it('round-trips reference images with their ids and bytes', async () => {
    const store = open();
    const bytes = [...'RIFF\0\0\0\0WEBP'].map((ch) => ch.charCodeAt(0)).concat(0, 255, 7);
    const file = new File([new Uint8Array(bytes)], 'bob@corp.com.webp', { type: 'image/webp' });
    const draft = addItem(session('s'), {
      shape: { kind: 'pin', pointPct: { x: 1, y: 2 } },
      comment: 'like this',
      attachments: [await createAttachment({ blob: file })],
    });
    await store.saveDraft(draft, signal);
    const loaded = validateSession(await store.loadDraft('a', signal));
    const [id = ''] = loaded.items[0]!.attachmentIds!;
    expect(id).toBe(draft.items[0]!.attachmentIds![0]);
    expect(loaded.assets[id]).toMatchObject({ mime: 'image/webp', byteLength: bytes.length });
    expect([...new Uint8Array(await loaded.assets[id]!.blob.arrayBuffer())]).toEqual(bytes);
  });

  it('keeps one draft per scope and isolates scopes', async () => {
    const store = open();
    await store.saveDraft(session('old'), signal);
    await store.saveDraft(session('new'), signal);
    await store.saveDraft(session('other', 'b'), signal);
    await store.clearDraft('b');
    expect((await store.loadDraft('a', signal))?.id).toBe('new');
    expect(await store.loadDraft('b', signal)).toBeNull();
  });

  it('survives closing the connection', async () => {
    const store = open();
    await store.saveDraft(session('s'), signal);
    store.close();
    expect((await store.loadDraft('a', signal))?.id).toBe('s');
  });
});

describe('expiry', () => {
  it('hides entries from the moment they expire, before any purge', async () => {
    const store = open();
    await store.saveDraft(session('d'), signal);
    await store.pushHistory(session('h'), signal);
    clock += 24 * HOUR - 1;
    expect((await store.loadDraft('a', signal))?.id).toBe('d');
    expect(ids(await store.listHistory('a'))).toEqual(['h']);
    clock += 1;
    expect(await store.loadDraft('a', signal)).toBeNull();
    expect(await store.listHistory('a')).toEqual([]);
  });

  it('honours an earlier expiresAt of the session', async () => {
    const store = open();
    await store.pushHistory({ ...session('h'), expiresAt: clock + 5 }, signal);
    clock += 5;
    expect(await store.listHistory('a')).toEqual([]);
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
  it('evicts the oldest entry on the 21st write', async () => {
    const store = open();
    for (let i = 1; i <= 20; i++) await store.pushHistory(session(`s${i}`), signal);
    expect(ids(await store.listHistory('a')).at(-1)).toBe('s1');
    await store.pushHistory(session('s21'), signal);
    const list = ids(await store.listHistory('a', 100));
    expect(list).toHaveLength(20);
    expect([list[0], list.at(-1)]).toEqual(['s21', 's2']);
  });

  it('counts entries per scope', async () => {
    const store = open({ maxEntries: 1 });
    await store.pushHistory(session('a1'), signal);
    await store.pushHistory(session('b1', 'b'), signal);
    await store.pushHistory(session('b2', 'b'), signal);
    expect(ids(await store.listHistory('a'))).toEqual(['a1']);
    expect(ids(await store.listHistory('b'))).toEqual(['b2']);
  });

  it('replaces a session that is pushed again and makes it the newest', async () => {
    const store = open();
    for (const id of ['x', 'y', 'x']) await store.pushHistory(session(id), signal);
    expect(ids(await store.listHistory('a'))).toEqual(['x', 'y']);
  });

  it('evicts the oldest entries of any scope when the bytes run out', async () => {
    const store = open({ maxBytes: 25_000 });
    await store.pushHistory(session('b1', 'b', 10_000), signal);
    await store.pushHistory(session('a1', 'a', 10_000), signal);
    await store.pushHistory(session('a2', 'a', 10_000), signal);
    expect(await store.listHistory('b')).toEqual([]);
    expect(ids(await store.listHistory('a'))).toEqual(['a2', 'a1']);
  });

  it('counts drafts, but gives up history before drafts', async () => {
    const store = open({ maxBytes: 25_000 });
    await store.saveDraft(session('draft', 'b', 10_000), signal);
    await store.pushHistory(session('h1', 'a', 10_000), signal);
    await store.pushHistory(session('h2', 'a', 10_000), signal);
    expect(ids(await store.listHistory('a'))).toEqual(['h2']);
    expect((await store.loadDraft('b', signal))?.id).toBe('draft');
  });

  it('refuses a session larger than the limit and keeps the rest', async () => {
    const store = open({ maxBytes: 5_000 });
    await store.pushHistory(session('small'), signal);
    const pending = store.pushHistory(session('huge', 'a', 10_000), signal);
    await expect(pending).rejects.toBeInstanceOf(StorageError);
    expect(ids(await store.listHistory('a'))).toEqual(['small']);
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

  it.each([
    [2, ['s3', 's2']],
    [1.9, ['s3']],
    [0, []],
    [-1, []],
    [Number.NaN, []],
  ])('lists at most %s entries', async (limit, expected) => {
    const store = open();
    for (const id of ['s1', 's2', 's3']) await store.pushHistory(session(id), signal);
    expect(ids(await store.listHistory('a', limit))).toEqual(expected);
  });

  it.each([0, -1, Number.NaN, Infinity])('rejects the limit %s', (value) => {
    expect(() => open({ maxEntries: value })).toThrow(RangeError);
    expect(() => open({ maxBytes: value })).toThrow(RangeError);
    expect(() => open({ ttlMs: value })).toThrow(RangeError);
  });
});

describe('failures', () => {
  const quota = () => new DOMException('disk full', 'QuotaExceededError');

  it('maps a rejected write to StorageError', async () => {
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
  });

  it('maps a transaction that fails only on commit', async () => {
    const store = open();
    await store.pushHistory(session('kept'), signal);
    const add = IDBObjectStore.prototype.add;
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value) {
      const tx = this.transaction;
      Object.defineProperty(tx, 'error', { get: quota });
      const request = add.call(this, value);
      request.addEventListener('success', () => tx.abort());
      return request;
    });
    await expect(store.pushHistory(session('lost'), signal)).rejects.toMatchObject({
      code: 'STORAGE',
      operation: 'pushHistory',
      cause: { name: 'QuotaExceededError' },
    });
    vi.restoreAllMocks();
    expect(ids(await store.listHistory('a'))).toEqual(['kept']);
  });

  it('maps an unavailable database and recovers on the next call', async () => {
    const store = open();
    vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    await expect(store.listHistory('a')).rejects.toBeInstanceOf(StorageError);
    expect(await store.listHistory('a')).toEqual([]);
  });

  it('does not write after an abort and passes the reason on', async () => {
    const store = open();
    const controller = new AbortController();
    const pending = store.saveDraft(session('s'), controller.signal);
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
    expect(await store.loadDraft('a', signal)).toBeNull();
  });
});

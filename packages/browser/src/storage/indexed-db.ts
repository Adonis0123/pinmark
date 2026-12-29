import { isBlob, StorageError } from '@ua/core';
import type { AnnotationSession, StorageOperation, StoragePlugin } from '@ua/core';

export type IndexedDbStoreOptions = {
  dbName: string;
  /** History entries kept per `scopeKey`. Default 20. */
  maxEntries?: number;
  /** Limit for everything in the database: drafts and reference images included. Default 50 MiB. */
  maxBytes?: number;
  /** Counted from the last write. A shorter `session.expiresAt` wins. Default 24 h. */
  ttlMs?: number;
  /** Reported in `StorageError.pluginId`. */
  pluginId?: string;
  now?: () => number;
  indexedDB?: IDBFactory;
};

/** Same methods as core's `StoragePlugin`, so a plugin can forward to it one to one. */
export type IndexedDbStore = Pick<
  StoragePlugin,
  'saveDraft' | 'loadDraft' | 'clearDraft' | 'pushHistory' | 'listHistory' | 'purgeExpired'
> & {
  /** Every tab of the origin that opens this database shares its drafts. */
  readonly storeName: string;
  /** Closes the connection. The next call opens it again. */
  close(): void;
};

type DraftRecord = {
  scopeKey: string;
  savedAt: number;
  expiresAt: number;
  bytes: number;
  session: AnnotationSession;
};
/** `seq` is assigned by the database and gives the write order even within one millisecond. */
type HistoryRecord = DraftRecord & { sessionId: string; seq?: number };

const DRAFTS = 'drafts';
const HISTORY = 'history';
const STORES = [DRAFTS, HISTORY] as const;
/** Index keys hold all that eviction needs, so blobs are never loaded just to count them. */
const BY_USAGE = 'usage';
const BY_EXPIRY = 'expiresAt';
const BY_SESSION = 'session';

const DAY_MS = 24 * 60 * 60 * 1000;

function requireLimit(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number greater than 0, got ${value}`);
  }
  return value;
}

/** Counts every blob: the picture, crops and the reference images in `session.assets`. */
function sessionBytes(session: AnnotationSession): number {
  let blobs = 0;
  const json = JSON.stringify(session, (_key, value: unknown) => {
    if (!isBlob(value)) return value;
    blobs += value.size;
    return undefined;
  });
  return blobs + new TextEncoder().encode(json).length;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function eachKey(
  source: IDBIndex,
  range: IDBKeyRange | null,
  visit: (cursor: IDBCursor) => void,
): Promise<void> {
  const request = source.openKeyCursor(range);
  await new Promise<void>((resolve, reject) => {
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve();
        return;
      }
      visit(cursor);
      cursor.continue();
    };
  });
}

export function createIndexedDbStore(options: IndexedDbStoreOptions): IndexedDbStore {
  const { dbName, pluginId = 'indexeddb-history', now = Date.now } = options;
  const maxEntries = requireLimit(options.maxEntries ?? 20, 'maxEntries');
  const maxBytes = requireLimit(options.maxBytes ?? 50 * 1024 * 1024, 'maxBytes');
  const ttlMs = requireLimit(options.ttlMs ?? DAY_MS, 'ttlMs');
  let connection: Promise<IDBDatabase> | undefined;

  function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const factory = options.indexedDB ?? globalThis.indexedDB;
      const request = factory.open(dbName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        const drafts = db.createObjectStore(DRAFTS, { keyPath: 'scopeKey' });
        drafts.createIndex(BY_USAGE, ['savedAt', 'bytes']);
        drafts.createIndex(BY_EXPIRY, 'expiresAt');
        const history = db.createObjectStore(HISTORY, { keyPath: 'seq', autoIncrement: true });
        history.createIndex(BY_USAGE, ['scopeKey', 'bytes']);
        history.createIndex(BY_EXPIRY, 'expiresAt');
        history.createIndex(BY_SESSION, ['scopeKey', 'sessionId'], { unique: true });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const forget = () => {
          connection = undefined;
        };
        db.onclose = forget;
        // Another tab wants to delete or upgrade the database; holding on would block it.
        db.onversionchange = () => {
          db.close();
          forget();
        };
        resolve(db);
      };
    });
  }

  function connect(): Promise<IDBDatabase> {
    connection ??= open().catch((error: unknown) => {
      connection = undefined;
      throw error;
    });
    return connection;
  }

  /** Resolves only after the transaction committed; a full disk is often reported just there. */
  async function run<T>(
    operation: StorageOperation,
    mode: IDBTransactionMode,
    work: (tx: IDBTransaction) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    try {
      const db = await connect();
      signal?.throwIfAborted();
      const tx = db.transaction(STORES, mode);
      const abort = () => {
        try {
          tx.abort();
        } catch {
          // Already committed or aborted.
        }
      };
      const committed = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new DOMException('Transaction aborted', 'AbortError'));
      });
      committed.catch(() => {});
      signal?.addEventListener('abort', abort, { once: true });
      try {
        const result = await work(tx).catch((error: unknown) => {
          // When the browser aborts, pending requests only say AbortError; the reason is on `tx`.
          const reason = tx.error ?? error;
          abort();
          throw reason;
        });
        await committed;
        return result;
      } finally {
        signal?.removeEventListener('abort', abort);
      }
    } catch (cause) {
      signal?.throwIfAborted();
      if (cause instanceof StorageError) throw cause;
      const reason = cause instanceof Error ? cause.name : 'unknown error';
      throw new StorageError(`IndexedDB ${operation} failed: ${reason}`, pluginId, operation, {
        cause,
      });
    }
  }

  async function deleteExpired(tx: IDBTransaction, at: number): Promise<number> {
    let count = 0;
    for (const name of STORES) {
      const store = tx.objectStore(name);
      await eachKey(store.index(BY_EXPIRY), IDBKeyRange.upperBound(at), (cursor) => {
        store.delete(cursor.primaryKey);
        count++;
      });
    }
    return count;
  }

  /** Oldest history goes first, then drafts of other scopes. The entry just written stays. */
  async function evict(tx: IDBTransaction, kept: { store: string; key: IDBValidKey }) {
    type Entry = { store: string; key: IDBValidKey; bytes: number; order: number; scopeKey?: string };
    const history: Entry[] = [];
    const drafts: Entry[] = [];
    await eachKey(tx.objectStore(HISTORY).index(BY_USAGE), null, ({ key, primaryKey }) => {
      const [scopeKey, bytes] = key as [string, number];
      const order = primaryKey as number;
      history.push({ store: HISTORY, key: primaryKey, bytes, order, scopeKey });
    });
    await eachKey(tx.objectStore(DRAFTS).index(BY_USAGE), null, ({ key, primaryKey }) => {
      const [order, bytes] = key as [number, number];
      drafts.push({ store: DRAFTS, key: primaryKey, bytes, order });
    });
    history.sort((a, b) => a.order - b.order);

    const perScope = new Map<string | undefined, number>();
    for (const { scopeKey } of history) perScope.set(scopeKey, (perScope.get(scopeKey) ?? 0) + 1);
    let total = [...history, ...drafts].reduce((sum, entry) => sum + entry.bytes, 0);
    for (const entry of [...history, ...drafts]) {
      if (entry.store === kept.store && entry.key === kept.key) continue;
      const inScope = perScope.get(entry.scopeKey) ?? 0;
      const tooMany = entry.store === HISTORY && inScope > maxEntries;
      if (!tooMany && total <= maxBytes) continue;
      tx.objectStore(entry.store).delete(entry.key);
      if (entry.store === HISTORY) perScope.set(entry.scopeKey, inScope - 1);
      total -= entry.bytes;
    }
  }

  function toRecord(session: AnnotationSession, operation: StorageOperation): DraftRecord {
    const bytes = sessionBytes(session);
    if (bytes > maxBytes) {
      throw new StorageError(
        `Session needs ${bytes} bytes, the limit is ${maxBytes}`,
        pluginId,
        operation,
      );
    }
    const savedAt = now();
    const expiresAt = Math.min(session.expiresAt ?? Infinity, savedAt + ttlMs);
    return { scopeKey: session.scopeKey, savedAt, expiresAt, bytes, session };
  }

  return {
    storeName: `indexeddb:${dbName}`,

    async saveDraft(session, signal) {
      const record = toRecord(session, 'saveDraft');
      await run(
        'saveDraft',
        'readwrite',
        async (tx) => {
          await deleteExpired(tx, record.savedAt);
          await requestResult(tx.objectStore(DRAFTS).put(record));
          await evict(tx, { store: DRAFTS, key: record.scopeKey });
        },
        signal,
      );
    },

    async loadDraft(scopeKey, signal) {
      return run(
        'loadDraft',
        'readonly',
        async (tx) => {
          const request = tx.objectStore(DRAFTS).get(scopeKey) as IDBRequest<DraftRecord | undefined>;
          const record = await requestResult(request);
          return record && record.expiresAt > now() ? record.session : null;
        },
        signal,
      );
    },

    async clearDraft(scopeKey) {
      await run('clearDraft', 'readwrite', async (tx) => {
        await requestResult(tx.objectStore(DRAFTS).delete(scopeKey));
      });
    },

    async pushHistory(session, signal) {
      const record: HistoryRecord = {
        ...toRecord(session, 'pushHistory'),
        sessionId: session.id,
      };
      await run(
        'pushHistory',
        'readwrite',
        async (tx) => {
          await deleteExpired(tx, record.savedAt);
          const store = tx.objectStore(HISTORY);
          // Pushing a session again replaces its entry and makes it the newest.
          const previous = await requestResult(
            store.index(BY_SESSION).getKey([record.scopeKey, record.sessionId]),
          );
          if (previous !== undefined) await requestResult(store.delete(previous));
          const key = await requestResult(store.add(record));
          await evict(tx, { store: HISTORY, key });
        },
        signal,
      );
    },

    async listHistory(scopeKey, limit = maxEntries) {
      const count = Math.floor(limit);
      if (!(count > 0)) return [];
      return run('listHistory', 'readonly', async (tx) => {
        const range = IDBKeyRange.bound([scopeKey], [scopeKey, []]);
        const request = tx.objectStore(HISTORY).index(BY_SESSION).getAll(range);
        const records = (await requestResult(request)) as Array<HistoryRecord & { seq: number }>;
        const at = now();
        return records
          .filter((record) => record.expiresAt > at)
          .sort((a, b) => b.seq - a.seq)
          .slice(0, count)
          .map((record) => record.session);
      });
    },

    async purgeExpired(at = now()) {
      return run('purgeExpired', 'readwrite', (tx) => deleteExpired(tx, at));
    },

    close() {
      void connection?.then((db) => db.close()).catch(() => {});
      connection = undefined;
    },
  };
}

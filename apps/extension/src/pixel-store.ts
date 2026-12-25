/** Screenshots inside the extension origin. The page can never open this database. */
export interface PixelStore {
  put(id: string, blob: Blob, createdAt: number): Promise<void>;
  /** Reads and deletes, so that a screenshot stays on disk only until the canvas has it. */
  take(id: string): Promise<Blob | undefined>;
  remove(ids: readonly string[]): Promise<void>;
  /** Removes everything created at or before `time` and returns the number removed. */
  purge(time: number): Promise<number>;
}

const STORE = 'pixels';
type Entry = { blob: Blob; createdAt: number };

function open(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE).createIndex('createdAt', 'createdAt');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function createPixelStore(name = 'pinmark-captures'): PixelStore {
  /** Settles with the transaction, not with the request: only then the change is on disk. */
  async function run<T>(work: (store: IDBObjectStore, done: (value: T) => void) => void) {
    const db = await open(name);
    try {
      return await new Promise<T | undefined>((resolve, reject) => {
        let result: T | undefined;
        const transaction = db.transaction(STORE, 'readwrite');
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () => reject(transaction.error ?? new Error('Storage aborted'));
        work(transaction.objectStore(STORE), (value) => (result = value));
      });
    } finally {
      db.close();
    }
  }

  return {
    async put(id, blob, createdAt) {
      await run<void>((store) => store.put({ blob, createdAt } satisfies Entry, id));
    },
    async take(id) {
      const blob = await run<Blob>((store, done) => {
        const request = store.get(id) as IDBRequest<Entry | undefined>;
        request.onsuccess = () => {
          if (request.result) done(request.result.blob);
          store.delete(id);
        };
      });
      // Detach from the database file, whose entry is gone now.
      return blob && new Blob([await blob.arrayBuffer()], { type: blob.type });
    },
    async remove(ids) {
      if (ids.length === 0) return;
      await run<void>((store) => ids.forEach((id) => store.delete(id)));
    },
    async purge(time) {
      const removed = await run<number>((store, done) => {
        let count = 0;
        const request = store.index('createdAt').openCursor(IDBKeyRange.upperBound(time));
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return done(count);
          count++;
          cursor.delete();
          cursor.continue();
        };
      });
      return removed ?? 0;
    },
  };
}

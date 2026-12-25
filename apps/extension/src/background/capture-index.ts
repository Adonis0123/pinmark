import type { BBoxPct, CaptureOwnership, EnvContext } from '@ua/core';
import type { ViewportSurface } from '../messaging/messages.js';

export type CaptureRecord = {
  ownership: CaptureOwnership;
  createdAt: number;
  surface: ViewportSurface;
  sensitiveRects: BBoxPct[];
  /** Left out when everything could be checked. */
  uninspectableRects?: BBoxPct[];
  environment?: EnvContext;
  includeSource: boolean;
  /** Document id of the one canvas frame that may use this capture. */
  claimedBy?: string;
};

export type Claimant = { tabId: number; documentId: string };

export const UNCLAIMED_TTL_MS = 10 * 60_000;
export const CLAIMED_TTL_MS = 24 * 60 * 60_000;

const PREFIX = 'capture:';

const isExpired = (record: CaptureRecord, now: number): boolean =>
  now - record.createdAt >= (record.claimedBy === undefined ? UNCLAIMED_TTL_MS : CLAIMED_TTL_MS);

/**
 * Who owns which screenshot. Kept in `chrome.storage.session`: Chrome stops an idle service worker
 * and drops its memory, while this area lives until the browser closes and is hidden from pages.
 */
export function createCaptureIndex(area: Pick<chrome.storage.StorageArea, 'get' | 'set' | 'remove'>) {
  let queue: Promise<unknown> = Promise.resolve();

  /** Storage has no transactions; two claims at once would both read "unclaimed". */
  function serialized<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work);
    queue = run.catch(() => undefined);
    return run;
  }

  async function read(captureId: string): Promise<CaptureRecord | undefined> {
    const key = PREFIX + captureId;
    return (await area.get(key))[key] as CaptureRecord | undefined;
  }

  const write = (record: CaptureRecord) =>
    area.set({ [PREFIX + record.ownership.captureId]: record });

  function removeWhere(test: (record: CaptureRecord) => boolean): Promise<string[]> {
    return serialized(async () => {
      const all = Object.entries(await area.get(null)) as Array<[string, CaptureRecord]>;
      const keys = all.filter(([k, v]) => k.startsWith(PREFIX) && test(v)).map(([k]) => k);
      if (keys.length > 0) await area.remove(keys);
      return keys.map((key) => key.slice(PREFIX.length));
    });
  }

  return {
    add: (record: CaptureRecord) => serialized(() => write(record)),
    /** Succeeds once per capture, and only for a frame in the tab that was captured. */
    claim: (captureId: string, by: Claimant, now: number) =>
      serialized(async (): Promise<CaptureRecord | undefined> => {
        const record = await read(captureId);
        if (!record || record.claimedBy !== undefined) return undefined;
        if (record.ownership.tabId !== by.tabId || isExpired(record, now)) return undefined;
        const claimed = { ...record, claimedBy: by.documentId };
        await write(claimed);
        return claimed;
      }),
    /** The record, if `by` is the frame that claimed it. */
    async owned(captureId: string, by: Claimant): Promise<CaptureRecord | undefined> {
      const record = await read(captureId);
      const isOwner = record?.claimedBy === by.documentId && record.ownership.tabId === by.tabId;
      return isOwner ? record : undefined;
    },
    remove: (captureId: string) => serialized(() => area.remove(PREFIX + captureId)),
    /** Both return the ids removed. */
    removeTab: (tabId: number) => removeWhere((record) => record.ownership.tabId === tabId),
    purge: (now: number) => removeWhere((record) => isExpired(record, now)),
  };
}

export type CaptureIndex = ReturnType<typeof createCaptureIndex>;

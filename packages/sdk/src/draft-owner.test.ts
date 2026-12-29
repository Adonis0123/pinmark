import type { AnnotationFrame, AnnotationSession, ImageCompositor, StoragePlugin } from '@ua/core';
import { createMemoryStorage } from '@ua/plugins-builtin';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addPin, button, layers, root } from '../test/layer.js';
import { fakeLocks, setLocks } from '../test/locks.js';
import type { Annotator, CustomAnnotatorOptions } from './custom.js';
import { createAnnotator } from './custom.js';

/**
 * One open annotator owns a stored draft. Each `createAnnotator` stands for a tab of its own: they
 * share the database and the Web Locks, and nothing else.
 */

const SRC = 'https://user:PASS@a.example/photo.png?token=QUERY#FRAGMENT';
let frames = 0;
const capture = (srcUrl: string | undefined) => ({
  id: 'cap',
  kind: 'capture' as const,
  supports: ['sdk' as const],
  canCapture: () => true,
  capture: async (target: unknown) => {
    const frame: AnnotationFrame = {
      id: `frame-${++frames}`,
      surface: {
        kind: 'media',
        mediaType: 'image',
        naturalW: 800,
        naturalH: 600,
        ...(srcUrl !== undefined && { srcUrl: typeof target === 'string' ? target : srcUrl }),
      },
      asset: { kind: 'blob', blob: new Blob(['CLEAN'], { type: 'image/png' }), mime: 'image/png', source: 'original-media' },
      redactionMasks: [],
    };
    return { frame };
  },
});

/** Says in its bytes how many areas are painted over. */
const drawing = (): ImageCompositor => {
  const paint = async ({ masks }: { masks: readonly unknown[] }) =>
    new Blob([`PAINTED ${masks.length}`], { type: 'image/png' });
  return { redact: vi.fn(paint), annotate: vi.fn(paint), crop: vi.fn(paint) };
};

/** Lands a write only when it is let through, and keeps no order of its own. */
function database(name?: string | null) {
  const drafts = new Map<string, AnnotationSession>();
  const history: AnnotationSession[] = [];
  const waiting: Array<() => void> = [];
  const written: AnnotationSession[] = [];
  const signals: AbortSignal[] = [];
  let holds = false;
  const gate = () => (holds ? new Promise<void>((resolve) => waiting.push(resolve)) : Promise.resolve());
  const plugin = {
    id: 'db',
    kind: 'storage',
    supports: ['sdk'],
    ...(name !== undefined && { storeName: name }),
    saveDraft: vi.fn(async (session: AnnotationSession, signal: AbortSignal) => {
      written.push(session);
      signals.push(signal);
      await gate();
      drafts.set(session.scopeKey, session);
    }),
    loadDraft: vi.fn(async (key: string) => drafts.get(key) ?? null),
    // Never held: a clear that does not wait for its turn would be undone by a held save.
    clearDraft: vi.fn(async (key: string) => void drafts.delete(key)),
    pushHistory: vi.fn(async (session: AnnotationSession) => {
      written.push(session);
      await gate();
      history.push(session);
    }),
    listHistory: async () => history,
    purgeExpired: async () => 0,
  } satisfies StoragePlugin;
  return {
    plugin,
    drafts,
    history,
    written,
    signals,
    hold: () => (holds = true),
    /** Lets everything through, also what comes later. */
    release: () => {
      holds = false;
      waiting.splice(0).forEach((land) => land());
    },
  };
}

const opened: Annotator[] = [];
function tab(store: StoragePlugin | undefined, options: Partial<CustomAnnotatorOptions> = {}) {
  const annotator = createAnnotator({
    plugins: [capture(SRC), ...(store ? [store] : [])],
    compositor: drawing(),
    ...options,
  });
  opened.push(annotator);
  return annotator;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));
const pins = () => root().querySelectorAll('.pin').length;
const areas = () => root().querySelectorAll('.mask').length;
const notice = () => root().querySelector('.notice')?.textContent ?? '';
const ELSEWHERE = 'Opened without your saved annotations';

function hideArea(from = 0): void {
  root().querySelector('.media img')!.dispatchEvent(new Event('load'));
  root().querySelector<HTMLElement>('[aria-label="Black out an area"]')!.click();
  const surface = root().querySelector('.surface')!;
  for (const [type, by] of [['pointerdown', 0], ['pointermove', 60], ['pointerup', 60]] as const) {
    const at = { clientX: innerWidth / 2 - 100 + from + by, clientY: innerHeight / 2 - 100 + by };
    surface.dispatchEvent(
      new PointerEvent(type, { ...at, button: 0, isPrimary: true, pointerId: 1, bubbles: true, composed: true }),
    );
  }
}

async function send(): Promise<void> {
  root().querySelector('.media img')!.dispatchEvent(new Event('load'));
  root().querySelector<HTMLButtonElement>('.capsule .primary')!.click();
  await vi.waitFor(() => expect(button('Send now')?.disabled).toBe(false));
  button('Send now')!.click();
}

const textOf = async ({ frames: [frame] }: AnnotationSession) =>
  frame!.asset.kind === 'blob' ? frame!.asset.blob.text() : '';

async function cleanupOpened(): Promise<void> {
  await Promise.all(opened.splice(0).map((annotator) => annotator.destroy()));
  document.body.replaceChildren();
}

afterEach(async () => {
  vi.useRealTimers();
  await cleanupOpened();
});

describe('two annotators on the same picture', () => {
  it('the second one sees and touches nothing while the first still writes, the next one gets all', async () => {
    const db = database();
    const a = tab(db.plugin);
    await a.open(null);
    addPin();
    hideArea();
    db.hold();
    const closed = a.close();
    await flush();
    expect(db.plugin.saveDraft).toHaveBeenCalledTimes(1);
    const calls = () =>
      [db.plugin.saveDraft, db.plugin.loadDraft, db.plugin.clearDraft, db.plugin.pushHistory].map(
        (method) => method.mock.calls.length,
      );
    const before = calls();

    const onSend = vi.fn();
    const b = tab(db.plugin, { onSend });
    await b.open(null);
    expect([pins(), areas()]).toEqual([0, 0]);
    expect(notice()).toContain(ELSEWHERE);
    addPin();
    await send();
    await vi.waitFor(() => expect(layers()).toHaveLength(0), 3000);
    expect(onSend.mock.calls[0]![0].text.match(/hi/g)).toHaveLength(1);
    expect(calls()).toEqual(before);

    db.release();
    await closed;
    expect(db.drafts.size).toBe(1);
    const c = tab(db.plugin, { onSend });
    await c.open(null);
    expect([pins(), areas()]).toEqual([1, 1]);
    expect(notice()).toBe('');
    await send();
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(await onSend.mock.calls[1]![0].image.text()).toBe('PAINTED 1');
  });

  it('the second one asks before it closes, because its annotations are kept nowhere', async () => {
    const db = database();
    const inline = { layout: 'inline' } as const;
    await tab(db.plugin, inline).open(new Image());
    const b = tab(db.plugin, inline);
    await b.open(new Image());
    const mine = layers()[1]!.shadowRoot!;
    expect(mine.querySelector('.notice')!.textContent).toContain(ELSEWHERE);
    // Nothing to lose yet.
    mine.querySelector<HTMLElement>('[aria-label="Close annotator"]')!.click();
    await vi.waitFor(() => expect(layers()).toHaveLength(1));
  });

  it('a draft that was sent or discarded stays gone, whatever still ran', async () => {
    for (const how of ['sent', 'discarded'] as const) {
      setLocks(fakeLocks());
      const db = database();
      const onSend = vi.fn();
      const a = tab(db.plugin, { onSend, confirmClose: true });
      await a.open(null);
      addPin();
      db.hold();
      // The autosave that is under way when the user decides.
      await vi.waitFor(() => expect(db.plugin.saveDraft).toHaveBeenCalled(), 3000);
      if (how === 'sent') await send();
      else {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await vi.waitFor(() => expect(button('Discard')!.hidden).toBe(false));
        button('Discard')!.click();
      }
      await flush();
      const closed = a.close();
      const b = tab(db.plugin);
      await b.open(null);
      expect(pins(), how).toBe(0);
      addPin();
      void b.close();
      db.release();
      await closed;
      await flush();
      expect(db.drafts.size, how).toBe(0);
      const c = tab(db.plugin);
      await c.open(null);
      expect([pins(), notice()], how).toEqual([0, '']);
      await cleanupOpened();
    }
  });

  it('keeps the draft taken for as long as a write hangs, although the host has given up', async () => {
    vi.useFakeTimers();
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    // Without a query there is no digest to wait for, which would need real time.
    const photo = 'https://a.example/1.png';
    const db = database();
    const a = tab(db.plugin);
    void a.open(photo);
    await wait(10);
    addPin();
    db.hold();
    const ended = vi.fn();
    void a.destroy().then(ended);
    await wait(29_000);
    expect(ended).not.toHaveBeenCalled();
    await wait(2_000);
    expect(ended).toHaveBeenCalled();
    const b = tab(db.plugin);
    void b.open(photo);
    await wait(10);
    expect(notice()).toContain(ELSEWHERE);
    void b.close();
    db.release();
    await wait(10);
    const c = tab(db.plugin);
    void c.open(photo);
    await wait(10);
    expect([pins(), notice()]).toEqual([1, '']);
  });

  it('other pictures and other stores are not in the way', async () => {
    const inline = { layout: 'inline' } as const;
    const db = database();
    await tab(db.plugin, inline).open(new Image());
    await tab(db.plugin, { ...inline, scopeKey: 'other' }).open(new Image());
    await tab(database('elsewhere').plugin, inline).open(new Image());
    expect([...layers()].map(({ shadowRoot }) => shadowRoot!.querySelector('.notice'))).toEqual([null, null, null]);
    // The same data under another plugin id.
    const twin = { ...database().plugin, id: 'twin', storeName: 'db' };
    await tab(twin, inline).open(new Image());
    expect(layers()[3]!.shadowRoot!.querySelector('.notice')!.textContent).toContain(ELSEWHERE);
  });
});

describe('a page without Web Locks', () => {
  it('neither reads nor writes, and says so when Web Locks are missing or refused', async () => {
    const cases: Array<[string, () => void]> = [
      ['missing', () => setLocks(undefined)],
      ['refused', () => setLocks({ held: new Set(), request: () => { throw new DOMException('no', 'SecurityError'); } })],
    ];
    for (const [name, prepare] of cases) {
      prepare();
      const db = database();
      const onSend = vi.fn();
      const a = tab(db.plugin, { onSend });
      await a.open(null);
      expect(notice(), name).toContain('cannot save annotations');
      addPin();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await vi.waitFor(() => expect(button('Discard')!.hidden).toBe(false));
      button('Keep')!.click();
      await send();
      await vi.waitFor(() => expect(layers()).toHaveLength(0), 3000);
      await a.destroy();
      expect(onSend, name).toHaveBeenCalledTimes(1);
      for (const method of ['saveDraft', 'loadDraft', 'clearDraft', 'pushHistory'] as const) {
        expect(db.plugin[method], `${name}:${method}`).not.toHaveBeenCalled();
      }
      await cleanupOpened();
    }
  });

  it('memory needs none: annotations come back, but one object still has one owner', async () => {
    setLocks(undefined);
    const memory = createMemoryStorage();
    const a = tab(memory);
    await a.open(null);
    addPin();
    await a.close();
    await a.open(null);
    expect([pins(), notice()]).toEqual([1, '']);
    void a.close();
    const inline = { layout: 'inline' } as const;
    const [b, c] = [tab(memory, inline), tab(memory, inline)];
    await vi.waitFor(async () => {
      await b.open(new Image());
      expect(layers()[0]!.shadowRoot!.querySelector('.notice')).toBeNull();
    });
    await c.open(new Image());
    expect(layers()[1]!.shadowRoot!.querySelector('.notice')!.textContent).toContain(ELSEWHERE);
  });
});

describe('one annotator, again and again', () => {
  it('waits for its own last write and is not locked out by it', async () => {
    const db = database();
    const a = tab(db.plugin);
    await a.open(null);
    addPin();
    db.hold();
    void a.close();
    const reopened = vi.fn();
    const opening = a.open(null).then(reopened);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reopened).not.toHaveBeenCalled();
    db.release();
    await opening;
    expect([pins(), notice()]).toEqual([1, '']);
  });

  it('is not locked out by an opening that was left halfway', async () => {
    const db = database();
    const a = tab(db.plugin);
    // Without a query there is no digest, so that all of it runs in microtasks.
    const photo = 'https://a.example/1.png';
    // Leaves at every point in time that the first opening goes through.
    for (let steps = 0; steps < 40; steps += 1) {
      const first = a.open(photo);
      for (let i = 0; i < steps; i += 1) await Promise.resolve();
      void a.close();
      await a.open(photo);
      await first;
      expect([steps, layers().length, notice()]).toEqual([steps, 1, '']);
      await a.close();
    }
  });

  it('opens another picture at once, deduplicates close/destroy promises, and finishes the last write', async () => {
    const db1 = database();
    const a = tab(db1.plugin);
    await a.open('https://a.example/1.png');
    addPin();
    db1.hold();
    const closed = a.close();
    await a.open('https://a.example/2.png');
    const ended = vi.fn();
    const destroyed = a.destroy();
    void destroyed.then(ended);
    await flush();
    expect(ended).not.toHaveBeenCalled();
    expect(db1.signals.map(({ aborted }) => aborted)).toEqual([false]);
    db1.release();
    await Promise.all([closed, destroyed]);
    expect(db1.signals.map(({ aborted }) => aborted)).toEqual([false]);
    expect([...db1.drafts.keys()]).toEqual(['media:https://a.example/1.png']);
    await cleanupOpened();

    const db2 = database();
    const b = tab(db2.plugin);
    await b.open(null);
    addPin();
    db2.hold();
    const ends = [b.close(), b.close(), b.destroy(), b.destroy()];
    expect(ends[0]).toBe(ends[1]);
    expect(ends[2]).toBe(ends[3]);
    const through = vi.fn();
    ends.forEach((end) => void end.then(through));
    await flush();
    expect(through).not.toHaveBeenCalled();
    db2.release();
    await Promise.all(ends);
    expect(db2.plugin.saveDraft).toHaveBeenCalledTimes(1);
    expect(db2.drafts.size).toBe(1);
  });

  it('ignores a late layer close for the next picture and writes under its own scopeKey only', async () => {
    const db = database();
    const onClose = vi.fn();
    const a = tab(db.plugin, { onClose });
    await a.open('https://a.example/1.png');
    addPin();
    db.hold();
    // Taken off the page, so it writes before it reports.
    layers()[0]!.remove();
    await flush();
    void a.close();
    await a.open('https://a.example/2.png');
    db.release();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(a.isActive()).toBe(true);
    addPin();
    await a.close();
    expect(db.drafts.size).toBe(2);
    await cleanupOpened();

    const db2 = database();
    const b = tab(db2.plugin, { scopeKey: 'mine' });
    await b.open(null);
    addPin();
    await b.close();
    db2.drafts.set('mine', { ...db2.drafts.get('mine')!, scopeKey: 'theirs' });
    await b.open(null);
    expect(pins()).toBe(1);
    addPin();
    await b.close();
    expect([...db2.drafts.keys()]).toEqual(['mine']);
  });
});

describe('every single write', () => {
  const noAddress = /PASS|QUERY|FRAGMENT/;

  it('has clean addresses, and no pixels of an area that is hidden at that moment', async () => {
    const db = database();
    const onSend = vi.fn();
    const environment = {
      browser: { name: 'b', version: '1' },
      os: { name: 'o', platform: 'p' },
      language: 'en',
      timeZone: 'UTC',
      viewport: { w: 1, h: 1 },
      screen: { w: 1, h: 1 },
      dpr: 1,
      url: SRC,
      title: 't',
    };
    const a = tab(db.plugin, { onSend, environment });
    await a.open(null);
    const steps = [addPin, () => hideArea(), () => hideArea(70), addPin];
    for (const [i, step] of steps.entries()) {
      if (i === 3) root().querySelector<HTMLElement>('[aria-label="Annotate"]')!.click();
      step();
      await vi.waitFor(() => expect(db.written).toHaveLength(i + 1), 3000);
    }
    await a.close();
    await a.open(null);
    await send();
    await vi.waitFor(() => expect(db.history).toHaveLength(1), 3000);
    expect(JSON.stringify(db.written)).not.toMatch(noAddress);
    expect(await Promise.all(db.written.map(textOf))).toEqual([
      'CLEAN',
      'PAINTED 1',
      'PAINTED 2',
      'PAINTED 2',
      'PAINTED 2',
    ]);
  });

  it('starts over when another area is hidden while the picture is painted', async () => {
    const db = database();
    const compositor = drawing();
    const paint: Array<() => void> = [];
    vi.mocked(compositor.redact).mockImplementation(async ({ masks }) => {
      if (masks.length === 1) await new Promise<void>((resolve) => paint.push(resolve));
      return new Blob([`PAINTED ${masks.length}`], { type: 'image/png' });
    });
    const a = tab(db.plugin, { compositor });
    await a.open(null);
    hideArea();
    await vi.waitFor(() => expect(paint).toHaveLength(1), 3000);
    hideArea(70);
    paint[0]!();
    await a.close();
    expect(await Promise.all(db.written.map(textOf))).toEqual(['PAINTED 2']);
  });

  it('leaves no older picture behind when the one with the new area cannot be stored', async () => {
    const db = database();
    const compositor = drawing();
    vi.mocked(compositor.redact).mockRejectedValue(new Error('no memory'));
    const a = tab(db.plugin, { compositor });
    await a.open(null);
    addPin();
    await vi.waitFor(() => expect(db.drafts.size).toBe(1), 3000);
    hideArea();
    await a.close();
    expect(db.drafts.size).toBe(0);
    expect(await Promise.all(db.written.map(textOf))).toEqual(['CLEAN']);
  });

  it('keeps the older draft when a save fails that hides nothing new', async () => {
    const db = database();
    const a = tab(db.plugin);
    await a.open(null);
    addPin();
    await a.close();
    await a.open(null);
    addPin();
    db.plugin.saveDraft.mockRejectedValueOnce(new Error('quota'));
    await a.close();
    expect([...db.drafts.values()].map(({ items }) => items.length)).toEqual([1]);
  });
});

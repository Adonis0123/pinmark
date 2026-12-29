import { describe, expect, it } from 'vitest';
import { ValidationError } from './errors.js';
import { formatAnnotatedMarkdown, formatImageEditPrompt, IMAGE_EDIT_PREAMBLE } from './formatters.js';
import {
  addItem,
  addRedactionMask,
  applyEnrichment,
  createSession,
  defaultIdGen,
  removeItem,
  removeRedactionMask,
  restoreSession,
  setEnvironment,
  updateItem,
} from './session.js';
import type { AnnotationFrame, AnnotationSession, AnnotationShape, EnvContext } from './types.js';
import { validateSession } from './validate.js';

const frame: AnnotationFrame = {
  id: 'f1',
  surface: { kind: 'media', mediaType: 'image', naturalW: 10, naturalH: 10 },
  asset: { kind: 'url', url: 'https://cdn.example.com/a.png', reason: 'cors' },
  redactionMasks: [],
};
const pin: AnnotationShape = { kind: 'pin', pointPct: { x: 83, y: 84.9 } };

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !(value instanceof Blob)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

function makeDeps() {
  let id = 0;
  let time = 100;
  return { idGen: () => `id${++id}`, now: () => ++time };
}

function threeItems(deps = makeDeps()): AnnotationSession {
  let s = createSession({ scopeKey: 'demo', frame }, deps);
  for (const comment of ['a', 'b', 'c']) s = addItem(s, { shape: pin, comment }, deps);
  return deepFreeze(s);
}

describe('session state', () => {
  it('uses injected ids and time', () => {
    const s = createSession({ scopeKey: 'demo', frame, expiresAt: 5 }, makeDeps());
    expect(s).toMatchObject({ id: 'id1', createdAt: 101, updatedAt: 101, revision: 0, expiresAt: 5 });
    expect(defaultIdGen()).toMatch(/^[0-9a-f]{32}$/);
    expect(defaultIdGen()).not.toBe(defaultIdGen());
  });

  it('adds items with increasing seq', () => {
    const s = threeItems();
    expect(s.items.map((i) => [i.id, i.seq, i.comment, i.revision])).toEqual([
      ['id2', 1, 'a', 0],
      ['id3', 2, 'b', 0],
      ['id4', 3, 'c', 0],
    ]);
    expect(s.revision).toBe(3);
    expect(() => validateSession(s)).not.toThrow();
  });

  it('renumbers after removal without touching the old session', () => {
    const before = threeItems();
    const copy = structuredClone(before);
    const after = removeItem(before, 'id2');
    expect(after.items.map((i) => [i.id, i.seq])).toEqual([
      ['id3', 1],
      ['id4', 2],
    ]);
    expect(addItem(after, { shape: pin, comment: 'd' }).items.at(-1)?.seq).toBe(3);
    expect(before).toEqual(copy);
    expect(() => validateSession(after)).not.toThrow();
  });

  it('bumps the item revision on edits and clears enrichment only for a new shape', () => {
    const base = threeItems();
    const applied = applyEnrichment(base, {
      itemId: 'id2',
      baseRevision: 0,
      pluginId: 'p',
      patch: { extras: { p: { v: 1 } } },
    }).session;
    deepFreeze(applied);
    const renamed = updateItem(applied, 'id2', { comment: 'new' });
    expect(renamed.items[0]).toMatchObject({
      comment: 'new',
      revision: 1,
      enrichment: { extras: { p: { v: 1 } } },
    });
    const moved = updateItem(applied, 'id2', { shape: { kind: 'pin', pointPct: { x: 1, y: 1 } } });
    expect(moved.items[0]).toMatchObject({ comment: 'a', revision: 1 });
    expect(moved.items[0]?.enrichment).toEqual({});
    expect(moved.items[1]).toBe(applied.items[1]);
    expect(applied.items[0]?.revision).toBe(0);
  });

  it('adds and removes masks and drops crops cut before the mask', () => {
    const blob = new Blob(['x'], { type: 'image/png' });
    const withCrop = applyEnrichment(threeItems(), {
      itemId: 'id2',
      baseRevision: 0,
      pluginId: 'p',
      patch: { cropAsset: { kind: 'blob', blob, mime: 'image/png' } },
    }).session;
    const mask = { x: 0, y: 0, w: 10, h: 10 };
    const masked = addRedactionMask(withCrop, 'f1', mask);
    expect(masked.frames[0]?.redactionMasks).toEqual([mask]);
    expect(masked.items[0]?.enrichment).toEqual({});
    expect(withCrop.frames[0]?.redactionMasks).toEqual([]);
    expect(withCrop.items[0]?.enrichment.cropAsset?.blob).toBe(blob);
    expect(removeRedactionMask(masked, 'f1', 0).frames[0]?.redactionMasks).toEqual([]);
    expect(() => removeRedactionMask(masked, 'f1', 1)).toThrow(ValidationError);
  });

  it('rejects invalid input and unknown ids', () => {
    const s = threeItems();
    const badShape: AnnotationShape = { kind: 'pin', pointPct: { x: 101, y: 0 } };
    expect(() => addItem(s, { shape: badShape, comment: '' })).toThrow(ValidationError);
    expect(() => addItem(s, { shape: pin, comment: '', frameId: 'x' })).toThrow(/frameId/);
    expect(() => updateItem(s, 'id2', { shape: badShape })).toThrow(ValidationError);
    expect(() => updateItem(s, 'x', {})).toThrow(/itemId/);
    expect(() => removeItem(s, 'x')).toThrow(/itemId/);
    expect(() => addRedactionMask(s, 'f1', { x: 99, y: 0, w: 2, h: 1 })).toThrow(ValidationError);
    expect(() => createSession({ scopeKey: '', frame })).toThrow(/scopeKey/);
  });
});

describe('setEnvironment', () => {
  const env: EnvContext = {
    browser: { name: 'Chrome', version: '159' },
    os: { name: 'macOS', platform: 'arm' },
    language: 'zh-CN',
    timeZone: 'Asia/Shanghai',
    viewport: { w: 1, h: 1 },
    screen: { w: 1, h: 1 },
    dpr: 2,
    url: 'https://example.com/',
    title: 't',
  };

  it('sets, replaces and removes without touching the old session', () => {
    const before = deepFreeze(createSession({ scopeKey: 'demo', frame }, makeDeps()));
    const set = deepFreeze(setEnvironment(before, env, { now: () => 500 }));
    expect(set).toMatchObject({ environment: env, revision: 1, updatedAt: 500 });
    expect(() => validateSession(set)).not.toThrow();
    expect(before).not.toHaveProperty('environment');
    expect(setEnvironment(set, { ...env, title: 'u' }).environment?.title).toBe('u');
    expect(setEnvironment(set, undefined)).not.toHaveProperty('environment');
    expect(addItem(set, { shape: pin, comment: '' }).environment).toBe(env);
  });

  it('rejects invalid data, also when validating a session', () => {
    const s = createSession({ scopeKey: 'demo', frame });
    expect(() => setEnvironment(s, { ...env, dpr: 0 })).toThrow(ValidationError);
    expect(() => validateSession({ ...s, environment: { ...env, dpr: 0 } })).toThrow(
      /environment\.dpr/,
    );
  });
});

describe('applyEnrichment', () => {
  it('lets two results for the same revision both land', () => {
    const base = threeItems();
    const one = applyEnrichment(base, {
      itemId: 'id2',
      baseRevision: 0,
      pluginId: 'a',
      patch: { extras: { a: { shared: 1 } } },
    });
    const two = applyEnrichment(one.session, {
      itemId: 'id2',
      baseRevision: 0,
      pluginId: 'b',
      patch: { extras: { b: { shared: 2 }, a: { shared: 'overwritten' } } },
    });
    expect(two.applied).toBe(true);
    expect(two.session.items[0]?.enrichment.extras).toEqual({
      a: { shared: 1 },
      b: { shared: 2, a: { shared: 'overwritten' } },
    });
  });

  it('ignores stale and orphaned results', () => {
    const edited = updateItem(threeItems(), 'id2', { comment: 'x' });
    const patch = { dom: { status: 'unavailable' as const } };
    const stale = applyEnrichment(edited, { itemId: 'id2', baseRevision: 0, pluginId: 'a', patch });
    expect(stale).toEqual({ applied: false, reason: 'stale', session: edited });
    expect(stale.session).toBe(edited);
    const gone = applyEnrichment(edited, { itemId: 'zz', baseRevision: 0, pluginId: 'a', patch });
    expect(gone).toMatchObject({ applied: false, reason: 'item-missing' });
  });

  it('rejects patches that are not JSON data', () => {
    const extras = { a: { when: new Date() } };
    expect(() =>
      applyEnrichment(threeItems(), {
        itemId: 'id2',
        baseRevision: 0,
        pluginId: 'a',
        patch: { extras },
      }),
    ).toThrow(ValidationError);
  });
});

describe('session without annotations', () => {
  it('goes through both formatters', () => {
    const empty = createSession({ scopeKey: 'demo', frame });
    expect(formatImageEditPrompt(empty)).toBe(IMAGE_EDIT_PREAMBLE);
    const markdown = formatAnnotatedMarkdown(empty);
    expect(markdown).toContain('No annotations. Screenshot only.');
    expect(markdown).not.toContain('## Environment');
  });
});

describe('arrow items and toDom enrichment lifecycle', () => {
  const arrow: AnnotationShape = {
    kind: 'arrow',
    fromPct: { x: 10, y: 20 },
    toPct: { x: 60, y: 40 },
    bend: 15,
  };

  it('supports adding, enriching with toDom, updating and restoring arrows', () => {
    const deps = makeDeps();
    const base = createSession({ scopeKey: 'demo', frame }, deps);
    const added = addItem(base, { shape: arrow, comment: 'move here' }, deps);
    const itemId = added.items[0]!.id;
    const enriched = applyEnrichment(
      added,
      {
        itemId,
        baseRevision: 0,
        pluginId: 'dom-enricher',
        patch: {
          dom: { status: 'unavailable', reason: 'from' },
          toDom: { status: 'unavailable', reason: 'to' },
        },
      },
      deps,
    );
    expect(enriched.applied).toBe(true);
    expect(enriched.session.items[0]?.enrichment).toEqual({
      dom: { status: 'unavailable', reason: 'from' },
      toDom: { status: 'unavailable', reason: 'to' },
    });

    const moved = updateItem(
      enriched.session,
      itemId,
      { shape: { ...arrow, bend: -15 } },
      deps,
    );
    expect(moved.items[0]?.enrichment).toEqual({});
    expect(moved.items[0]?.shape).toEqual({ ...arrow, bend: -15 });

    const restored = restoreSession(moved, enriched.session, deps);
    expect(restored.items[0]?.shape).toEqual(arrow);
    expect(restored.items[0]?.enrichment.toDom).toEqual({ status: 'unavailable', reason: 'to' });
    expect(() => validateSession(restored)).not.toThrow();
  });
});

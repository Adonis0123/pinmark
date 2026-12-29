import { describe, expect, it } from 'vitest';
import { ValidationError } from './errors.js';
import { isSameCaptureOwnership } from './ownership.js';
import type { AnnotationSession, EnvContext } from './types.js';
import {
  assertBBoxPct,
  assertEnrichment,
  assertPointPct,
  assertShape,
  isEnvContext,
  parseEnvContext,
  validateSession,
} from './validate.js';

const png = new Blob(['x'], { type: 'image/png' });

const session = (): AnnotationSession => ({
  id: 's1',
  scopeKey: 'demo',
  revision: 0,
  createdAt: 1,
  updatedAt: 1,
  frames: [
    {
      id: 'f1',
      surface: { kind: 'media', mediaType: 'image', naturalW: 10, naturalH: 10 },
      asset: { kind: 'blob', blob: png, mime: 'image/png', source: 'original-media' },
      redactionMasks: [],
    },
  ],
  assets: {},
  items: [1, 2].map((seq) => ({
    id: `i${seq}`,
    frameId: 'f1',
    seq,
    shape: { kind: 'pin', pointPct: { x: 1, y: 2 } },
    comment: '',
    createdAt: 1,
    revision: 0,
    enrichment: {},
  })),
});

const issuesOf = (value: unknown, options?: Parameters<typeof validateSession>[1]) => {
  try {
    validateSession(value, options);
    return [];
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    return error.issues.map((i) => i.path);
  }
};

describe('percent assertions', () => {
  it.each([
    [0, 0],
    [100, 100],
    [33.333333, 0.1 + 0.2],
  ])('accepts point %s,%s', (x, y) => {
    expect(() => assertPointPct({ x, y })).not.toThrow();
  });

  it.each([-0.1, 100.1, NaN, Infinity, -Infinity, '5', null, undefined])(
    'rejects coordinate %s',
    (bad) => {
      expect(() => assertPointPct({ x: bad, y: 1 })).toThrow(ValidationError);
      expect(() => assertPointPct({ x: 1, y: bad })).toThrow(ValidationError);
      for (const key of ['x', 'y', 'w', 'h']) {
        expect(() => assertBBoxPct({ x: 1, y: 1, w: 1, h: 1, [key]: bad })).toThrow(
          ValidationError,
        );
      }
    },
  );

  it('accepts sums of exactly 100 and float noise just above it', () => {
    expect(() => assertBBoxPct({ x: 40, y: 25, w: 60, h: 75 })).not.toThrow();
    expect(() => assertBBoxPct({ x: 33.3, y: 0, w: 66.7, h: 1 })).not.toThrow();
    const w = 100 - 14.2 + 2e-14;
    expect(14.2 + w).toBeGreaterThan(100);
    expect(() => assertBBoxPct({ x: 14.2, y: 0, w, h: 1 })).not.toThrow();
  });

  it('rejects sums above the tolerance', () => {
    expect(() => assertBBoxPct({ x: 40, y: 0, w: 60.00001, h: 1 })).toThrow(/x \+ w/);
    expect(() => assertBBoxPct({ x: 0, y: 40, w: 1, h: 61 })).toThrow(/y \+ h/);
  });
});

describe('validateSession', () => {
  it('returns the same object when valid, also without items', () => {
    const value = session();
    expect(validateSession(value)).toBe(value);
    expect(issuesOf({ ...session(), items: [] })).toEqual([]);
  });

  it('gives sessions stored before assets existed an empty registry', () => {
    const { assets: _missing, ...old } = session();
    expect(validateSession(old)).toEqual({ ...old, assets: {} });
  });

  it('requires unique increasing seq and unique ids', () => {
    const same = session();
    same.items[1]!.seq = 1;
    expect(issuesOf(same)).toEqual(['items[1].seq']);
    const reversed = session();
    reversed.items.reverse();
    expect(issuesOf(reversed)).toEqual(['items[1].seq']);
    const zero = session();
    zero.items[0]!.seq = 0;
    expect(issuesOf(zero)).toEqual(['items[0].seq']);
    const duplicate = session();
    duplicate.items[1]!.id = 'i1';
    expect(issuesOf(duplicate)).toEqual(['items[1].id']);
  });

  it('requires a known frame and exactly one frame', () => {
    const orphan = session();
    orphan.items[0]!.frameId = 'nope';
    expect(issuesOf(orphan)).toEqual(['items[0].frameId']);
    const two = session();
    two.frames.push({ ...two.frames[0]!, id: 'f2' });
    expect(issuesOf(two)).toEqual(['frames']);
    expect(issuesOf({ ...session(), frames: [], items: [] })).toEqual(['frames']);
  });

  it('checks extras buckets', () => {
    const bad = session();
    bad.items[0]!.enrichment = { extras: { 'not an id': {}, ok: 1 as never } };
    expect(issuesOf(bad)).toEqual([
      'items[0].enrichment.extras.not an id',
      'items[0].enrichment.extras.ok',
    ]);
    const known = session();
    known.items[0]!.enrichment = { extras: { a: {}, b: {} } };
    expect(issuesOf(known)).toEqual([]);
    expect(issuesOf(known, { knownPluginIds: ['a'] })).toEqual(['items[0].enrichment.extras.b']);
  });

  it('reports broken nested data and non-objects', () => {
    const bad = session();
    bad.frames[0]!.redactionMasks = [{ x: 90, y: 0, w: 20, h: 1 }];
    bad.frames[0]!.uninspectableRects = [{ x: 0, y: 0, w: 1, h: 1 }, { x: 0, y: 101, w: 1, h: 1 }];
    bad.frames[0]!.asset = { kind: 'blob', blob: {} as Blob, mime: '', source: 'original-media' };
    bad.items[0]!.enrichment = { dom: { status: 'nope' } as never };
    expect(issuesOf(bad)).toEqual([
      'frames[0].asset.blob',
      'frames[0].asset.mime',
      'frames[0].redactionMasks[0]',
      'frames[0].uninspectableRects[1].y',
      'items[0].enrichment.dom.status',
    ]);
    expect(issuesOf(null)).toEqual(['session']);
  });
});

describe('EnvContext', () => {
  const env: EnvContext = {
    browser: { name: 'Chrome', version: '159' },
    os: { name: 'macOS', platform: 'arm' },
    language: 'zh-CN',
    timeZone: 'Asia/Shanghai',
    viewport: { w: 1309.09, h: 783.6 },
    screen: { w: 1920, h: 1080 },
    dpr: 2,
    url: 'https://example.com/',
    title: 't',
  };

  it('accepts a full record with optional zoom', () => {
    expect(parseEnvContext({ ...env, pageZoom: 1.1 })).toMatchObject({ pageZoom: 1.1 });
    expect(isEnvContext(env)).toBe(true);
  });

  it('rejects missing or invalid fields', () => {
    expect(isEnvContext({ ...env, dpr: 0 })).toBe(false);
    expect(isEnvContext({ ...env, viewport: { w: NaN, h: 1 } })).toBe(false);
    expect(isEnvContext({ ...env, title: undefined })).toBe(false);
  });
});

describe('isSameCaptureOwnership', () => {
  const base = { captureId: 'c', windowId: 1, tabId: 2, documentId: 'd', switchCount: 3 };

  it('matches only when every field is equal', () => {
    expect(isSameCaptureOwnership(base, { ...base })).toBe(true);
    for (const change of [
      { captureId: 'x' },
      { windowId: 9 },
      { tabId: 9 },
      { documentId: 'x' },
      { switchCount: 5 },
    ]) {
      expect(isSameCaptureOwnership(base, { ...base, ...change })).toBe(false);
    }
  });

  it('never matches incomplete records', () => {
    const partial = { ...base, documentId: undefined as unknown as string };
    expect(isSameCaptureOwnership(partial, partial)).toBe(false);
  });
});

describe('arrow shapes, extended DomMatch and toDom validation', () => {
  it('validates arrow shapes and bend bounds [-50, 50]', () => {
    expect(() =>
      assertShape({ kind: 'arrow', fromPct: { x: 0, y: 0 }, toPct: { x: 100, y: 100 } }),
    ).not.toThrow();
    expect(() =>
      assertShape({ kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 80, y: 60 }, bend: -50 }),
    ).not.toThrow();
    expect(() =>
      assertShape({ kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 80, y: 60 }, bend: 50 }),
    ).not.toThrow();

    expect(() =>
      assertShape({ kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 80, y: 60 }, bend: 51 }),
    ).toThrow(/shape\.bend/);
    expect(() =>
      assertShape({ kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 80, y: 60 }, bend: -50.1 }),
    ).toThrow(/shape\.bend/);
    expect(() =>
      assertShape({ kind: 'arrow', fromPct: { x: -1, y: 20 }, toPct: { x: 80, y: 60 } }),
    ).toThrow(/shape\.fromPct\.x/);
    expect(() => assertShape({ kind: 'circle' })).toThrow(/must be one of pin, box, arrow/);
  });

  it('validates textTruncated, interactiveState, source.{propKeys,safeProps} and toDom', () => {
    const match = {
      tagName: 'button',
      cssSelector: 'button.primary',
      confidence: 'high' as const,
      textSnippet: 'Save',
      textTruncated: true,
      interactiveState: {
        disabled: false,
        checked: 'mixed' as const,
        pressed: true,
        expanded: false,
        selected: false,
        invalid: false,
        required: true,
        readonly: false,
      },
      source: {
        framework: 'react' as const,
        componentStack: ['App', 'SaveButton'],
        propKeys: ['variant', 'size', 'disabled'],
        safeProps: { variant: 'primary', size: 2, disabled: false },
      },
    };
    const validEnrichment = {
      dom: { status: 'matched' as const, capturedAt: 1, matches: [match] },
      toDom: { status: 'matched' as const, capturedAt: 2, matches: [match] },
    };
    expect(() => assertEnrichment(validEnrichment)).not.toThrow();

    const s = session();
    s.items[0]!.shape = { kind: 'arrow', fromPct: { x: 10, y: 10 }, toPct: { x: 50, y: 50 }, bend: 10 };
    s.items[0]!.enrichment = validEnrichment;
    expect(issuesOf(s)).toEqual([]);

    const bad = session();
    bad.items[0]!.enrichment = {
      dom: {
        status: 'matched',
        capturedAt: 1,
        matches: [
          {
            ...match,
            textTruncated: 'yes' as never,
            interactiveState: { disabled: 'mixed', unknownFlag: true } as never,
            source: {
              ...match.source,
              propKeys: ['ok', 42 as never],
              safeProps: { badNum: NaN, badObj: {} as never },
            },
          },
        ],
      },
      toDom: { status: 'invalid' } as never,
    };
    expect(issuesOf(bad)).toEqual([
      'items[0].enrichment.dom.matches[0].textTruncated',
      'items[0].enrichment.dom.matches[0].interactiveState.disabled',
      'items[0].enrichment.dom.matches[0].interactiveState.unknownFlag',
      'items[0].enrichment.dom.matches[0].source.propKeys[1]',
      'items[0].enrichment.dom.matches[0].source.safeProps.badNum',
      'items[0].enrichment.dom.matches[0].source.safeProps.badObj',
      'items[0].enrichment.toDom.status',
    ]);
  });
});

import type { AttachmentLimits } from './attachment-limits.js';
import { resolveAttachmentLimits } from './attachment-limits.js';
import type { ValidationIssue } from './errors.js';
import { ValidationError } from './errors.js';
import type {
  AnnotationItem,
  AnnotationSession,
  AnnotationShape,
  BBoxPct,
  EnvContext,
  ImageAsset,
  PointPct,
  SessionAsset,
} from './types.js';

/**
 * Tolerance for float noise in percent sums such as 33.3 + 66.7. 1e-6 % of a 10000 px bitmap is
 * 1e-4 px, far below anything visible.
 */
export const PCT_EPSILON = 1e-6;

export const ENV_CONTEXT_PLUGIN_ID = 'env-context';

export const PLUGIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

type Rec = Record<string, unknown>;

export function isPlainObject(value: unknown): value is Rec {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  // Objects from another realm have a different Object.prototype, whose own prototype is null.
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** Duck-typed because blobs may come from another realm. */
export function isBlob(value: unknown): value is Blob {
  if (typeof value !== 'object' || value === null) return false;
  const b = value as Partial<Blob>;
  return (
    typeof b.size === 'number' && typeof b.type === 'string' && typeof b.arrayBuffer === 'function'
  );
}

class Checker {
  readonly issues: ValidationIssue[] = [];

  fail(path: string, message: string): false {
    this.issues.push({ path, message });
    return false;
  }

  obj(value: unknown, path: string): value is Rec {
    return isPlainObject(value) || this.fail(path, 'must be a plain object');
  }

  arr(value: unknown, path: string): value is unknown[] {
    return Array.isArray(value) || this.fail(path, 'must be an array');
  }

  str(value: unknown, path: string, opts: { nonEmpty?: boolean } = {}): value is string {
    if (typeof value !== 'string') return this.fail(path, 'must be a string');
    return !(opts.nonEmpty && value === '') || this.fail(path, 'must not be empty');
  }

  optStr(value: unknown, path: string): void {
    if (value !== undefined) this.str(value, path);
  }

  bool(value: unknown, path: string): value is boolean {
    return typeof value === 'boolean' || this.fail(path, 'must be a boolean');
  }

  optBool(value: unknown, path: string): void {
    if (value !== undefined) this.bool(value, path);
  }

  num(value: unknown, path: string, opts: { positive?: boolean } = {}): value is number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return this.fail(path, 'must be a finite number');
    }
    return !(opts.positive && value <= 0) || this.fail(path, 'must be greater than 0');
  }

  optNum(value: unknown, path: string, opts: { positive?: boolean } = {}): void {
    if (value !== undefined) this.num(value, path, opts);
  }

  count(value: unknown, path: string): value is number {
    return (
      (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ||
      this.fail(path, 'must be a non-negative integer')
    );
  }

  oneOf(value: unknown, path: string, allowed: readonly string[]): value is string {
    return (
      (typeof value === 'string' && allowed.includes(value)) ||
      this.fail(path, `must be one of ${allowed.join(', ')}`)
    );
  }

  pct(value: unknown, path: string): value is number {
    if (!this.num(value, path)) return false;
    return (
      (value >= 0 && value <= 100 + PCT_EPSILON) || this.fail(path, 'must be between 0 and 100')
    );
  }

  blob(value: unknown, path: string): void {
    if (!isBlob(value)) this.fail(path, 'must be a Blob');
  }

  done(): void {
    if (this.issues.length > 0) throw new ValidationError(this.issues);
  }
}

function checkPoint(c: Checker, value: unknown, path: string): void {
  if (!c.obj(value, path)) return;
  c.pct(value.x, `${path}.x`);
  c.pct(value.y, `${path}.y`);
}

function checkBBox(c: Checker, value: unknown, path: string): void {
  if (!c.obj(value, path)) return;
  const { x, y, w, h } = value;
  const okX = c.pct(x, `${path}.x`);
  const okY = c.pct(y, `${path}.y`);
  const okW = c.pct(w, `${path}.w`);
  const okH = c.pct(h, `${path}.h`);
  if (okX && okW && (x as number) + (w as number) > 100 + PCT_EPSILON) {
    c.fail(path, 'x + w must not exceed 100');
  }
  if (okY && okH && (y as number) + (h as number) > 100 + PCT_EPSILON) {
    c.fail(path, 'y + h must not exceed 100');
  }
}

function checkShape(c: Checker, value: unknown, path: string): void {
  if (!c.obj(value, path)) return;
  if (value.kind === 'pin') checkPoint(c, value.pointPct, `${path}.pointPct`);
  else if (value.kind === 'box') checkBBox(c, value.bboxPct, `${path}.bboxPct`);
  else if (value.kind === 'arrow') {
    checkPoint(c, value.fromPct, `${path}.fromPct`);
    checkPoint(c, value.toPct, `${path}.toPct`);
    if (value.bend !== undefined && c.num(value.bend, `${path}.bend`)) {
      if (value.bend < -50 || value.bend > 50) {
        c.fail(`${path}.bend`, 'must be between -50 and 50');
      }
    }
  } else c.fail(`${path}.kind`, 'must be one of pin, box, arrow');
}

function checkAsset(c: Checker, value: unknown, path: string): void {
  if (!c.obj(value, path)) return;
  if (value.kind === 'blob') {
    c.blob(value.blob, `${path}.blob`);
    c.str(value.mime, `${path}.mime`, { nonEmpty: true });
    c.oneOf(value.source, `${path}.source`, [
      'original-media',
      'browser-screenshot',
      'host-callback',
    ]);
  } else if (value.kind === 'url') {
    c.str(value.url, `${path}.url`, { nonEmpty: true });
    c.oneOf(value.reason, `${path}.reason`, ['cors', 'tainted', 'host-only']);
  } else c.fail(`${path}.kind`, 'must be one of blob, url');
}

function checkGeometry(c: Checker, value: unknown, path: string): void {
  if (!c.obj(value, path)) return;
  c.num(value.bitmapW, `${path}.bitmapW`, { positive: true });
  c.num(value.bitmapH, `${path}.bitmapH`, { positive: true });
  const rect = value.cssRect;
  if (!c.obj(rect, `${path}.cssRect`)) return;
  c.num(rect.x, `${path}.cssRect.x`);
  c.num(rect.y, `${path}.cssRect.y`);
  c.num(rect.w, `${path}.cssRect.w`, { positive: true });
  c.num(rect.h, `${path}.cssRect.h`, { positive: true });
}

function checkSurface(c: Checker, value: unknown, path: string): void {
  if (!c.obj(value, path)) return;
  if (value.kind === 'media') {
    c.oneOf(value.mediaType, `${path}.mediaType`, ['image', 'canvas', 'video']);
    c.num(value.naturalW, `${path}.naturalW`, { positive: true });
    c.num(value.naturalH, `${path}.naturalH`, { positive: true });
    c.optNum(value.mediaTimeSec, `${path}.mediaTimeSec`);
    c.optStr(value.srcUrl, `${path}.srcUrl`);
  } else if (value.kind === 'viewport') {
    c.str(value.pageUrl, `${path}.pageUrl`);
    c.str(value.pageTitle, `${path}.pageTitle`);
    checkGeometry(c, value.geometry, `${path}.geometry`);
    c.num(value.dpr, `${path}.dpr`, { positive: true });
    c.num(value.scrollX, `${path}.scrollX`);
    c.num(value.scrollY, `${path}.scrollY`);
  } else c.fail(`${path}.kind`, 'must be one of media, viewport');
}

function checkFrame(c: Checker, value: unknown, path: string): void {
  if (!c.obj(value, path)) return;
  c.str(value.id, `${path}.id`, { nonEmpty: true });
  checkSurface(c, value.surface, `${path}.surface`);
  checkAsset(c, value.asset, `${path}.asset`);
  if (c.arr(value.redactionMasks, `${path}.redactionMasks`)) {
    value.redactionMasks.forEach((m, i) => checkBBox(c, m, `${path}.redactionMasks[${i}]`));
  }
  const unchecked = value.uninspectableRects;
  if (unchecked !== undefined && c.arr(unchecked, `${path}.uninspectableRects`)) {
    unchecked.forEach((m, i) => checkBBox(c, m, `${path}.uninspectableRects[${i}]`));
  }
}

function checkSessionAsset(c: Checker, value: unknown, path: string, limits: AttachmentLimits): void {
  if (!c.obj(value, path)) return;
  c.str(value.id, `${path}.id`, { nonEmpty: true });
  c.oneOf(value.origin, `${path}.origin`, ['user-attachment']);
  c.oneOf(value.mime, `${path}.mime`, limits.mimeTypes);
  c.optNum(value.w, `${path}.w`, { positive: true });
  c.optNum(value.h, `${path}.h`, { positive: true });
  const { blob, byteLength } = value;
  if (!isBlob(blob)) {
    c.fail(`${path}.blob`, 'must be a Blob');
    return;
  }
  if (blob.type !== value.mime) c.fail(`${path}.blob`, 'must have the type given in mime');
  if (blob.size === 0) c.fail(`${path}.blob`, 'must not be empty');
  if (blob.size > limits.maxBytes) {
    c.fail(`${path}.blob`, `must not be larger than ${limits.maxBytes} bytes, got ${blob.size}`);
  }
  if (byteLength !== blob.size) c.fail(`${path}.byteLength`, 'must be the size of the blob');
}

function checkAttachmentCount(c: Checker, count: number, path: string, max: number): void {
  if (count > max) c.fail(path, `must not contain more than ${max} images, got ${count}`);
}

/** Reference images of one item, checked together. Limits left out keep their default. */
export function assertAttachments(
  assets: readonly SessionAsset[],
  limits?: Partial<AttachmentLimits>,
): void {
  const c = new Checker();
  const resolved = resolveAttachmentLimits(limits);
  checkAttachmentCount(c, assets.length, 'attachments', resolved.maxPerItem);
  assets.forEach((asset, i) => checkSessionAsset(c, asset, `attachments[${i}]`, resolved));
  if (new Set(assets.map(({ id }) => id)).size !== assets.length) {
    c.fail('attachments', 'must not contain the same asset twice');
  }
  c.done();
}

const BOOL_INTERACTIVE_KEYS = new Set([
  'disabled',
  'expanded',
  'selected',
  'invalid',
  'required',
  'readonly',
]);
const MIXED_INTERACTIVE_KEYS = new Set(['checked', 'pressed']);

function checkInteractiveState(c: Checker, value: unknown, path: string): void {
  if (!c.obj(value, path)) return;
  for (const [k, v] of Object.entries(value)) {
    const at = `${path}.${k}`;
    if (MIXED_INTERACTIVE_KEYS.has(k)) {
      if (typeof v !== 'boolean' && v !== 'mixed') c.fail(at, 'must be a boolean or "mixed"');
    } else if (BOOL_INTERACTIVE_KEYS.has(k)) {
      c.bool(v, at);
    } else {
      c.fail(at, 'is not a supported interactive state');
    }
  }
}

function checkDomMatch(c: Checker, value: unknown, path: string): void {
  if (!c.obj(value, path)) return;
  c.str(value.tagName, `${path}.tagName`);
  c.str(value.cssSelector, `${path}.cssSelector`);
  c.oneOf(value.confidence, `${path}.confidence`, ['high', 'low', 'stale']);
  for (const key of ['testId', 'role', 'ariaLabel', 'textSnippet']) {
    c.optStr(value[key], `${path}.${key}`);
  }
  c.optBool(value.textTruncated, `${path}.textTruncated`);
  if (value.interactiveState !== undefined) {
    checkInteractiveState(c, value.interactiveState, `${path}.interactiveState`);
  }
  if (value.computedStyles !== undefined && c.obj(value.computedStyles, `${path}.computedStyles`)) {
    for (const [k, v] of Object.entries(value.computedStyles)) {
      c.str(v, `${path}.computedStyles.${k}`);
    }
  }
  const source = value.source;
  if (source === undefined || !c.obj(source, `${path}.source`)) return;
  c.oneOf(source.framework, `${path}.source.framework`, [
    'react',
    'vue',
    'svelte',
    'solid',
    'preact',
  ]);
  c.optStr(source.relativeFilePath, `${path}.source.relativeFilePath`);
  c.optNum(source.line, `${path}.source.line`);
  c.optNum(source.column, `${path}.source.column`);
  if (c.arr(source.componentStack, `${path}.source.componentStack`)) {
    source.componentStack.forEach((s, i) => c.str(s, `${path}.source.componentStack[${i}]`));
  }
  if (source.propKeys !== undefined && c.arr(source.propKeys, `${path}.source.propKeys`)) {
    source.propKeys.forEach((k, i) => c.str(k, `${path}.source.propKeys[${i}]`));
  }
  if (source.safeProps !== undefined && c.obj(source.safeProps, `${path}.source.safeProps`)) {
    for (const [k, v] of Object.entries(source.safeProps)) {
      const at = `${path}.source.safeProps.${k}`;
      if (typeof v === 'number') c.num(v, at);
      else if (typeof v !== 'string' && typeof v !== 'boolean') {
        c.fail(at, 'must be a string, finite number, or boolean');
      }
    }
  }
}

function checkDom(c: Checker, value: unknown, path: string): void {
  if (!c.obj(value, path)) return;
  switch (value.status) {
    case 'matched':
      c.num(value.capturedAt, `${path}.capturedAt`);
      if (c.arr(value.matches, `${path}.matches`)) {
        value.matches.forEach((m, i) => checkDomMatch(c, m, `${path}.matches[${i}]`));
      }
      break;
    case 'cross_origin_iframe':
      c.optStr(value.iframeHost, `${path}.iframeHost`);
      break;
    case 'detached':
      c.optStr(value.fallbackSelector, `${path}.fallbackSelector`);
      c.optStr(value.fallbackTag, `${path}.fallbackTag`);
      break;
    case 'unavailable':
      c.optStr(value.reason, `${path}.reason`);
      break;
    default:
      c.fail(
        `${path}.status`,
        'must be one of matched, cross_origin_iframe, detached, unavailable',
      );
  }
}

function checkJson(c: Checker, value: unknown, path: string, ancestors: object[]): void {
  if (value === null || value === undefined) return;
  if (typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    c.num(value, path);
    return;
  }
  if (!Array.isArray(value) && !isPlainObject(value)) {
    c.fail(path, 'must be JSON data');
    return;
  }
  if (ancestors.includes(value)) {
    c.fail(path, 'must not be circular');
    return;
  }
  if (ancestors.length >= 32) {
    c.fail(path, 'is nested too deeply');
    return;
  }
  const next = [...ancestors, value];
  if (Array.isArray(value)) value.forEach((v, i) => checkJson(c, v, `${path}[${i}]`, next));
  else for (const [k, v] of Object.entries(value)) checkJson(c, v, `${path}.${k}`, next);
}

function checkEnrichment(
  c: Checker,
  value: unknown,
  path: string,
  isKnownPlugin: (id: string) => boolean,
): void {
  if (!c.obj(value, path)) return;
  if (value.dom !== undefined) checkDom(c, value.dom, `${path}.dom`);
  if (value.toDom !== undefined) checkDom(c, value.toDom, `${path}.toDom`);
  if (value.cropAsset !== undefined && c.obj(value.cropAsset, `${path}.cropAsset`)) {
    c.oneOf(value.cropAsset.kind, `${path}.cropAsset.kind`, ['blob']);
    c.blob(value.cropAsset.blob, `${path}.cropAsset.blob`);
    c.str(value.cropAsset.mime, `${path}.cropAsset.mime`, { nonEmpty: true });
  }
  if (value.extras !== undefined && c.obj(value.extras, `${path}.extras`)) {
    for (const [key, bucket] of Object.entries(value.extras)) {
      const at = `${path}.extras.${key}`;
      if (!isKnownPlugin(key)) c.fail(at, 'key must be a plugin id');
      if (c.obj(bucket, at)) checkJson(c, bucket, at, []);
    }
  }
}

function checkEnv(c: Checker, value: unknown, path: string): void {
  if (!c.obj(value, path)) return;
  if (c.obj(value.browser, `${path}.browser`)) {
    c.str(value.browser.name, `${path}.browser.name`);
    c.str(value.browser.version, `${path}.browser.version`);
  }
  if (c.obj(value.os, `${path}.os`)) {
    c.str(value.os.name, `${path}.os.name`);
    c.str(value.os.platform, `${path}.os.platform`);
    c.optStr(value.os.version, `${path}.os.version`);
  }
  for (const key of ['language', 'timeZone', 'url', 'title']) c.str(value[key], `${path}.${key}`);
  for (const key of ['viewport', 'screen']) {
    const size = value[key];
    if (!c.obj(size, `${path}.${key}`)) continue;
    c.num(size.w, `${path}.${key}.w`, { positive: true });
    c.num(size.h, `${path}.${key}.h`, { positive: true });
  }
  c.num(value.dpr, `${path}.dpr`, { positive: true });
  c.optNum(value.pageZoom, `${path}.pageZoom`, { positive: true });
}

export function assertPointPct(value: unknown): asserts value is PointPct {
  const c = new Checker();
  checkPoint(c, value, 'pointPct');
  c.done();
}

export function assertBBoxPct(value: unknown): asserts value is BBoxPct {
  const c = new Checker();
  checkBBox(c, value, 'bboxPct');
  c.done();
}

export function assertShape(value: unknown): asserts value is AnnotationShape {
  const c = new Checker();
  checkShape(c, value, 'shape');
  c.done();
}

export function assertImageAsset(value: unknown): asserts value is ImageAsset {
  const c = new Checker();
  checkAsset(c, value, 'asset');
  c.done();
}

export function assertFrame(value: unknown): void {
  const c = new Checker();
  checkFrame(c, value, 'frame');
  c.done();
}

export function assertEnrichment(
  value: unknown,
): asserts value is Partial<AnnotationItem['enrichment']> {
  const c = new Checker();
  checkEnrichment(c, value, 'enrichment', (id) => PLUGIN_ID_PATTERN.test(id));
  c.done();
}

export type ValidateSessionOptions = {
  /** When given, `extras` keys must be in this list instead of only looking like a plugin id. */
  knownPluginIds?: readonly string[];
  attachmentLimits?: Partial<AttachmentLimits>;
};

/**
 * Validates untrusted input such as a loaded draft and returns it typed. Throws `ValidationError`
 * listing every issue found. Sessions stored before `assets` existed get an empty one.
 */
export function validateSession(
  value: unknown,
  options: ValidateSessionOptions = {},
): AnnotationSession {
  const c = new Checker();
  const known = options.knownPluginIds;
  const isKnownPlugin = (id: string) =>
    PLUGIN_ID_PATTERN.test(id) && (known === undefined || known.includes(id));

  if (c.obj(value, 'session')) {
    c.str(value.id, 'id', { nonEmpty: true });
    c.str(value.scopeKey, 'scopeKey', { nonEmpty: true });
    c.count(value.revision, 'revision');
    c.num(value.createdAt, 'createdAt');
    c.num(value.updatedAt, 'updatedAt');
    c.optNum(value.expiresAt, 'expiresAt');
    if (value.environment !== undefined) checkEnv(c, value.environment, 'environment');

    const limits = resolveAttachmentLimits(options.attachmentLimits);
    const assets = value.assets ?? {};
    if (c.obj(assets, 'assets')) {
      for (const [id, asset] of Object.entries(assets)) {
        checkSessionAsset(c, asset, `assets.${id}`, limits);
        if (isPlainObject(asset) && asset.id !== id) c.fail(`assets.${id}.id`, 'must match its key');
      }
    }
    const attached = new Set<unknown>();

    const frameIds = new Set<unknown>();
    if (c.arr(value.frames, 'frames')) {
      if (value.frames.length !== 1) c.fail('frames', 'must contain exactly one frame in v1');
      value.frames.forEach((f, i) => {
        checkFrame(c, f, `frames[${i}]`);
        if (isPlainObject(f)) frameIds.add(f.id);
      });
    }
    if (c.arr(value.items, 'items')) {
      const ids = new Set<unknown>();
      let lastSeq = 0;
      value.items.forEach((item, i) => {
        const at = `items[${i}]`;
        if (!c.obj(item, at)) return;
        if (c.str(item.id, `${at}.id`, { nonEmpty: true })) {
          if (ids.has(item.id)) c.fail(`${at}.id`, 'must be unique');
          ids.add(item.id);
        }
        if (!frameIds.has(item.frameId)) c.fail(`${at}.frameId`, 'must reference a frame');
        if (c.count(item.seq, `${at}.seq`)) {
          if (item.seq <= lastSeq) {
            c.fail(`${at}.seq`, 'must be unique, positive and increasing');
          }
          lastSeq = Math.max(lastSeq, item.seq);
        }
        checkShape(c, item.shape, `${at}.shape`);
        c.str(item.comment, `${at}.comment`);
        if (item.attachmentIds !== undefined && c.arr(item.attachmentIds, `${at}.attachmentIds`)) {
          checkAttachmentCount(
            c,
            item.attachmentIds.length,
            `${at}.attachmentIds`,
            limits.maxPerItem,
          );
          item.attachmentIds.forEach((id, n) => {
            const path = `${at}.attachmentIds[${n}]`;
            const exists = isPlainObject(assets) && typeof id === 'string' && Object.hasOwn(assets, id);
            if (!exists) c.fail(path, 'must reference an asset');
            if (attached.has(id)) c.fail(path, 'must not be used twice');
            attached.add(id);
          });
        }
        c.num(item.createdAt, `${at}.createdAt`);
        c.count(item.revision, `${at}.revision`);
        checkEnrichment(c, item.enrichment, `${at}.enrichment`, isKnownPlugin);
      });
    }
  }
  c.done();
  const session = value as AnnotationSession;
  return (session.assets as unknown) === undefined ? { ...session, assets: {} } : session;
}

/** Throws `ValidationError`; returns the same object typed. */
export function parseEnvContext(value: unknown): EnvContext {
  const c = new Checker();
  checkEnv(c, value, 'env');
  c.done();
  return value as EnvContext;
}

export function isEnvContext(value: unknown): value is EnvContext {
  try {
    parseEnvContext(value);
    return true;
  } catch {
    return false;
  }
}

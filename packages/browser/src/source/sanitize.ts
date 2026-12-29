import { REDACTED, redactData, redactText } from '@ua/core';
import type { DomMatch } from '@ua/core';

export type ElementSource = NonNullable<DomMatch['source']>;

/** What a source reader hands over. Every field may be missing, wrong or hostile. */
export type RawElementSource = {
  framework: string;
  filePath?: string;
  line?: number;
  column?: number;
  componentStack: string[];
  propKeys?: string[];
  safeProps?: Record<string, string | number | boolean>;
};

export const SAFE_PROP_ALLOWLIST: ReadonlySet<string> = new Set([
  'variant',
  'size',
  'status',
  'state',
  'type',
  'role',
  'placement',
  'align',
  'orientation',
  'direction',
  'theme',
  'color',
  'disabled',
  'loading',
  'open',
  'active',
  'checked',
  'selected',
  'expanded',
]);

export const MAX_PROP_KEYS = 16;
const MAX_SAFE_PROP_STRING = 40;
const PROP_KEY_PATTERN = /^[A-Za-z_$][\w$-]{0,63}$/;
const SAFE_PROP_STRING_PATTERN = /^[\w .:/+-]+$/;
const FORBIDDEN_PROP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const SENSITIVE_PROP_KEY =
  /(?:token|secret|passw|auth|cookie|jwt|csrf|session|credential|api[_-]?key|access[_-]?key|private[_-]?key|signing[_-]?key|cvv|cvc|card[_-]?num|credit[_-]?card|ssn)/i;

const FRAMEWORKS: ReadonlySet<unknown> = new Set(['react', 'vue', 'svelte', 'solid', 'preact']);
const MAX_RAW_PATH = 1024;
const MAX_PATH = 260;
const MAX_NAME = 80;
const MAX_STACK = 10;
const MAX_POSITION = 10_000_000;

export function isSafePropKey(key: string): boolean {
  if (
    !PROP_KEY_PATTERN.test(key) ||
    FORBIDDEN_PROP_KEYS.has(key) ||
    SENSITIVE_PROP_KEY.test(key)
  ) {
    return false;
  }
  const cleaned = redactText(key);
  return cleaned === key && !cleaned.includes(REDACTED);
}

export function sanitizeSafePropValue(raw: unknown): string | number | boolean | undefined {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw === 'string') {
    if (
      raw.length === 0 ||
      raw.length > MAX_SAFE_PROP_STRING ||
      !SAFE_PROP_STRING_PATTERN.test(raw)
    ) {
      return undefined;
    }
    const cleaned = redactText(raw);
    return cleaned === raw && !cleaned.includes(REDACTED) ? raw : undefined;
  }
  return undefined;
}

const hasControlCharacter = (text: string) =>
  [...text].some((ch) => ch < ' ' || (ch >= '\u007f' && ch <= '\u009f'));

function relativePath(raw: unknown): string | undefined {
  // Overlong values are dropped, not cut: half a path points to a wrong file.
  if (typeof raw !== 'string' || raw.length > MAX_RAW_PATH || hasControlCharacter(raw)) {
    return undefined;
  }
  const cleaned = redactData({ relativeFilePath: raw }) as {
    relativeFilePath: string;
  };
  const path = cleaned.relativeFilePath;
  if (path === '' || path.length > MAX_PATH || path.includes(REDACTED)) return undefined;
  return path;
}

const position = (raw: unknown) =>
  Number.isSafeInteger(raw) && (raw as number) > 0 && (raw as number) <= MAX_POSITION
    ? (raw as number)
    : undefined;

function componentNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_STACK)
    .filter(
      (name): name is string =>
        typeof name === 'string' && name.length <= MAX_NAME && /^[\p{L}\p{N}_$.:()<>-]+$/u.test(name),
    );
}

function sanitizePropKeys(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (out.length >= MAX_PROP_KEYS) break;
    if (typeof item !== 'string' || seen.has(item) || !isSafePropKey(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeSafeProps(raw: unknown): Record<string, string | number | boolean> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const entries: Array<[string, string | number | boolean]> = [];
  for (const key of Object.keys(record)) {
    if (!SAFE_PROP_ALLOWLIST.has(key)) continue;
    try {
      const value = sanitizeSafePropValue(record[key]);
      if (value !== undefined) entries.push([key, value]);
    } catch {
      // Ignore hostile getters on page-owned objects.
    }
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * Validates source information that came from the page. Bad fields are dropped; returns undefined
 * when nothing useful is left. Local directories are stripped from the path.
 */
export function sanitizeElementSource(raw: unknown): ElementSource | undefined {
  try {
    if (typeof raw !== 'object' || raw === null) return undefined;
    // Read once each: getters on a page object could return something else the second time.
    const { framework, filePath, line, column, componentStack, propKeys, safeProps } = raw as Record<
      string,
      unknown
    >;
    if (!FRAMEWORKS.has(framework)) return undefined;
    const relativeFilePath = relativePath(filePath);
    const names = componentNames(componentStack);
    if (relativeFilePath === undefined && names.length === 0) return undefined;
    const safeLine = relativeFilePath === undefined ? undefined : position(line);
    const safeColumn = safeLine === undefined ? undefined : position(column);
    const cleanPropKeys = sanitizePropKeys(propKeys);
    const cleanSafeProps = sanitizeSafeProps(safeProps);
    return {
      framework: framework as ElementSource['framework'],
      ...(relativeFilePath !== undefined && { relativeFilePath }),
      ...(safeLine !== undefined && { line: safeLine }),
      ...(safeColumn !== undefined && { column: safeColumn }),
      componentStack: names,
      ...(cleanPropKeys !== undefined && { propKeys: cleanPropKeys }),
      ...(cleanSafeProps !== undefined && { safeProps: cleanSafeProps }),
    };
  } catch {
    return undefined;
  }
}

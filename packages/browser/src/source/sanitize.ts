import { REDACTED, redactData } from '@ua/core';
import type { DomMatch } from '@ua/core';

export type ElementSource = NonNullable<DomMatch['source']>;

/** What a source reader hands over. Every field may be missing, wrong or hostile. */
export type RawElementSource = {
  framework: string;
  filePath?: string;
  line?: number;
  column?: number;
  componentStack: string[];
};

const FRAMEWORKS: ReadonlySet<unknown> = new Set(['react', 'vue', 'svelte', 'solid', 'preact']);
const MAX_RAW_PATH = 1024;
const MAX_PATH = 260;
const MAX_NAME = 80;
const MAX_STACK = 10;
const MAX_POSITION = 10_000_000;

const hasControlCharacter = (text: string) =>
  [...text].some((ch) => ch < ' ' || (ch >= '\u007f' && ch <= '\u009f'));

function relativePath(raw: unknown): string | undefined {
  // Overlong values are dropped, not cut: half a path points to a wrong file.
  if (typeof raw !== 'string' || raw.length > MAX_RAW_PATH || hasControlCharacter(raw)) return;
  const cleaned = redactData({ relativeFilePath: raw }) as {
    relativeFilePath: string;
  };
  const path = cleaned.relativeFilePath;
  if (path === '' || path.length > MAX_PATH || path.includes(REDACTED)) return;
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

/**
 * Validates source information that came from the page. Bad fields are dropped; returns undefined
 * when nothing useful is left. Local directories are stripped from the path.
 */
export function sanitizeElementSource(raw: unknown): ElementSource | undefined {
  try {
    if (typeof raw !== 'object' || raw === null) return undefined;
    // Read once each: getters on a page object could return something else the second time.
    const { framework, filePath, line, column, componentStack } = raw as Record<string, unknown>;
    if (!FRAMEWORKS.has(framework)) return undefined;
    const relativeFilePath = relativePath(filePath);
    const names = componentNames(componentStack);
    if (relativeFilePath === undefined && names.length === 0) return undefined;
    const safeLine = relativeFilePath === undefined ? undefined : position(line);
    const safeColumn = safeLine === undefined ? undefined : position(column);
    return {
      framework: framework as ElementSource['framework'],
      ...(relativeFilePath !== undefined && { relativeFilePath }),
      ...(safeLine !== undefined && { line: safeLine }),
      ...(safeColumn !== undefined && { column: safeColumn }),
      componentStack: names,
    };
  } catch {
    return undefined;
  }
}

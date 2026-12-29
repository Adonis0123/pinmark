import {
  isSafePropKey,
  MAX_PROP_KEYS,
  SAFE_PROP_ALLOWLIST,
  sanitizeSafePropValue,
} from './sanitize.js';
import type { RawElementSource } from './sanitize.js';

export type ReadSourceOptions = {
  /**
   * Opt-in best-effort component hints for production React builds (where `_debugOwner` is absent):
   * keeps readable non-minified component names (length >= 3) plus sanitized `propKeys` and
   * allowlisted primitive `safeProps`.
   */
  allowProdReact?: boolean;
};

type Rec = Record<string, unknown>;

const MAX_DEPTH = 200;
const SOURCE_FILE = /\.(?:tsx|jsx|[cm]?ts|vue|svelte)$/;
const READABLE_PASCAL_NAME = /^[A-Z][A-Za-z0-9_$]{2,}$/;

const isRec = (value: unknown): value is Rec =>
  (typeof value === 'object' && value !== null) || typeof value === 'function';
const str = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined);
const num = (value: unknown) => (typeof value === 'number' ? value : undefined);

/** Follows `next` from `start`; page data may contain cycles, so the depth is limited. */
function* chain(start: unknown, next: (node: Rec) => unknown): Generator<Rec> {
  let node = start;
  for (let depth = 0; depth < MAX_DEPTH && isRec(node); depth++) {
    yield node;
    node = next(node);
  }
}

/** Closest element, itself included, for which `read` finds something. */
function closest<T>(element: Element, read: (element: Rec) => T | undefined): T | undefined {
  for (let e: Element | null = element; e; e = e.parentElement) {
    const found = read(e as unknown as Rec);
    if (found !== undefined) return found;
  }
  return undefined;
}

type Location = Pick<RawElementSource, 'filePath' | 'line' | 'column'>;

function location(filePath: unknown, line?: unknown, column?: unknown): Location | undefined {
  const file = str(filePath);
  if (file === undefined) return undefined;
  const [l, c] = [num(line), num(column)];
  return { filePath: file, ...(l !== undefined && { line: l }), ...(c !== undefined && { column: c }) };
}

/** `file:line:column`, as written by the inspector plugins of dev servers. */
function parseLocation(value: string | null): Location | undefined {
  const [, file, line, column] = /^(.{1,1000}):(\d{1,8}):(\d{1,8})$/.exec(value ?? '') ?? [];
  return location(file, Number(line), Number(column));
}

/**
 * React 19 keeps the stack of the JSX call instead of a location. Its line numbers refer to the
 * compiled module, so only the file is used.
 */
function fileFromStack(stack: unknown): Location | undefined {
  for (const line of (str(stack) ?? '').slice(0, 20_000).split('\n')) {
    if (/react[-_]stack[-_]bottom[-_]frame/.test(line)) return undefined;
    const url = /([a-z][a-z-]*:\/\/[^\s]{1,1000}?):\d+:\d+\)?$/.exec(line)?.[1];
    const isBundle = url === undefined || /\/node_modules\/|\/_next\/static\//.test(url);
    if (!isBundle && SOURCE_FILE.test(url.replace(/[?#].*$/, ''))) return { filePath: url };
  }
  return undefined;
}

function reactName(type: unknown): string | undefined {
  if (!isRec(type)) return undefined;
  // memo() wraps the component in `type`, forwardRef() in `render`.
  return str(type.displayName) ?? str(type.name) ?? reactName(type.type ?? type.render);
}

/** Keeps explicit displayNames (>= 3 chars) or non-minified PascalCase function names (>= 3 chars). */
function reactProdName(type: unknown): string | undefined {
  if (!isRec(type)) return undefined;
  const display = str(type.displayName);
  if (display !== undefined && display.length >= 3) return display;
  const fnName = str(type.name);
  if (fnName !== undefined && READABLE_PASCAL_NAME.test(fnName)) return fnName;
  return reactProdName(type.type ?? type.render);
}

function readProdProps(memoizedProps: unknown): {
  propKeys?: string[];
  safeProps?: Record<string, string | number | boolean>;
} {
  if (!isRec(memoizedProps) || Array.isArray(memoizedProps)) return {};
  const keys = Object.keys(memoizedProps);
  const propKeys: string[] = [];
  const safeEntries: Array<[string, string | number | boolean]> = [];
  for (const key of keys) {
    if (propKeys.length < MAX_PROP_KEYS && isSafePropKey(key)) {
      propKeys.push(key);
    }
    if (SAFE_PROP_ALLOWLIST.has(key)) {
      try {
        const safe = sanitizeSafePropValue(memoizedProps[key]);
        if (safe !== undefined) safeEntries.push([key, safe]);
      } catch {
        // Skip hostile getters.
      }
    }
  }
  return {
    ...(propKeys.length > 0 && { propKeys }),
    ...(safeEntries.length > 0 && { safeProps: Object.fromEntries(safeEntries) }),
  };
}

function readReact(element: Element, options?: ReadSourceOptions): RawElementSource | undefined {
  const fiber = closest(element, (e) => {
    const key = Object.keys(e).find((k) => /^__react(?:Fiber|InternalInstance)\$/.test(k));
    return key === undefined ? undefined : e[key];
  });
  if (!isRec(fiber)) return undefined;
  if ('_debugOwner' in fiber) {
    let found: Location | undefined;
    const componentStack: string[] = [];
    for (const node of chain(fiber, (n) => n.return)) {
      const { _debugSource: source, _debugStack: stack, type } = node;
      if (isRec(source)) found ??= location(source.fileName, source.lineNumber, source.columnNumber);
      if (isRec(stack)) found ??= fileFromStack(stack.stack);
      const name = reactName(type);
      if (name !== undefined) componentStack.push(name);
    }
    return { framework: 'react', ...found, componentStack };
  }
  // Production builds have no debug fields; only inspect when explicitly opted in.
  if (options?.allowProdReact !== true) return undefined;
  const componentStack: string[] = [];
  let props: { propKeys?: string[]; safeProps?: Record<string, string | number | boolean> } | undefined;
  for (const node of chain(fiber, (n) => n.return)) {
    const name = reactProdName(node.type);
    if (name !== undefined) {
      componentStack.push(name);
      props ??= readProdProps(node.memoizedProps);
    }
  }
  if (componentStack.length === 0) return undefined;
  return { framework: 'react', componentStack, ...props };
}

function readVue(element: Element): RawElementSource | undefined {
  const v3 = closest(element, (e) => e.__vueParentComponent);
  const v2 = v3 === undefined ? closest(element, (e) => e.__vue__) : undefined;
  if (!isRec(v3 ?? v2)) return undefined;
  const components = v3
    ? [...chain(v3, (n) => n.parent)].map((n) => n.type)
    : [...chain(v2, (n) => n.$parent)].map((n) => n.$options);
  let found = parseLocation(
    element.closest('[data-v-inspector]')?.getAttribute('data-v-inspector') ?? null,
  );
  const componentStack: string[] = [];
  for (const component of components) {
    if (!isRec(component)) continue;
    found ??= location(component.__file);
    const name = str(component.name) ?? str(component.__name);
    if (name !== undefined) componentStack.push(name);
  }
  // Production builds drop `__file`.
  return found && { framework: 'vue', ...found, componentStack };
}

function readSvelte(element: Element): RawElementSource | undefined {
  const meta = closest(element, (e) => e.__svelte_meta);
  const loc = isRec(meta) ? meta.loc : undefined;
  if (!isRec(loc)) return undefined;
  const column = num(loc.column);
  // Svelte counts columns from 0.
  const found = location(loc.file, loc.line, column === undefined ? undefined : column + 1);
  return found && { framework: 'svelte', ...found, componentStack: [] };
}

/**
 * Where an element was written, from the debug fields that development builds of React, Vue and
 * Svelte leave on the page. Only reads properties: no requests, no calls into page code.
 *
 * Has to run in the page's own JavaScript world, because an extension's isolated world does not see
 * these fields. Pass the result through `sanitizeElementSource`; `resolveDomAt` does that for its
 * `locateSource` option.
 */
export function readElementSource(
  element: Element,
  options?: ReadSourceOptions,
): RawElementSource | null {
  for (const read of [readSvelte, readVue, (el: Element) => readReact(el, options)]) {
    try {
      const source = read(element);
      if (source) return source;
    } catch {
      // Not the shape this framework normally has.
    }
  }
  return null;
}

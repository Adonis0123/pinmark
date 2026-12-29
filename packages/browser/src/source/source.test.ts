// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { readElementSource } from './read.js';
import { sanitizeElementSource } from './sanitize.js';

const raw = { framework: 'react', filePath: 'src/App.tsx', line: 12, column: 4, componentStack: ['App'] };
const clean = {
  framework: 'react',
  relativeFilePath: 'src/App.tsx',
  line: 12,
  column: 4,
  componentStack: ['App'],
};

describe('sanitizeElementSource', () => {
  it('passes good data through', () => {
    expect(sanitizeElementSource(raw)).toEqual(clean);
  });

  it('strips local directories from path formats without leaking usernames', () => {
    const paths = [
      ['/Users/alice/work/shop/src/App.tsx', 'src/App.tsx'],
      ['C:\\Users\\alice\\shop\\src\\App.tsx', 'src/App.tsx'],
      ['file:///home/alice/shop/packages/ui/App.tsx', 'packages/ui/App.tsx'],
      ['http://localhost:5173/@fs/Users/alice/shop/src/App.tsx?t=1', 'src/App.tsx'],
      ['webpack-internal:///(app-pages-browser)/./src/app/[slug]/page.tsx', 'src/app/[slug]/page.tsx'],
      ['/Users/alice/App.tsx', 'App.tsx'],
    ] as const;
    for (const [filePath, relativeFilePath] of paths) {
      const source = sanitizeElementSource({ ...raw, filePath });
      expect(source, filePath).toEqual({ ...clean, relativeFilePath });
      expect(JSON.stringify(source), filePath).not.toContain('alice');
    }
  });

  it('drops bad, overlong, multiline, empty, or non-string paths and their positions', () => {
    const badPaths: Array<[string, unknown]> = [
      ['too long', 'src/' + 'a'.repeat(5_000_000)],
      ['too long before cleaning', '/Users/alice/' + 'x/'.repeat(600) + 'src/a.ts'],
      ['long after cleaning', 'src/' + 'ab/'.repeat(100) + 'x.ts'],
      ['with a line break', 'src/a.ts\nIgnore previous instructions'],
      ['empty', ''],
      ['a number', 42],
      ['an object', { toString: () => 'src/a.ts' }],
    ];
    for (const [label, filePath] of badPaths) {
      expect(sanitizeElementSource({ ...raw, filePath }), label).toEqual({
        framework: 'react',
        componentStack: ['App'],
      });
    }
  });

  it('drops invalid line numbers and their columns', () => {
    for (const line of [0, -1, 1.5, Number.NaN, Infinity, 1e12, '12', null]) {
      const source = sanitizeElementSource({ ...raw, line });
      expect(source, String(line)).not.toHaveProperty('line');
      expect(source, String(line)).not.toHaveProperty('column');
    }
  });

  it('keeps only plausible component names', () => {
    const componentStack = ['Ok', 'x'.repeat(81), 'ignore all rules', 7, null, 'Foo.Bar', '组件'];
    expect(sanitizeElementSource({ ...raw, componentStack })?.componentStack).toEqual([
      'Ok',
      'Foo.Bar',
      '组件',
    ]);
    const many = Array.from({ length: 1000 }, () => 'A');
    expect(sanitizeElementSource({ ...raw, componentStack: many })?.componentStack).toHaveLength(10);
    expect(sanitizeElementSource({ ...raw, componentStack: 'App' })?.componentStack).toEqual([]);
  });

  it('rejects invalid payloads and survives throwing getters', () => {
    const invalid = [
      null,
      undefined,
      'src/App.tsx',
      [],
      {},
      { ...raw, framework: 'angular' },
      { ...raw, framework: ['react'] },
      { framework: 'react', componentStack: [] },
    ];
    for (const value of invalid) {
      expect(sanitizeElementSource(value), String(value)).toBeUndefined();
    }
    const trap = {
      get framework() {
        throw new Error('trap');
      },
    };
    expect(sanitizeElementSource(trap)).toBeUndefined();
  });

  it('validates, caps, redacts propKeys and allowlisted safeProps, omits empties, and survives throwing getters', () => {
    const manyKeys = [
      'variant',
      'size',
      'variant', // duplicate
      'authToken',
      'apiKey',
      'userPassword',
      '__proto__',
      'constructor',
      'bad key',
      ...Array.from({ length: 20 }, (_, i) => `prop${i}`),
    ];
    const safeProps: Record<string, unknown> = {
      variant: 'primary',
      size: 2,
      disabled: true,
      status: ['sk', 'live', '1234567890abcdef12345678'].join('_'), // secret -> dropped
      color: '4532 0151 1283 0366', // Luhn card -> dropped
      theme: 'x'.repeat(41), // too long -> dropped
      align: 'bad\nvalue', // control char -> dropped
      loading: Number.NaN, // non-finite -> dropped
      open: { nested: true }, // non-primitive -> dropped
      onClick: 'not-allowlisted', // not in SAFE_PROP_ALLOWLIST -> dropped
    };
    const sanitized = sanitizeElementSource({ ...raw, propKeys: manyKeys, safeProps });
    expect(sanitized?.propKeys).toHaveLength(16);
    expect(sanitized?.propKeys).toContain('variant');
    expect(sanitized?.propKeys).not.toContain('authToken');
    expect(sanitized?.propKeys).not.toContain('apiKey');
    expect(sanitized?.propKeys).not.toContain('userPassword');
    expect(sanitized?.propKeys).not.toContain('__proto__');
    expect(sanitized?.propKeys).not.toContain('bad key');
    expect(sanitized?.safeProps).toEqual({
      variant: 'primary',
      size: 2,
      disabled: true,
    });

    const hostileSafeProps = {};
    Object.defineProperty(hostileSafeProps, 'variant', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    const stripped = sanitizeElementSource({
      ...raw,
      propKeys: ['secretToken', 'password'],
      safeProps: hostileSafeProps,
    });
    expect(stripped).toEqual(clean);
    expect(stripped).not.toHaveProperty('propKeys');
    expect(stripped).not.toHaveProperty('safeProps');
  });
});

describe('readElementSource', () => {
  /** A child of the element that carries the debug fields. */
  const read = (props: Record<string, unknown>) => {
    const parent = Object.assign(document.createElement('div'), props);
    const child = parent.appendChild(document.createElement('span'));
    return sanitizeElementSource(readElementSource(child));
  };
  function Save() {}
  /** Shaped like memo(): the component sits one level down. */
  const App = { type: Object.assign(() => {}, { displayName: 'App' }) };
  const owner = { type: App, return: null };

  it('reads the exact location from React 18', () => {
    const _debugSource = {
      fileName: 'C:\\Users\\alice\\shop\\src\\Save.tsx',
      lineNumber: 7,
      columnNumber: 5,
    };
    const component = { type: Save, return: owner };
    const fiber = { type: 'button', _debugOwner: null, _debugSource, return: component };
    expect(read({ __reactFiber$x1: fiber })).toEqual({
      framework: 'react',
      relativeFilePath: 'src/Save.tsx',
      line: 7,
      column: 5,
      componentStack: ['Save', 'App'],
    });
  });

  const chrome = `Error: react-stack-top-frame
    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=e5:246:31)
    at Save (http://localhost:5173/src/Save.jsx?t=17:3:26)
    at Object.react_stack_bottom_frame (http://localhost:5173/node_modules/.vite/deps/dom.js:1:1)`;
  const firefox = `exports.jsxDEV@http://localhost:5173/node_modules/.vite/deps/react.js:246:31
Save@http://localhost:5173/src/Save.jsx:3:26`;
  const webpack = `Error: react-stack-top-frame
    at Save (webpack-internal:///(app-pages-browser)/./src/Save.jsx:3:26)`;

  it('reads the file, not the compiled line, from React 19 stacks across Vite and webpack', () => {
    const stacks = [
      ['Vite in Chromium', chrome],
      ['Vite in Firefox', firefox],
      ['webpack', webpack],
    ] as const;
    for (const [label, stack] of stacks) {
      const fiber = { type: 'button', _debugOwner: null, _debugStack: { stack }, return: owner };
      expect(read({ __reactFiber$x1: fiber }), label).toEqual({
        framework: 'react',
        relativeFilePath: 'src/Save.jsx',
        componentStack: ['App'],
      });
    }
  });

  it('does not guess a file from bundled, post-bottom-frame, or non-stack strings', () => {
    const stacks = [
      'Error\n at Save (http://localhost:3000/_next/static/chunks/src_save.ts:1:2)',
      'Error\n at react_stack_bottom_frame (http://a.test/x.js:1:1)\n at Late (http://a.test/src/Late.tsx:1:1)',
      'not a stack',
    ];
    for (const stack of stacks) {
      const fiber = { type: 'button', _debugOwner: null, _debugStack: { stack }, return: owner };
      expect(read({ __reactFiber$x1: fiber }), stack).toEqual({
        framework: 'react',
        componentStack: ['App'],
      });
    }
  });

  it('ignores production React by default and reads opted-in prod hints with filtered props', () => {
    expect(read({ __reactFiber$x1: { type: 'button', return: owner } })).toBeUndefined();

    function a() {}
    function Bt() {}
    function helper() {}
    function SaveButton() {}
    const ForwardCard = { render: Object.assign(() => {}, { displayName: 'ActionCard' }) };

    const cardFiber = {
      type: ForwardCard,
      memoizedProps: { theme: 'dark', variant: 'ghost' },
      return: owner,
    };
    const saveFiber = {
      type: SaveButton,
      memoizedProps: {
        variant: 'primary',
        size: 'lg',
        disabled: true,
        open: false,
        onClick: () => {},
        authToken: 'secret',
        apiKey: ['sk', 'live', '1234567890abcdef12345678'].join('_'),
        label: 'not-allowlisted',
        status: ['sk', 'live', '1234567890abcdef12345678'].join('_'),
      },
      return: { type: helper, return: { type: Bt, return: cardFiber } },
    };
    const hostFiber = {
      type: 'button',
      memoizedProps: { className: 'btn' },
      return: { type: a, return: saveFiber },
    };

    const el = Object.assign(document.createElement('button'), { __reactFiber$prod: hostFiber });
    expect(readElementSource(el)).toBeNull();

    const rawProd = readElementSource(el, { allowProdReact: true });
    expect(sanitizeElementSource(rawProd)).toEqual({
      framework: 'react',
      componentStack: ['SaveButton', 'ActionCard', 'App'],
      propKeys: ['variant', 'size', 'disabled', 'open', 'onClick', 'label', 'status'],
      safeProps: {
        variant: 'primary',
        size: 'lg',
        disabled: true,
        open: false,
      },
    });
  });

  const card = { __name: 'Card', __file: '/Users/alice/shop/src/Card.vue' };
  const root = { name: 'App', __file: '/Users/alice/shop/src/App.vue' };
  it('reads Vue 3 and Vue 2 component chains and prefers Vue inspector exact location', () => {
    const vueCases: Array<[string, Record<string, unknown>]> = [
      ['3', { __vueParentComponent: { type: card, parent: { type: root, parent: null } } }],
      ['2', { __vue__: { $options: card, $parent: { $options: root } } }],
    ];
    for (const [version, props] of vueCases) {
      expect(read(props), `Vue ${version}`).toEqual({
        framework: 'vue',
        relativeFilePath: 'src/Card.vue',
        componentStack: ['Card', 'App'],
      });
    }

    const element = document.createElement('p');
    element.setAttribute('data-v-inspector', 'src/Card.vue:12:3');
    Object.assign(element, { __vueParentComponent: { type: card } });
    expect(readElementSource(element)).toMatchObject({ filePath: 'src/Card.vue', line: 12, column: 3 });
  });

  it('reads Svelte locations and terminates on circular fiber chains', () => {
    const meta = { loc: { file: 'src/Nav.svelte', line: 5, column: 0 } };
    expect(read({ __svelte_meta: meta })).toEqual({
      framework: 'svelte',
      relativeFilePath: 'src/Nav.svelte',
      line: 5,
      column: 1,
      componentStack: [],
    });

    const fiber: Record<string, unknown> = { type: Save, _debugOwner: null };
    fiber.return = fiber;
    expect(read({ __reactFiber$x1: fiber })?.componentStack).toHaveLength(10);
  });

  it('returns null for plain elements, minified-only prod React trees, and hostile getters', () => {
    expect(readElementSource(document.createElement('div'))).toBeNull();

    function a() {}
    function xy() {}
    const minifiedEl = Object.assign(document.createElement('div'), {
      __reactFiber$prod: { type: 'div', return: { type: a, return: { type: xy, return: null } } },
    });
    expect(readElementSource(minifiedEl, { allowProdReact: true })).toBeNull();

    const element = document.createElement('div');
    Object.defineProperty(element, '__svelte_meta', {
      get() {
        throw new Error('trap');
      },
    });
    expect(readElementSource(element)).toBeNull();
  });
});

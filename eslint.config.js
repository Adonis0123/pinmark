import path from 'node:path';
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

const coreRestrictedGlobals = [
  'window',
  'document',
  'navigator',
  'chrome',
  'HTMLElement',
  'OffscreenCanvas',
  'localStorage',
  'indexedDB',
  'fetch',
  'Request',
  'Response',
  'XMLHttpRequest',
  'Element',
  'Node',
  'DOMRect',
  'Event',
  'CustomEvent',
  'Image',
  'HTMLImageElement',
  'HTMLCanvasElement',
  'HTMLVideoElement',
  'MutationObserver',
  'ResizeObserver',
  'CSSStyleSheet',
  'ShadowRoot',
  'Range',
  'getComputedStyle',
];

const snapdomImportPattern = {
  regex: '^(?:@zumer/)?snapdom(?:/|$)',
  message: 'snapdom must be runtime-injected via options.snapdom, never imported statically.',
};

const HOVER_GUARD = '@media (hover: hover) and (pointer: fine)';

const PINMARK_THEME_TOKENS = [
  '--pinmark-accent',
  '--pinmark-accent-hover',
  '--pinmark-accent-press',
  '--pinmark-accent-idle',
  '--pinmark-accent-tint',
  '--pinmark-surface',
  '--pinmark-surface-subtle',
  '--pinmark-backdrop',
  '--pinmark-ink',
  '--pinmark-muted',
  '--pinmark-line',
  '--pinmark-hover',
  '--pinmark-press',
  '--pinmark-danger',
  '--pinmark-danger-bg',
  '--pinmark-warning-bg',
  '--pinmark-warning-ink',
  '--pinmark-shadow',
];

const COMPOSER_TOKENS = [
  '--composer-accent',
  '--composer-muted',
  '--composer-danger',
  '--composer-drop',
  '--pinmark-surface',
];

const TRAY_TOKENS = ['--pinmark-accent', '--pinmark-muted'];

/** Every selector list of `css`, with the at-rules around it, outermost first. */
function rulesOf(css) {
  const rules = [];
  const open = [];
  let text = '';
  for (const char of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (char === '{') {
      const prelude = text.trim();
      const within = open.filter((rule) => rule !== null);
      if (prelude.startsWith('@')) open.push(prelude);
      else {
        rules.push({ selector: prelude, within });
        open.push(null);
      }
      text = '';
    } else if (char === '}') {
      open.pop();
      text = '';
    } else if (char === ';') text = '';
    else text += char;
  }
  return rules;
}

function extractStaticString(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral') {
    return node.quasis.map((q) => q.value.cooked ?? q.value.raw).join('\n');
  }
  return null;
}

function unwrapTs(node) {
  let current = node;
  while (
    current &&
    (current.type === 'TSAsExpression' ||
      current.type === 'TSTypeAssertion' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSSatisfiesExpression')
  ) {
    current = current.expression;
  }
  return current;
}

function memberPropName(member) {
  if (!member.computed && member.property.type === 'Identifier') return member.property.name;
  if (member.computed && member.property.type === 'Literal' && typeof member.property.value === 'string') {
    return member.property.value;
  }
  return null;
}

function isGlobalIdentifier(node, names) {
  const unwrapped = unwrapTs(node);
  return unwrapped?.type === 'Identifier' && names.includes(unwrapped.name);
}

function isGlobalOrWindowMember(node, name) {
  const unwrapped = unwrapTs(node);
  if (unwrapped?.type === 'Identifier') return unwrapped.name === name;
  if (unwrapped?.type === 'MemberExpression') {
    return (
      isGlobalIdentifier(unwrapped.object, ['window', 'globalThis']) &&
      memberPropName(unwrapped) === name
    );
  }
  return false;
}

const PRIVATE_OR_COMPANY_PATTERNS = [
  {
    regex: /\/Users\/[a-zA-Z0-9._-]+\//,
    label: 'local macOS user path (/Users/<user>/)',
  },
  {
    regex: /[A-Za-z]:\\Users\\/i,
    label: 'local Windows user path (C:\\Users\\)',
  },
];

const pinmarkPlugin = {
  rules: {
    'css-hover-and-tokens': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        const base = path.basename(context.filename);
        const expectedExport =
          base === 'styles.ts'
            ? 'CSS'
            : base === 'composer-styles.ts'
              ? 'COMPOSER_CSS'
              : base === 'tray-styles.ts'
                ? 'TRAY_CSS'
                : null;
        const seen = new Set();

        const checkTokens = (node, css, tokens) => {
          for (const token of tokens) {
            if (!css.includes(`var(${token},`)) {
              context.report({
                node,
                message: `Missing required theme token binding "var(${token}, ...)" in ${base}.`,
              });
            }
          }
        };

        return {
          ExportNamedDeclaration(node) {
            const decl = node.declaration;
            if (!decl || decl.type !== 'VariableDeclaration') return;
            for (const declarator of decl.declarations) {
              if (declarator.id.type !== 'Identifier') continue;
              const name = declarator.id.name;
              const css = extractStaticString(declarator.init);
              if (css === null) continue;
              if (name !== 'CSS' && !name.endsWith('_CSS')) continue;

              seen.add(name);
              const rules = rulesOf(css);
              const hovering = rules.filter(({ selector }) => selector.includes(':hover'));
              if ((name === 'CSS' || name === 'COMPOSER_CSS' || name === 'TRAY_CSS') && hovering.length === 0) {
                context.report({
                  node: declarator.init,
                  message: `${name} in ${base} must define at least one :hover rule guarded by ${HOVER_GUARD}.`,
                });
              }
              const unguarded = hovering.filter(({ within }) => !within.includes(HOVER_GUARD));
              if (unguarded.length > 0) {
                context.report({
                  node: declarator.init,
                  message: `Every :hover rule must be nested inside "${HOVER_GUARD}"; unguarded: ${unguarded.map((r) => r.selector).join(', ')}.`,
                });
              }

              if (name === 'CSS') {
                const outside = rules.filter(({ within }) => within.length === 0).map(({ selector }) => selector);
                for (const required of [
                  '.pin:focus-visible:not([data-selected]) .pin-note',
                  '.menu-item:focus-visible',
                ]) {
                  if (!outside.includes(required)) {
                    context.report({
                      node: declarator.init,
                      message: `Keyboard focus rule "${required}" must remain outside media queries in styles.ts.`,
                    });
                  }
                }
                const selectors = rules.map(({ selector }) => selector);
                for (const hostSel of [':host', ':host([data-theme="dark"])']) {
                  if (!selectors.includes(hostSel)) {
                    context.report({
                      node: declarator.init,
                      message: `styles.ts must define "${hostSel}" theme bindings.`,
                    });
                  }
                }
                checkTokens(declarator.init, css, PINMARK_THEME_TOKENS);
              } else if (name === 'COMPOSER_CSS') {
                checkTokens(declarator.init, css, COMPOSER_TOKENS);
              } else if (name === 'TRAY_CSS') {
                checkTokens(declarator.init, css, TRAY_TOKENS);
              }
            }
          },
          'Program:exit'(program) {
            if (expectedExport && !seen.has(expectedExport)) {
              context.report({
                node: program,
                message: `Expected exported CSS string "${expectedExport}" in ${base}.`,
              });
            }
          },
        };
      },
    },

    'no-closed-shadow-or-global-patch': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        const reportGlobalPatch = (node, target) => {
          context.report({
            node,
            message: `Do not monkey-patch global "${target}" outside packages/browser/src/diagnostics/buffers.ts.`,
          });
        };

        return {
          CallExpression(node) {
            const callee = unwrapTs(node.callee);
            if (callee?.type === 'MemberExpression') {
              const prop = memberPropName(callee);
              if (prop === 'attachShadow') {
                const init = unwrapTs(node.arguments[0]);
                if (init?.type === 'ObjectExpression') {
                  for (const entry of init.properties) {
                    if (entry.type !== 'Property') continue;
                    const key =
                      !entry.computed && entry.key.type === 'Identifier'
                        ? entry.key.name
                        : entry.key.type === 'Literal'
                          ? String(entry.key.value)
                          : null;
                    if (key !== 'mode') continue;
                    const mode = extractStaticString(unwrapTs(entry.value));
                    if (mode === 'closed') {
                      context.report({
                        node: entry,
                        message:
                          "Shadow DOM must use { mode: 'open' } so deepActiveElement and focus-trap can traverse it.",
                      });
                    }
                  }
                }
              } else if (
                prop === 'defineProperty' &&
                isGlobalIdentifier(callee.object, ['Object']) &&
                node.arguments.length >= 2
              ) {
                const target = unwrapTs(node.arguments[0]);
                const key = extractStaticString(unwrapTs(node.arguments[1]));
                if (isGlobalIdentifier(target, ['window', 'globalThis']) && key === 'fetch') {
                  reportGlobalPatch(node, `${target.name}.fetch`);
                } else if (isGlobalOrWindowMember(target, 'console') && (key === 'error' || key === 'warn')) {
                  reportGlobalPatch(node, `console.${key}`);
                } else if (
                  target?.type === 'MemberExpression' &&
                  memberPropName(target) === 'prototype' &&
                  isGlobalOrWindowMember(target.object, 'XMLHttpRequest')
                ) {
                  reportGlobalPatch(node, `XMLHttpRequest.prototype.${key ?? '*'}`);
                }
              }
            }
          },

          AssignmentExpression(node) {
            const left = unwrapTs(node.left);
            if (left?.type !== 'MemberExpression') return;
            const prop = memberPropName(left);
            if (!prop) return;
            const obj = unwrapTs(left.object);
            if (isGlobalIdentifier(obj, ['window', 'globalThis']) && prop === 'fetch') {
              reportGlobalPatch(node, `${obj.name}.fetch`);
            } else if (isGlobalOrWindowMember(obj, 'console') && (prop === 'error' || prop === 'warn')) {
              reportGlobalPatch(node, `console.${prop}`);
            } else if (
              obj?.type === 'MemberExpression' &&
              memberPropName(obj) === 'prototype' &&
              isGlobalOrWindowMember(obj.object, 'XMLHttpRequest')
            ) {
              reportGlobalPatch(node, `XMLHttpRequest.prototype.${prop}`);
            }
          },
        };
      },
    },

    'no-private-or-company-terms': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        const inspect = (node, text) => {
          for (const { regex, label } of PRIVATE_OR_COMPANY_PATTERNS) {
            const match = regex.exec(text);
            if (match) {
              context.report({
                node,
                message: `Disallowed ${label} ("${match[0]}") in public source.`,
              });
              return;
            }
          }
        };

        return {
          Literal(node) {
            if (typeof node.value === 'string') inspect(node, node.value);
          },
          TemplateElement(node) {
            inspect(node, node.value.raw);
          },
          'Program:exit'() {
            for (const comment of context.sourceCode.getAllComments()) {
              inspect(comment, comment.value);
            }
          },
        };
      },
    },
  },
};

export default defineConfig([
  globalIgnores(['**/dist/**', '**/build/**', '**/coverage/**']),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  // E7: never import snapdom statically anywhere in the repo.
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.mjs'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [snapdomImportPattern] }],
    },
  },
  // E1 + SL-4: @ua/core stays host-free and dependency-free.
  {
    files: ['packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...coreRestrictedGlobals.map((name) => ({
          name,
          message:
            '@ua/core must stay host-free; put browser/network APIs in @ua/browser or @ua/plugins-builtin.',
        })),
      ],
    },
  },
  {
    files: ['packages/core/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            snapdomImportPattern,
            {
              regex: '^[^.]',
              message: '@ua/core has zero runtime dependencies; import relative files only.',
            },
          ],
        },
      ],
    },
  },
  // E1 + SL-4: workspace package dependency DAG.
  {
    files: ['packages/browser/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            snapdomImportPattern,
            {
              regex: '^@ua/(?:ui|plugins-builtin|sdk)(?:/|$)',
              message:
                '@ua/browser may only depend on @ua/core; do not import @ua/ui, @ua/plugins-builtin, or @ua/sdk.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/ui/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            snapdomImportPattern,
            {
              regex: '^@ua/(?:browser|plugins-builtin|sdk)(?:/|$)',
              message:
                '@ua/ui may only depend on @ua/core; do not import @ua/browser, @ua/plugins-builtin, or @ua/sdk.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/plugins-builtin/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            snapdomImportPattern,
            {
              regex: '^@ua/(?:ui|sdk)(?:/|$)',
              message: '@ua/plugins-builtin may not import @ua/ui or @ua/sdk.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/sdk/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            snapdomImportPattern,
            {
              regex: '^@ua/browser(?:/|$)',
              message:
                '@ua/sdk must go through @ua/plugins-builtin rather than importing @ua/browser directly.',
            },
          ],
        },
      ],
    },
  },
  // SL-4 custom rules.
  {
    files: ['packages/ui/src/*styles.ts'],
    plugins: { pinmark: pinmarkPlugin },
    rules: {
      'pinmark/css-hover-and-tokens': 'error',
    },
  },
  {
    files: ['packages/{browser,ui,plugins-builtin,sdk}/src/**/*.ts'],
    ignores: ['**/*.test.ts', 'packages/browser/src/diagnostics/buffers.ts'],
    plugins: { pinmark: pinmarkPlugin },
    rules: {
      'pinmark/no-closed-shadow-or-global-patch': 'error',
    },
  },
  {
    files: ['packages/*/src/**/*.ts', 'apps/demo/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    plugins: { pinmark: pinmarkPlugin },
    rules: {
      'pinmark/no-private-or-company-terms': 'error',
    },
  },
  // E6: privacy/sensitive predicates inspect markup only, never .value.
  {
    files: [
      'packages/browser/src/dom/privacy-predicates.ts',
      'packages/browser/src/dom/sensitive.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'MemberExpression[property.name="value"]',
          message: 'Privacy/sensitive field detection must inspect markup only and never read .value.',
        },
        {
          selector: 'MemberExpression[computed=true][property.value="value"]',
          message: 'Privacy/sensitive field detection must inspect markup only and never read .value.',
        },
      ],
    },
  },
  // E7: snapdom capture must never allocate WebGL contexts.
  {
    files: ['packages/browser/src/capture/snapdom.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'CallExpression[callee.property.name="getContext"][arguments.0.value=/^(?:experimental-)?webgl2?$/i]',
          message:
            'snapdom capture must detect WebGL via DOM metadata and never allocate a WebGL context via getContext().',
        },
        {
          selector:
            'CallExpression[callee.property.name="getContext"][arguments.0.type="TemplateLiteral"][arguments.0.quasis.0.value.cooked=/^(?:experimental-)?webgl2?$/i]',
          message:
            'snapdom capture must detect WebGL via DOM metadata and never allocate a WebGL context via getContext().',
        },
      ],
    },
  },
]);

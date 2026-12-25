import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

// This file is not named after the READMEs: npm packs every `readme.*` of a package, tests included.
const fromRoot = (file: string) => fileURLToPath(new URL(`../../${file}`, import.meta.url));

/** Every README that shows the two quick starts. The one of `packages/sdk` is the page on npm. */
const READMES = ['README.md', 'README.zh-CN.md', 'packages/sdk/README.md'];

/** The first fenced block of `language` in `file`. */
function firstFence(file: string, language: string): string {
  const text = readFileSync(fromRoot(file), 'utf8');
  const found = new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\`$`, 'm').exec(text);
  if (!found) throw new Error(`${file} has no \`\`\`${language} block`);
  return found[1]!;
}

/**
 * Checks `code` as a file inside this package, so `@adonis0123/pinmark` resolves through the
 * `exports` of its manifest to the built types, as it does for someone who installed it.
 */
function check(code: string): { errors: string[]; nonNull: number } {
  if (!existsSync(fromRoot('packages/pinmark/dist/index.d.ts'))) {
    throw new Error('packages/pinmark/dist is missing. Run `pnpm build` first.');
  }
  const name = fromRoot('packages/pinmark/readme-snippet.ts');
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile } = host;
  host.fileExists = (file) => file === name || fileExists(file);
  host.readFile = (file) => (file === name ? code : readFile(file));
  const program = ts.createProgram([name], options, host);
  const errors = ts
    .getPreEmitDiagnostics(program)
    .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'));
  let nonNull = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isNonNullExpression(node)) nonNull += 1;
    ts.forEachChild(node, visit);
  };
  visit(program.getSourceFile(name)!);
  return { errors, nonNull };
}

type Stub = { selector: string; onclick: (() => unknown) | null; listeners: Array<() => unknown> };

/** Runs the inline script of an HTML snippet against a page that hands out stubs. */
function load(html: string) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (script === undefined) throw new Error('The snippet has no inline script');
  const stubs = new Map<string, Stub & { addEventListener(type: string, run: () => unknown): void }>();
  const querySelector = (selector: string) => {
    const made = stubs.get(selector) ?? {
      selector,
      onclick: null,
      listeners: [],
      addEventListener(type: string, run: () => unknown) {
        if (type === 'click') this.listeners.push(run);
      },
    };
    stubs.set(selector, made);
    return made;
  };
  const annotate = vi.fn();
  new Function('document', 'Pinmark', script)({ querySelector }, { annotate });
  const click = () => {
    for (const { onclick, listeners } of stubs.values()) for (const run of [onclick, ...listeners]) run?.();
  };
  return { annotate, click };
}

describe('the quick start of the READMEs', () => {
  it.each(READMES)('%s: the TypeScript one compiles under strict without a non-null "!"', (file) => {
    const code = firstFence(file, 'ts');
    expect(code).toContain("from '@adonis0123/pinmark'");
    expect(check(code)).toEqual({ errors: [], nonNull: 0 });
  }, 30_000);

  it.each(READMES)('%s: the line that picks the image editing prompt compiles too', (file) => {
    const line = /`(annotate\(photo, \{ outputs: [^`]+\))`/.exec(readFileSync(fromRoot(file), 'utf8'))?.[1];
    expect(line).toContain("send: 'image-edit-prompt'");
    const code = `import { annotate } from '@adonis0123/pinmark';\ndeclare const photo: HTMLImageElement;\n${line};\n`;
    expect(check(code).errors).toEqual([]);
  }, 30_000);

  it('would notice a snippet that stops compiling', () => {
    const broken = "import { annotate } from '@adonis0123/pinmark';\nannotate(document.querySelector('img'));\n";
    expect(check(broken).errors).toHaveLength(1);
  }, 30_000);

  it.each(READMES)('%s: the one without a build step opens on a click, not when the page loads', (file) => {
    const html = firstFence(file, 'html');
    const { annotate, click } = load(html);
    expect(annotate).not.toHaveBeenCalled();
    click();
    expect(annotate).toHaveBeenCalledTimes(1);
    expect(annotate.mock.calls[0]![0]).toMatchObject({ selector: expect.any(String) });
    // The snippet is a whole page: it brings the picture, the button and the script it needs.
    expect(html).toContain('<script src="pinmark.global.js"></script>');
    expect(html).toMatch(/<img\b/);
    expect(html).toMatch(/<button\b/);
  });
});

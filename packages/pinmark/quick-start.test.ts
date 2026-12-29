import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

// This file is not named after the READMEs: npm packs every `readme.*` of a package, tests included.
const fromRoot = (file: string) => fileURLToPath(new URL(`../../${file}`, import.meta.url));

/** Every README that shows the quick starts. The one of `packages/sdk` is the page on npm. */
const READMES = ['README.md', 'README.zh-CN.md', 'packages/sdk/README.md'];

/** Every fenced block of `language` in `file`, in order. */
function fencesOf(file: string, language: string): string[] {
  const text = readFileSync(fromRoot(file), 'utf8');
  const found: string[] = [];
  const regex = new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\`$`, 'gm');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    found.push(match[1]!);
  }
  return found;
}

/**
 * Adds minimal typed ambient context ONLY for documentation fragments that intentionally omit
 * imports or placeholder variables (`photo`, `onSend`, `myCapture`, `myOutput`, `myCompositor`).
 */
function prepareSnippet(code: string): string {
  const lines: string[] = [];
  const hasImport = /^\s*import\b/m.test(code);
  if (!hasImport) {
    lines.push(
      "import { annotate, createAnnotator, type CreateAnnotatorOptions } from '@adonis0123/pinmark';",
    );
    lines.push('declare const photo: HTMLImageElement;');
    lines.push("declare const onSend: NonNullable<CreateAnnotatorOptions['onSend']>;");
  } else if (code.includes("'@adonis0123/pinmark/custom'") && /\bmy(?:Capture|Output|Compositor)\b/.test(code)) {
    lines.push(
      "import type { CapturePlugin, ImageCompositor, OutputPlugin } from '@adonis0123/pinmark/custom';",
    );
    lines.push('declare const myCapture: CapturePlugin;');
    lines.push('declare const myOutput: OutputPlugin;');
    lines.push('declare const myCompositor: ImageCompositor;');
  }
  return lines.length === 0 ? code : `${lines.join('\n')}\n${code}`;
}

/**
 * Typechecks a batch of virtual files inside `packages/pinmark/`, resolving `@adonis0123/pinmark`
 * through its manifest `exports` to the built `.d.ts` files.
 */
function checkSnippets(
  snippets: ReadonlyArray<{ label: string; code: string }>,
): Array<{ label: string; errors: string[]; nonNull: number }> {
  if (!existsSync(fromRoot('packages/pinmark/dist/index.d.ts'))) {
    throw new Error('packages/pinmark/dist is missing. Run `pnpm build` first.');
  }
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
    types: [],
  };
  const files = new Map<string, string>();
  const ordered = snippets.map((entry, idx) => {
    const fileName = fromRoot(`packages/pinmark/__readme-snippet-${idx}.ts`);
    files.set(fileName, entry.code);
    return { ...entry, fileName };
  });
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile } = host;
  host.fileExists = (file) => files.has(file) || fileExists(file);
  host.readFile = (file) => files.get(file) ?? readFile(file);
  const program = ts.createProgram([...files.keys()], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);

  return ordered.map(({ label, fileName }) => {
    const errors = diagnostics
      .filter((d) => d.file?.fileName === fileName)
      .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'));
    let nonNull = 0;
    const visit = (node: ts.Node): void => {
      if (ts.isNonNullExpression(node)) nonNull += 1;
      ts.forEachChild(node, visit);
    };
    const sf = program.getSourceFile(fileName);
    if (sf) visit(sf);
    return { label, errors, nonNull };
  });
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
  it('compiles every TypeScript fence across all READMEs under strict mode (with negative canary)', () => {
    const positive: Array<{ label: string; code: string; enforceNoNonNull: boolean }> = [];

    for (const file of READMES) {
      const tsFences = fencesOf(file, 'ts');
      expect(tsFences.length, `${file} should have at least one ts fence`).toBeGreaterThan(0);
      expect(tsFences[0], `${file} first ts fence must import @adonis0123/pinmark`).toContain(
        "from '@adonis0123/pinmark'",
      );

      for (const [index, fence] of tsFences.entries()) {
        const isFirst = index === 0;
        positive.push({
          label: `${file} ts fence #${index + 1}`,
          code: isFirst ? fence : prepareSnippet(fence),
          enforceNoNonNull: isFirst,
        });
      }

      const inline = /`(annotate\(photo, \{ outputs: [^`]+\))`/.exec(
        readFileSync(fromRoot(file), 'utf8'),
      )?.[1];
      expect(inline, `${file} inline image-edit-prompt snippet missing`).toContain(
        "send: 'image-edit-prompt'",
      );
      positive.push({
        label: `${file} inline image-edit-prompt`,
        code: `import { annotate } from '@adonis0123/pinmark';\ndeclare const photo: HTMLImageElement;\n${inline};\n`,
        enforceNoNonNull: true,
      });
    }

    const results = checkSnippets(positive);
    for (const [idx, result] of results.entries()) {
      expect(result.errors, `${result.label} failed typechecking`).toEqual([]);
      if (positive[idx]!.enforceNoNonNull) {
        expect(result.nonNull, `${result.label} should not use non-null "!"`).toBe(0);
      }
    }

    // Negative canary: proves the compiler check catches broken calls.
    const broken =
      "import { annotate } from '@adonis0123/pinmark';\nannotate(document.querySelector('img'));\n";
    const [canary] = checkSnippets([{ label: 'negative-canary', code: broken }]);
    expect(canary!.errors).toHaveLength(1);
  }, 30_000);

  it('opens the no-build HTML quick start on click across all READMEs', () => {
    for (const file of READMES) {
      const [html] = fencesOf(file, 'html');
      expect(html, `${file} missing html fence`).toBeTruthy();
      const { annotate, click } = load(html!);
      expect(annotate, `${file}: must not open on page load`).not.toHaveBeenCalled();
      click();
      expect(annotate, `${file}: must open on button click`).toHaveBeenCalledTimes(1);
      expect(annotate.mock.calls[0]![0]).toMatchObject({ selector: expect.any(String) });
      expect(html, `${file}: must load pinmark.global.js`).toContain(
        '<script src="pinmark.global.js"></script>',
      );
      expect(html, `${file}: must include an <img>`).toMatch(/<img\b/);
      expect(html, `${file}: must include a <button>`).toMatch(/<button\b/);
    }
  });
});

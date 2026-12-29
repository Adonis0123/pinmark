import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PLUGIN_CATALOG } from '../plugins-builtin/src/registry.js';
import manifest from './package.json' with { type: 'json' };

const fromRoot = (file: string) => fileURLToPath(new URL(`../../${file}`, import.meta.url));

/** Parses headings (`## `) and fenced code block languages outside nested fence bodies. */
function parseMarkdownStructure(text: string): {
  h2Headings: string[];
  fenceLanguages: string[];
  proseOnly: string;
} {
  const h2Headings: string[] = [];
  const fenceLanguages: string[] = [];
  const proseLines: string[] = [];
  let inFence = false;

  for (const line of text.split(/\r?\n/)) {
    const fence = /^```([a-zA-Z0-9_-]*)\s*$/.exec(line);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceLanguages.push(fence[1] ?? '');
      } else {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;
    proseLines.push(line);
    if (/^##\s+/.test(line)) h2Headings.push(line);
  }

  return { h2Headings, fenceLanguages, proseOnly: proseLines.join('\n') };
}

/** Extracts all relative local file links (ignoring external URLs and in-page #anchors). */
function relativeLinksOf(proseOnly: string): string[] {
  const withoutInlineCode = proseOnly.replace(/`[^`]*`/g, '');
  const links: string[] = [];
  const regex = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(withoutInlineCode)) !== null) {
    const target = match[1]!;
    if (/^(?:https?:|mailto:|#)/i.test(target)) continue;
    const clean = target.split(/[?#]/, 1)[0]!;
    if (clean) links.push(clean);
  }
  return links;
}

describe('documentation contracts (E4 & E5)', () => {
  it('keeps README.md and README.zh-CN.md in structural parity and all local markdown links valid', () => {
    const enText = readFileSync(fromRoot('README.md'), 'utf8');
    const zhText = readFileSync(fromRoot('README.zh-CN.md'), 'utf8');

    expect(enText, 'README.md must link to README.zh-CN.md').toContain('](README.zh-CN.md)');
    expect(zhText, 'README.zh-CN.md must link to README.md').toContain('](README.md)');

    const en = parseMarkdownStructure(enText);
    const zh = parseMarkdownStructure(zhText);

    expect(zh.h2Headings.length, 'README.zh-CN.md ## heading count must match README.md').toBe(
      en.h2Headings.length,
    );
    expect(zh.fenceLanguages, 'README.zh-CN.md code fences must match README.md').toEqual(
      en.fenceLanguages,
    );

    for (const relDoc of ['README.md', 'README.zh-CN.md', 'packages/sdk/README.md']) {
      const absDoc = fromRoot(relDoc);
      const { proseOnly } = parseMarkdownStructure(readFileSync(absDoc, 'utf8'));
      for (const link of relativeLinksOf(proseOnly)) {
        const resolved = path.resolve(path.dirname(absDoc), link);
        expect(existsSync(resolved), `${relDoc} has broken relative link "${link}"`).toBe(true);
      }
    }
  });

  it('keeps SDK Built-in plugins table synced with PLUGIN_CATALOG and CDN URLs synced with package version', () => {
    const sdkReadme = readFileSync(fromRoot('packages/sdk/README.md'), 'utf8');
    const section = /^## Built-in plugins\b[\s\S]*?(?=\n## |$(?![\s\S]))/m.exec(sdkReadme)?.[0];
    expect(section, 'packages/sdk/README.md missing "## Built-in plugins" section').toBeTruthy();

    const docPlugins = new Map<string, boolean>();
    const rowRegex = /^\|\s*`([^`]+)`\s*\|[^|]*\|\s*([^|]+?)\s*\|/gm;
    let match: RegExpExecArray | null;
    while ((match = rowRegex.exec(section!)) !== null) {
      const id = match[1]!;
      const defaultCol = match[2]!.trim().toLowerCase();
      expect(docPlugins.has(id), `duplicate plugin "${id}" in packages/sdk/README.md`).toBe(false);
      if (/^on\b/.test(defaultCol)) docPlugins.set(id, true);
      else if (/^off\b/.test(defaultCol)) docPlugins.set(id, false);
      else throw new Error(`Unrecognized Default column "${defaultCol}" for plugin "${id}"`);
    }

    const catalogPlugins = new Map<string, boolean>();
    for (const entry of PLUGIN_CATALOG) {
      if (entry.status === 'ready' && entry.supports.includes('sdk') && !entry.required) {
        catalogPlugins.set(entry.id, entry.defaultEnabled);
      }
    }

    expect([...docPlugins.keys()].sort()).toEqual([...catalogPlugins.keys()].sort());
    for (const [id, defaultEnabled] of catalogPlugins) {
      expect(docPlugins.get(id), `default on/off mismatch in packages/sdk/README.md for "${id}"`).toBe(
        defaultEnabled,
      );
    }

    // E5: every @adonis0123/pinmark@<ver> CDN URL matches packages/pinmark/package.json version.
    for (const relDoc of ['README.md', 'README.zh-CN.md', 'packages/sdk/README.md']) {
      const text = readFileSync(fromRoot(relDoc), 'utf8');
      const versions = [...text.matchAll(/@adonis0123\/pinmark@([^\s/`"'<>)]+)/g)].map(
        (m) => m[1]!,
      );
      expect(versions.length, `${relDoc} must include at least one pinned CDN URL`).toBeGreaterThan(
        0,
      );
      for (const version of versions) {
        expect(version, `${relDoc} CDN version "${version}" != ${manifest.version}`).toBe(
          manifest.version,
        );
      }
    }
  });
});

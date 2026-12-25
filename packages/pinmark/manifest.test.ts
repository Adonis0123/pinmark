import { describe, expect, it } from 'vitest';
import manifest from './package.json' with { type: 'json' };

/** Every file that a subpath of `exports` leads to, under any condition. */
function targets(entry: unknown): string[] {
  if (typeof entry === 'string') return [entry];
  return entry && typeof entry === 'object' ? Object.values(entry).flatMap(targets) : [];
}

describe('the file for a <script> tag', () => {
  // Imported, it defines nothing: a module keeps `var Pinmark` to itself and the file exports nothing.
  it('cannot be imported through a subpath of the package', () => {
    expect(targets(manifest.exports)).not.toContain(manifest.unpkg);
    expect(Object.keys(manifest.exports)).toEqual(['.', './custom', './package.json']);
  });
});

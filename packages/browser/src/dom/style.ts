/** Rules about computed values. A value that cannot be judged counts as visible. */

type Css = CSSStyleDeclaration;

/** `transparent` and colours with an alpha of zero, in any notation Chrome computes. */
export const isTransparent = (color: string): boolean =>
  color === 'transparent' || /^rgba\(.*,\s*0\)$|\/\s*0%?\s*\)$/.test(color);

export const isFilteredOut = (css: Css): boolean => /\bopacity\(0%?\)/.test(css.getPropertyValue('filter'));

/** Only shapes that are empty whatever the size of the box. */
export function isEmptyClipPath(css: Css): boolean {
  const [, shape, args = ''] = /^(inset|circle|polygon)\((.*?)\)/.exec(css.getPropertyValue('clip-path')) ?? [];
  if (shape === 'circle') return /^0(?:px|%)?(?:\s|$)/.test(args);
  if (shape === 'polygon') return new Set(args.split(',').map((p) => p.trim())).size === 1;
  if (shape !== 'inset') return false;
  const sides = args.split(' round ')[0]!.trim().split(/\s+/);
  const share = (value: string) => (/^[\d.]+%$/.test(value) ? Number.parseFloat(value) : 0);
  const [top = 0, right = top, bottom = top, left = right] = sides.map(share);
  return top + bottom >= 100 || left + right >= 100;
}

/** The old `clip` property works on positioned elements only. */
export function isEmptyClip(css: Css): boolean {
  if (css.position !== 'absolute' && css.position !== 'fixed') return false;
  const args = /^rect\((.*)\)$/.exec(css.getPropertyValue('clip'))?.[1];
  if (args === undefined) return false;
  const [top, right, bottom, left] = args.split(/[\s,]+/).map(Number.parseFloat);
  return bottom! <= top! || right! <= left!;
}

/** Scaled to nothing in at least one direction. */
export function isCollapsed(css: Css): boolean {
  const scale = css.getPropertyValue('scale');
  if (scale !== '' && scale !== 'none' && scale.split(/\s+/).slice(0, 2).some((s) => Number(s) === 0)) {
    return true;
  }
  const [, is3d, args = ''] = /^matrix(3d)?\((.*)\)$/.exec(css.getPropertyValue('transform')) ?? [];
  const m = args.split(',').map(Number);
  const isZero = (...cells: number[]) => cells.every((i) => m[i] === 0);
  if (is3d) return isZero(0, 1, 2) || isZero(4, 5, 6);
  return m.length === 6 && m[0]! * m[3]! - m[1]! * m[2]! === 0;
}

/** The background shows through the letters, also through those of descendants. */
export const isTextWindow = (css: Css): boolean =>
  css.getPropertyValue('background-clip').includes('text');

/** Text without size or colour. `isWindow`: the element or an ancestor is a text window. */
export function isGlyphless(css: Css, isWindow: () => boolean): boolean {
  if (Number.parseFloat(css.fontSize) === 0) return true;
  const get = (name: string) => css.getPropertyValue(name);
  if (!isTransparent(get('-webkit-text-fill-color') || css.color)) return false;
  const hasShadow = css.textShadow !== '' && css.textShadow !== 'none';
  const hasStroke = Number.parseFloat(get('-webkit-text-stroke-width')) > 0;
  return !hasShadow && !hasStroke && !isWindow();
}

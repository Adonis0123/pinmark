import { GeometryError } from './errors.js';

/** `free` is content box size minus rendered size on that axis; it is negative when cropped. */
type AxisOffset = { pct: number; px: number };

const X_WORDS = ['left', 'right'];
const Y_WORDS = ['top', 'bottom'];
const WORD_PCT: Record<string, number> = { left: 0, top: 0, center: 50, right: 100, bottom: 100 };
const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
const LENGTH = new RegExp(`^(${NUMBER})(px|%)?$`);
const CALC_TERM = new RegExp(String.raw`^\s*(${NUMBER})(px|%)\s*`);

function unsupported(input: string, why: string): GeometryError {
  return new GeometryError(`Unsupported object-position "${input}": ${why}`);
}

function parseLength(token: string, input: string): AxisOffset {
  const m = LENGTH.exec(token);
  if (m) {
    const n = Number(m[1]);
    if (m[2] === '%') return { pct: n, px: 0 };
    if (m[2] === 'px' || n === 0) return { pct: 0, px: n };
    throw unsupported(input, `"${token}" needs a unit`);
  }
  if (token.startsWith('calc(') && token.endsWith(')')) return parseCalc(token, input);
  throw unsupported(input, `"${token}" is not a keyword, px or % value`);
}

/**
 * Only sums of px and % terms. Computed styles serialize `right 10px` as `calc(100% - 10px)`, so
 * this form must work even if authors never write it.
 */
function parseCalc(token: string, input: string): AxisOffset {
  let rest = token.slice('calc('.length, -1);
  const sum: AxisOffset = { pct: 0, px: 0 };
  let sign = 1;
  for (;;) {
    const m = CALC_TERM.exec(rest);
    if (!m) throw unsupported(input, 'calc() may only add or subtract px and % values');
    sum[m[2] === '%' ? 'pct' : 'px'] += sign * Number(m[1]);
    rest = rest.slice(m[0].length);
    if (rest === '') return sum;
    const op = /^([+-])\s/.exec(rest);
    if (!op) throw unsupported(input, 'calc() may only add or subtract px and % values');
    sign = op[1] === '-' ? -1 : 1;
    rest = rest.slice(1);
  }
}

function wordOrLength(token: string, input: string): AxisOffset {
  const pct = WORD_PCT[token];
  return pct === undefined ? parseLength(token, input) : { pct, px: 0 };
}

function edgeOffset(edge: string, length: string, input: string): AxisOffset {
  const o = parseLength(length, input);
  return edge === 'right' || edge === 'bottom' ? { pct: 100 - o.pct, px: -o.px } : o;
}

/** Parses the 1, 2 and 4 value forms. The 3 value form is not valid CSS for this property. */
export function parseObjectPosition(input: string): { x: AxisOffset; y: AxisOffset } {
  const tokens = input.trim().toLowerCase().match(/calc\([^()]*\)|[^\s]+/g) ?? [];
  const [a, b, c, d] = tokens;

  if (tokens.length === 1 && a !== undefined) {
    const only = wordOrLength(a, input);
    const center = { pct: 50, px: 0 };
    return Y_WORDS.includes(a) ? { x: center, y: only } : { x: only, y: center };
  }

  if (tokens.length === 2 && a !== undefined && b !== undefined) {
    const swapped = Y_WORDS.includes(a) || X_WORDS.includes(b);
    if (!swapped) return { x: wordOrLength(a, input), y: wordOrLength(b, input) };
    const bothWords = a in WORD_PCT && b in WORD_PCT;
    if (!bothWords || X_WORDS.includes(a) || Y_WORDS.includes(b)) {
      throw unsupported(input, 'the horizontal value must come first');
    }
    return { x: wordOrLength(b, input), y: wordOrLength(a, input) };
  }

  if (
    tokens.length === 4 &&
    a !== undefined &&
    b !== undefined &&
    c !== undefined &&
    d !== undefined
  ) {
    if (X_WORDS.includes(a) && Y_WORDS.includes(c)) {
      return { x: edgeOffset(a, b, input), y: edgeOffset(c, d, input) };
    }
    if (Y_WORDS.includes(a) && X_WORDS.includes(c)) {
      return { x: edgeOffset(c, d, input), y: edgeOffset(a, b, input) };
    }
    throw unsupported(input, 'four values need one horizontal and one vertical edge keyword');
  }

  throw unsupported(input, `expected 1, 2 or 4 values, got ${tokens.length}`);
}

import { isVerified } from './attachments.js';
import { RedactionError } from './errors.js';
import { fenceJson } from './fence.js';
import { formatItemLine } from './format.js';
import type { AnnotationSession, ImageAsset, OutputAttachment, OutputPayload } from './types.js';
import { isBlob, isPlainObject } from './validate.js';

export const REDACTED = 'REDACTED';
export const MAX_TEXT_SNIPPET = 120;
const MAX_DEPTH = 32;

export type RedactionRules = {
  /** Query parameters whose values are kept. Everything else becomes `REDACTED`. */
  keepQueryParams: readonly string[];
  keepHash: boolean;
  /** Capped at 120. */
  maxTextSnippet: number;
  /** Absolute repository roots to strip from source paths before the built-in heuristics. */
  repoRoots: readonly string[];
  /** Object keys whose values are dropped, in addition to the built-in list. */
  sensitiveKeys: readonly string[];
  /** Runs in addition to the built-in token, id and email checks. Gets the decoded segment. */
  isSensitivePathSegment?: (segment: string) => boolean;
};

export const DEFAULT_REDACTION_RULES: Readonly<RedactionRules> = Object.freeze({
  keepQueryParams: [],
  keepHash: false,
  maxTextSnippet: MAX_TEXT_SNIPPET,
  repoRoots: [],
  sensitiveKeys: [],
});

export type RedactionPolicy = {
  /**
   * Required so that nobody forgets it: true when any frame has `redactionMasks`. Every image in
   * the payload must then pass `isRedactedImage`, and links to the original image are removed.
   */
  hasRedactionMasks: boolean;
  /** Normally `RedactionLedger.has`. Without it no image counts as redrawn. */
  isRedactedImage?: (blob: Blob) => boolean;
  /**
   * Reference images the user supplied, from `verifyAttachments`; any other list is refused. The
   * second ledger: masks do not apply to these, because they are not pictures of the page. An entry is
   * found by `assetId`, and the entry itself is sent, so an image that merely claims a known id
   * never leaves. Everything else still needs `isRedactedImage`.
   */
  attachments?: readonly OutputAttachment[];
  rules?: Partial<RedactionRules>;
  /**
   * Lets user comments through unchanged where they appear in the `formatItemLine` form or as a
   * `comment` value. Without it comments are scanned like any other text.
   */
  session?: Pick<AnnotationSession, 'id' | 'items'>;
};

export type RedactionLedger = {
  mark(blob: Blob): void;
  has(blob: Blob): boolean;
};

/**
 * Records which blobs came out of the compositor with masks applied.
 *
 * IDENTITY-BASED: compose and deliver in the same JS context, within one `prepareOutput` call.
 * A blob that was cloned, sliced, stored or sent to another process is a different object and is
 * blocked. Move the original image instead and compose again where it is delivered.
 */
export function createRedactionLedger(): RedactionLedger {
  const blobs = new WeakSet<Blob>();
  return {
    mark: (blob) => {
      blobs.add(blob);
    },
    has: (blob) => blobs.has(blob),
  };
}

export function resolveRedactionRules(rules: Partial<RedactionRules> = {}): RedactionRules {
  const defined = Object.fromEntries(Object.entries(rules).filter(([, v]) => v !== undefined));
  const merged: RedactionRules = { ...DEFAULT_REDACTION_RULES, ...defined };
  const max = merged.maxTextSnippet;
  return {
    ...merged,
    maxTextSnippet: max >= 0 ? Math.min(MAX_TEXT_SNIPPET, max) : MAX_TEXT_SNIPPET,
  };
}

// `icon@2x.png` is a file name, not an address.
const EMAIL = /[\w.+-]{1,64}@(?!\dx\.)(?:[\w-]{1,63}\.){1,8}[a-z]{2,24}/gi;
const SECRET = new RegExp(
  [
    String.raw`\beyJ[\w-]{5,}\.[\w-]+(?:\.[\w-]*)?`,
    String.raw`\b(?:sk|pk|rk)[-_][\w-]{16,}`,
    String.raw`\b(?:gh[pousr]_|github_pat_|glpat-)[\w-]{16,}`,
    String.raw`\bxox[abeoprs]-[\w-]{10,}`,
    String.raw`\bAKIA[0-9A-Z]{16}\b`,
    String.raw`\bAIza[\w-]{30,}`,
  ].join('|'),
  'g',
);
const BEARER = /\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi;
const COOKIE = /\b((?:set-)?cookie\s*:\s*)[^\n]+/gi;
const CJK_STOP = '，。；：！？、（）【】《》「」“”‘’…';
const CREDENTIAL_KEY =
  '(?:[\\w-]{0,40}(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credential|jwt|csrf|cookie)s?|session[_-]?id)';
/** Escaped JSON pairs such as `\"password\":\"abc\"` inside nested JSON strings or logs. */
const ESCAPED_JSON_KEY_VALUE = new RegExp(
  `(\\\\"${CREDENTIAL_KEY}\\\\"\\s*:\\s*\\\\")` +
    '(?:[^\\\\"\\r\\n]|\\\\\\\\(?:\\\\\\\\|\\\\"|[^\\\\"\\r\\n]))+' +
    '(\\\\")',
  'gi',
);
/** Quoted JSON pairs such as `"password": "my secret"` whose values may include spaces. */
const QUOTED_JSON_KEY_VALUE = new RegExp(
  `((?<!\\\\)"${CREDENTIAL_KEY}"\\s*:\\s*")` + '(?:[^\\\\"\\r\\n]|\\\\[^\\r\\n])+' + '(")',
  'gi',
);
/** The value ends where Chinese text continues an ASCII one: `token=abc然后`. */
const KEY_VALUE = new RegExp(
  '\\b([\\w-]{0,40}(?:token|secret|password|passwd|api[_-]?key|authorization)["\']?\\s*[=:]\\s*["\']?)' +
    `(?=[^\\s"'&,;<>${CJK_STOP}])[^\\x00-\\x7f${CJK_STOP}]*[^\\s"'&,;<>\\x80-\\uffff]*`,
  'gi',
);
const QUERY_VALUE = /([?&])([\w.%[\]-]{1,64})=[^\s&#"'<>`]+/g;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const UUID_INLINE = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i;
const CARD_CANDIDATE =
  /(?<![0-9A-Za-z]|\d-)(?:\d{13,19}|(?:\d+-){1,18}\d+|(?:\d+ ){1,18}\d+)(?![0-9A-Za-z]|-\d)/g;
const ISO_LIKE_DATETIME =
  /^(?:19|20)\d\d[ -](?:0[1-9]|1[0-2])[ -](?:0[1-9]|[12]\d|3[01])(?:[ -][0-2]\d(?:[ -][0-5]\d){1,2})?$/;
const COMPACT_TIMESTAMP =
  /^(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[0-2]\d[0-5]\d[0-5]\d(?:\d{3})?$/;
/** 13-digit Unix ms (2001..2286) and 16-digit Unix us (2017..2033) timestamps never start real card IINs. */
const UNIX_EPOCH = /^1(?:\d{12}|[5-9]\d{14})$/;

function isValidLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19 || /^0+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

function isPhonePrefixed(offset: number, full: string): boolean {
  const before = full.slice(Math.max(0, offset - 10), offset);
  // Reject phone numbers prefixed by a country code (`+86 ...`) or area code in parens (`(800) ...`).
  return /(?:\+|\(\d{1,5}\)[ -]?)$/.test(before);
}

function isPaymentCardCandidate(
  candidate: string,
  offset: number,
  full: string,
): boolean {
  if (ISO_LIKE_DATETIME.test(candidate)) return false;
  const digits = candidate.replace(/[ -]/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  if (candidate === digits && (COMPACT_TIMESTAMP.test(digits) || UNIX_EPOCH.test(digits))) {
    return false;
  }
  if (isPhonePrefixed(offset, full)) return false;
  if (candidate.includes('-')) {
    const window = full.slice(
      Math.max(0, offset - 24),
      Math.min(full.length, offset + candidate.length + 24),
    );
    if (UUID_INLINE.test(window)) return false;
  }
  return isValidLuhn(digits);
}

/** Redacts 13-19 digit Luhn-verified payment cards in free prose while sparing dates, timestamps, UUIDs and phones. */
function redactCards(text: string): string {
  return text.replace(CARD_CANDIDATE, (match, offset: number, full: string) => {
    if (isPhonePrefixed(offset, full)) return match;
    if (isPaymentCardCandidate(match, offset, full)) return REDACTED;
    // A preceding standalone number (e.g. `Qty 2 4532 0151 1283 0366`) can join a space-separated card.
    if (match.includes(' ')) {
      const parts = match.split(' ');
      let advance = 0;
      for (let i = 1; i < parts.length; i++) {
        advance += parts[i - 1]!.length + 1;
        const tail = parts.slice(i).join(' ');
        if (isPaymentCardCandidate(tail, offset + advance, full)) {
          return `${parts.slice(0, i).join(' ')} ${REDACTED}`;
        }
      }
    }
    return match;
  });
}

function test(pattern: RegExp, value: string): boolean {
  return new RegExp(pattern.source, pattern.flags.replace('g', '')).test(value);
}

/** 2026 or 20261224: common in titles, archive paths and version strings, never an id. */
const DATE = /^(?:19|20)\d\d(?:(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))?$/;

/** Tokens, ids and emails. Expects percent-decoded text. */
function looksSensitive(segment: string, minDigits = 4): boolean {
  if (
    test(EMAIL, segment) ||
    test(SECRET, segment) ||
    UUID.test(segment) ||
    redactCards(segment) !== segment
  ) {
    return true;
  }
  if (/^\d+$/.test(segment)) return segment.length >= minDigits && !DATE.test(segment);
  return segment.split(/[-_.~:;,=+ \u0080-\uffff]/).some((part) => {
    const mixed = /\d/.test(part) && /[a-z]/i.test(part);
    return (
      (mixed && part.length >= 12) ||
      (mixed && /^[0-9a-f]{8,}$/i.test(part)) ||
      (/^\d{6,}$/.test(part) && !DATE.test(part)) ||
      /^\w{32,}$/.test(part)
    );
  });
}

/** Null for bytes that are not valid text. A lone percent sign, as in `50%`, stays as is. */
function decode(text: string): string | null {
  try {
    return decodeURIComponent(text.replace(/%(?![0-9a-f]{2})/gi, '%25'));
  } catch {
    return null;
  }
}

type SegmentOptions = {
  /** Digits that make a purely numeric segment an id. */
  minDigits: number;
  /** Directories whose child is a user name. */
  homes: readonly string[];
};

function redactPathSegments(path: string, rules: RedactionRules, options: SegmentOptions): string {
  let previous: string | null = '';
  const parts = path.split('/');
  // Dev servers expose local files, e.g. `/@fs/Users/<name>/...`.
  const homes = parts.includes('@fs') ? ['Users', 'home'] : options.homes;
  return parts
    .map((raw) => {
      // Matrix parameters such as `;jsessionid=...` carry session ids.
      const segment = raw.replace(/;[^;=]*=.*$/s, '').replace(/=.+$/s, `=${REDACTED}`);
      const decoded = decode(segment);
      const isUserName = previous !== null && homes.includes(previous) && decoded !== '';
      previous = decoded;
      if (decoded === null || isUserName || rules.isSensitivePathSegment?.(decoded)) {
        return REDACTED;
      }
      // Text may continue right after the URL, so check the pieces around prose characters.
      return segment.replace(/[^,;:!()[\]{}|\u0080-\uffff]+/g, (piece) =>
        looksSensitive(decode(piece) ?? '', options.minDigits) ? REDACTED : piece,
      );
    })
    .join('/');
}

function redactQuery(query: string, rules: RedactionRules): string {
  if (query === '') return '';
  const parts = query
    .split('&')
    .filter((part) => part !== '')
    .map((part) => {
      const eq = part.indexOf('=');
      const rawName = eq === -1 ? part : part.slice(0, eq);
      const name = decode(rawName);
      if (name === null) return REDACTED;
      if (rules.keepQueryParams.includes(name)) return part;
      if (eq !== -1) return `${looksSensitive(name) ? REDACTED : rawName}=${REDACTED}`;
      // Without `=` it is a flag such as `?debug`, or prose after a question mark, or a token.
      return /^(?:[a-z][a-z_-]{0,15}|[\u0080-\uffff].*)$/s.test(rawName) ? part : REDACTED;
    });
  return parts.length === 0 ? '' : `?${parts.join('&')}`;
}

/** Hash without `#`. Used only where the hash is kept instead of dropped. */
function redactHash(hash: string, rules: RedactionRules): string {
  if (/^!?\//.test(hash)) return redactTail(hash, rules, { minDigits: 4, homes: [] });
  if (hash.includes('=')) return redactQuery(hash, rules).slice(1);
  return looksSensitive(decode(hash) ?? '') ? REDACTED : redactLeaf(hash, rules);
}

/** Path, query and hash: the part of a URL after the host. */
function redactTail(tail: string, rules: RedactionRules, options: SegmentOptions): string {
  const [, path = '', query = '', hash = ''] =
    /^([^?#]*)(?:\?([^#]*))?(?:#([\s\S]*))?$/.exec(tail) ?? [];
  const safeHash = rules.keepHash && hash !== '' ? `#${redactHash(hash, rules)}` : '';
  return redactPathSegments(path, rules, options) + redactQuery(query, rules) + safeHash;
}

/** Keeps origin and path skeleton. Accepts absolute and relative URLs. */
export function redactUrl(value: string, rules: RedactionRules): string {
  const input = value.trim();
  if (input === '' || input === REDACTED) return input;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(input)?.[1]?.toLowerCase();
  if (scheme === 'blob' || scheme === 'data' || scheme === 'javascript') {
    return `${scheme}:${REDACTED}`;
  }
  if (scheme === 'mailto' || scheme === 'tel') return `${scheme}:${REDACTED}`;
  if (scheme === 'file') return redactSourcePath(input, rules);

  let head = '';
  let tail = input.replace(/\\/g, '/');
  if (scheme !== undefined || tail.startsWith('//')) {
    try {
      new URL(scheme === undefined ? `https:${tail}` : tail);
    } catch {
      return REDACTED;
    }
    // Split by hand: the parsed form percent-encodes text that follows the URL without a space.
    const [, prefix = '', authority = '', rest = ''] =
      /^((?:[a-z][a-z0-9+.-]*:)?(?:\/\/)?)([^/?#]*)([\s\S]*)$/i.exec(tail) ?? [];
    const hasHost = prefix.endsWith('//');
    head = hasHost ? prefix + authority.replace(/^.*@/s, '') : prefix;
    tail = hasHost ? rest : authority + rest;
  }
  const isWeb = scheme === undefined || /^(?:https?|wss?)$/.test(scheme);
  return head + redactTail(tail, rules, { minDigits: 4, homes: isWeb ? ['Users'] : ['Users', 'home'] });
}

/** Host only; credentials, path and query are dropped. */
export function redactHost(value: string): string {
  const input = value.trim();
  if (input === '' || input === REDACTED) return input;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`);
    return url.host
      .split('.')
      .map((label) => (looksSensitive(label) ? REDACTED : label))
      .join('.');
  } catch {
    return REDACTED;
  }
}

const REPO_DIR = new Set([
  'src',
  'app',
  'apps',
  'packages',
  'lib',
  'libs',
  'components',
  'pages',
  'modules',
  'features',
  'test',
  'tests',
  'node_modules',
]);

/** Repository-relative path without machine or user directories. */
export function redactSourcePath(value: string, rules: RedactionRules): string {
  let path = value.trim().replace(/\\+/g, '/');
  const roots = rules.repoRoots
    .map((root) => root.replace(/\\+/g, '/').replace(/\/+$/, ''))
    .filter((root) => root !== '')
    .sort((a, b) => b.length - a.length);

  // Bundlers and dev servers wrap paths: file:///…, webpack://name/./…, http://host/@fs/…
  const wrapped = /^[a-z][a-z0-9+.-]+:\/\/[^/]*(\/.*)?$/i.exec(path);
  if (wrapped) path = wrapped[1] ?? '';
  path = path.replace(/[?#].*$/, '').replace(/^\/@fs(?=\/)/, '');
  if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);

  const root = roots.find((r) => path === r || path.startsWith(`${r}/`));
  if (root !== undefined) {
    path = path.slice(root.length + 1);
  } else {
    const home =
      /(?:^|\/)(?:Users|home|Documents and Settings)\/[^/]*(?:\/|$)|^(?:~|\/root)\//i.exec(path);
    // Relative paths may legitimately contain such names, e.g. src/pages/home/index.ts.
    const isLocal = /^(?:\/|~\/|[a-z]:|\.\.\/|Users\/)/i.test(path);
    if (home && isLocal) path = path.slice(home.index + home[0].length);
    if (isLocal) {
      const parts = path.split('/').filter((p) => p !== '' && p !== '.' && p !== '..');
      const start = parts.findIndex((p) => REPO_DIR.has(p));
      const trailing = path.endsWith('/') && parts.length > 0 ? '/' : '';
      path = (start === -1 ? parts.slice(-1) : parts.slice(start)).join('/') + trailing;
      if (path === '') return REDACTED;
      if (/^[a-z]:$/i.test(path)) return REDACTED;
    }
  }
  const clean = path
    .split('/')
    .filter((p) => p !== '.' && p !== '..')
    .join('/');
  return redactSecrets(clean, rules);
}

const PATH_STOP = `\\s\\\\/"'\`<>|:*?,;()\\[\\]{}${CJK_STOP}`;
const PATH_PART = `[^${PATH_STOP}]+`;
const SPACED_PART = `[^${PATH_STOP}.]+(?: [^${PATH_STOP}.]+){1,5}`;
const HOME_PART = `(?:[^\\\\/\\n"'\`<>]{1,64}[\\\\/]+|${PATH_PART})?`;
/** The second branch is a path right after an escaped line break in unparsed JSON. */
const PATH_START = '(?:(?<![\\w.~/-])|(?<=\\\\[nrt]))';
const LOCAL_PATH = new RegExp(
  [
    '(?:',
    `file:[\\\\/]+(?:[a-z]:[\\\\/]+)?(?:(?:Users|home)[\\\\/]+${HOME_PART})?|`,
    `(?<![a-z])[a-z]:[\\\\/]+(?:(?:Users|Documents and Settings)[\\\\/]+${HOME_PART})?`,
    `|(?<!\\\\)\\\\\\\\(?=[\\w.$-]+\\\\)`,
    `|${PATH_START}(?:/@fs)?/(?:Users|home)/+${HOME_PART}`,
    `|${PATH_START}(?:~|/(?:root|private|var|tmp|Volumes|mnt|opt|srv|workspaces?))/+`,
    ')',
    `(?:(?:${SPACED_PART}|${PATH_PART})[\\\\/]+)*(?:${PATH_PART})?`,
  ].join(''),
  'gi',
);

/**
 * Values that may contain `/`, `?` or `#`. They run on the whole text before it is cut into URLs
 * and paths, otherwise a cut in the middle would let the rest of the value through.
 */
function redactAssignments(text: string, rules: RedactionRules): string {
  return text
    .replace(ESCAPED_JSON_KEY_VALUE, `$1${REDACTED}$2`)
    .replace(QUOTED_JSON_KEY_VALUE, `$1${REDACTED}$2`)
    .replace(COOKIE, `$1${REDACTED}`)
    .replace(BEARER, `$1 ${REDACTED}`)
    .replace(KEY_VALUE, (match, prefix: string, at: number) => {
      const isKeptParam =
        /[?&]/.test(text[at - 1] ?? '') &&
        rules.keepQueryParams.includes(prefix.replace(/=$/, ''));
      return isKeptParam ? match : `${prefix}${REDACTED}`;
    });
}

/** Text without URLs and paths. */
function redactLeaf(text: string, rules: RedactionRules): string {
  return redactCards(
    text
      .replace(SECRET, REDACTED)
      .replace(QUERY_VALUE, (match, sep: string, name: string) =>
        rules.keepQueryParams.includes(name) ? match : `${sep}${name}=${REDACTED}`,
      )
      .replace(EMAIL, REDACTED),
  );
}

/** For strings that are not prose: selectors and source paths. */
function redactSecrets(text: string, rules: RedactionRules): string {
  return redactLeaf(redactAssignments(text, rules), rules);
}

const URL_STOP = `\\s<>"'\`\\\\${CJK_STOP}`;
const URL_PATH = `[^${URL_STOP}?#]*`;
/**
 * Query and hash. Non-ASCII text belongs to the URL only right after a delimiter (`?name=张三`);
 * after an ASCII value it is the sentence going on (`?id=7然后`).
 */
const URL_TAIL = `(?:(?=[?#])(?:[=/&#?][^${URL_STOP}\\x00-\\x7f]+|[^${URL_STOP}\\x80-\\uffff])*)?`;
const URL_IN_TEXT = new RegExp(
  [
    `\\bdata:[\\w.+-]+/[\\w.+-]+[;,][^\\s"'<>\`]*`,
    `\\b(?:mailto|tel):[^${URL_STOP}]+`,
    `\\b[a-z][a-z0-9+.-]{1,31}://${URL_PATH}${URL_TAIL}`,
  ].join('|'),
  'gi',
);

const WORD_START = '(?<![\\w.~/@%+-])';
/**
 * URLs without a scheme. Prose also uses `/`, `#` and digits, so each form decides on its own how
 * much evidence it needs:
 * - host: `example.com/x`, `localhost:3000?x`, only with a path, query or hash after it.
 * - path: starts with `/`, `./`, `../` or `//host`. Same rules as an absolute URL.
 * - words: `orders/123456`. Numbers count as ids from 6 digits, so `TCP/8080` stays.
 * - query: `?name=value`, plus whatever hash follows.
 * - hash: `#name=value` or a value that `looksLikeHashToken`; `#1234`, `#ff8800` and `#topic` stay.
 */
const SCHEMELESS_URL = new RegExp(
  [
    `(?<host>${WORD_START}(?:[\\w.~%!$&*+=:-]{1,64}@)?` +
      '(?:(?:[a-z0-9-]{1,63}\\.){1,8}[a-z]{2,24}|localhost|(?:\\d{1,3}\\.){3}\\d{1,3})' +
      `(?::\\d{1,5})?(?=[/?#])${URL_PATH}${URL_TAIL})`,
    `(?<path>(?:(?<![\\w.~/%-])|(?<=\\\\[nrt]))\\.{0,2}/${URL_PATH}${URL_TAIL})`,
    `(?<words>${WORD_START}@?[a-z][\\w.%~@+-]*(?:/[\\w.%~@+:-]+)+/?(?:(?=\\?|#[\\w%!])${URL_TAIL})?)`,
    `(?<query>(?=\\?[^${URL_STOP}?#=]{1,64}=)${URL_TAIL})`,
    `(?<hash>(?=#[^${URL_STOP}=#/?]{1,64}=)${URL_TAIL}|#[\\w.~+%-]{4,})`,
  ].join('|'),
  'gi',
);
const HOST_RELATIVE = /^\/\/(?:[^/?#@]*@)?[\w.-]+(?::\d{1,5})?(?=[/?#]|$)/;

const HASH_TOKEN_LENGTH = 8;

const CREDENTIAL_WORD =
  /secret|token|passw|credential|bearer|sessionid|(?:api|access|private|signing)key/i;

/**
 * Stricter than `looksSensitive`: after a bare `#`, a secret of letters only cannot be told from a
 * word, so a long tag such as `#javascript` is given up as well. `_` and `-` are taken out before
 * the second look: what remains is a token when it is long and names a credential, in any case
 * (`#secret_key`, `#Secret-Key`), or is written in capitals only, like a code. Anchors made of
 * short words (`#topic`, `#getting-started`) stay.
 */
function looksLikeHashToken(value: string): boolean {
  const isLong = (part: string) => part.length >= HASH_TOKEN_LENGTH && /[a-z]/i.test(part);
  if (value.split(/[^a-z0-9]+/i).some(isLong)) return true;
  const joined = value.replace(/[_-]/g, '');
  return isLong(joined) && (CREDENTIAL_WORD.test(joined) || !/[a-z]/.test(joined));
}

function redactBareHash(hash: string, rules: RedactionRules): string {
  const value = hash.slice(1);
  if (/^(?:\d+|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) return hash;
  const isToken = !value.includes('=') && looksLikeHashToken(decode(value) ?? '');
  return `#${isToken ? REDACTED : redactHash(value, rules)}`;
}

function redactSchemeless(kind: string, url: string, rules: RedactionRules): string {
  switch (kind) {
    case 'host':
      return redactUrl(`//${url}`, rules).replace(/^\/\//, '');
    case 'hash':
      return redactBareHash(url, rules);
    case 'words':
      return redactTail(url, rules, { minDigits: 6, homes: [] });
    default:
      return HOST_RELATIVE.test(url)
        ? redactUrl(url, rules)
        : redactTail(url, rules, { minDigits: 4, homes: [] });
  }
}

type Match = { index: number; url: string; kind: string };

/** Punctuation at the end belongs to the sentence, not to the URL. */
function matchUrls(text: string, pattern: RegExp): Match[] {
  return [...text.matchAll(pattern)].map((m) => ({
    index: m.index,
    url: m[0].replace(/[.,;:!?)\]}]+$/, ''),
    kind: Object.entries(m.groups ?? {}).find(([, v]) => v !== undefined)?.[0] ?? '',
  }));
}

/** Rewrites the matches with `onMatch` and everything between them with `onRest`. */
function rewrite(
  text: string,
  matches: readonly Match[],
  onMatch: (match: Match) => string,
  onRest: (rest: string) => string,
): string {
  let out = '';
  let last = 0;
  for (const match of matches) {
    out += onRest(text.slice(last, match.index)) + onMatch(match);
    last = match.index + match.url.length;
  }
  return out + onRest(text.slice(last));
}

function redactPlain(text: string, rules: RedactionRules): string {
  const localPaths = [...text.matchAll(LOCAL_PATH)].map((m) => ({
    index: m.index,
    url: m[0],
    kind: '',
  }));
  return rewrite(
    text,
    localPaths,
    // `/home/...` and `/users/...` can just as well be site paths with ids in them.
    ({ url }) =>
      redactPathSegments(redactSourcePath(url, rules), rules, { minDigits: 4, homes: [] }),
    (rest) =>
      rewrite(
        rest,
        matchUrls(rest, SCHEMELESS_URL),
        ({ kind, url }) => redactSchemeless(kind, url, rules),
        (leaf) => redactLeaf(leaf, rules),
      ),
  );
}

function redactTextResolved(text: string, rules: RedactionRules): string {
  const safe = redactAssignments(text, rules);
  return rewrite(
    safe,
    // Local file URLs may contain spaces, which only the path scanner understands.
    matchUrls(safe, URL_IN_TEXT).filter(({ url }) => !/^file:/i.test(url)),
    ({ url }) => redactUrl(url, rules),
    (rest) => redactPlain(rest, rules),
  );
}

/** Free text: URLs with or without scheme, local paths, emails, credentials, cards. Idempotent. */
export function redactText(text: string, rules?: Partial<RedactionRules>): string {
  return redactTextResolved(text, resolveRedactionRules(rules));
}

const SAFE_ATTRIBUTES = new Set(['role', 'type', 'data-testid', 'data-test', 'data-cy', 'data-qa']);
const ATTRIBUTE =
  /\[\s*([\w|*:.\\-]+)\s*([~|^$*]?=)\s*("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[^[\]\s"']+)\s*([is]?)\s*\]/gi;

/** Keeps structure and attribute names, drops attribute values except test ids, role and type. */
export function redactSelector(selector: string, rules: RedactionRules): string {
  const kept: string[] = [];
  const outside = selector.replace(ATTRIBUTE, (_m, name: string, op: string, raw: string, flag) => {
    const value = /^["']/.test(raw) ? raw.slice(1, -1) : raw;
    const safe =
      SAFE_ATTRIBUTES.has(name.toLowerCase()) &&
      !looksSensitive(value) &&
      redactTextResolved(value, rules) === value;
    const text = safe ? raw : `"${REDACTED}"`;
    kept.push(`[${name}${op}${text}${flag ? ` ${String(flag)}` : ''}]`);
    return `[${kept.length - 1}]`;
  });
  // An attribute that survived the parser is malformed; its value cannot be told apart.
  if (/\[[^[\]]*=/.test(outside)) return REDACTED;
  return redactSecrets(
    outside.replace(/#((?:\\[\s\S]|[\w\u0080-\uffff-])+)/g, (m, id: string) =>
      looksSensitive(id.replace(/\\/g, '')) ? `#${REDACTED}` : m,
    ),
    rules,
  ).replace(/\[(\d+)\]/g, (m, i: string) => kept[Number(i)] ?? m);
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  // Do not leave half of a surrogate pair behind.
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

const SENSITIVE_KEY =
  /(?:password|passwd|secret|token|apikey|accesskey|privatekey|authorization|cookie|credential|jwt|csrf)s?$|^sessionid$/;

type Context = {
  rules: RedactionRules;
  hasRedactionMasks: boolean;
  comments: ReadonlySet<string>;
  /** `formatItemLine` results, longest first. */
  lines: readonly string[];
  sessionId: string | undefined;
};

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function redactString(key: string, value: string, ctx: Context): string {
  const { rules } = ctx;
  if (key === 'comment' && ctx.comments.has(value)) return value;
  // The link leads to the original pixels, which the masks are meant to hide.
  if (key === 'srcurl' && ctx.hasRedactionMasks) return REDACTED;
  if (/(?:url|uri|href|src)$/.test(key)) return redactUrl(value, rules);
  if (/host(?:name)?$/.test(key)) return redactHost(value);
  if (/selector$/.test(key)) return redactSelector(value, rules);
  if (/(?:filepath|sourcepath|file|filename)$/.test(key)) return redactSourcePath(value, rules);
  if (key === 'textsnippet') return truncate(redactTextResolved(value, rules), rules.maxTextSnippet);
  return redactDocument(value, ctx);
}

function redactValue(key: string, value: unknown, ctx: Context, ancestors: object[]): unknown {
  if (value === null || value === undefined) return value;
  const isSensitive =
    SENSITIVE_KEY.test(key) || ctx.rules.sensitiveKeys.some((k) => normalizeKey(k) === key);
  if (isSensitive && !(key === 'sessionid' && value === ctx.sessionId)) return REDACTED;
  if (typeof value === 'string') return redactString(key, value, ctx);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RedactionError('Output data has a non-finite number');
    return value;
  }
  if (!Array.isArray(value) && !isPlainObject(value)) {
    throw new RedactionError(
      isBlob(value)
        ? 'Output data must not contain blobs; put images in the image fields or in files'
        : `Output data must be plain JSON, got ${typeof value}`,
    );
  }
  if (ancestors.includes(value)) throw new RedactionError('Output data must not be circular');
  if (ancestors.length >= MAX_DEPTH) throw new RedactionError('Output data is nested too deeply');
  const next = [...ancestors, value];
  if (Array.isArray(value)) return value.map((v) => redactValue(key, v, ctx, next));

  const entries = new Map<string, unknown>();
  for (const [k, v] of Object.entries(value)) {
    const safeKey = redactTextResolved(k, ctx.rules);
    let unique = safeKey;
    for (let n = 2; entries.has(unique); n++) unique = `${safeKey}#${n}`;
    entries.set(unique, redactValue(normalizeKey(k), v, ctx, next));
  }
  return Object.fromEntries(entries);
}

/** `ownLines` are exact user-written list entries; everything between them is scanned. */
function redactDocument(text: string, ctx: Context): string {
  let out = '';
  let pending = 0;
  let at = 0;
  while (at < text.length) {
    const own = ctx.lines.find(
      (line) =>
        text.startsWith(line, at) &&
        (at + line.length === text.length || text[at + line.length] === '\n'),
    );
    if (own !== undefined) {
      out += redactFences(text.slice(pending, at), ctx) + own;
      at += own.length;
      pending = at;
    }
    const newline = text.indexOf('\n', at);
    if (newline === -1) break;
    at = newline + 1;
  }
  return out + redactFences(text.slice(pending), ctx);
}

const JSON_FENCE = /^```json\n([\s\S]*?)\n```$/gm;

/** JSON fences are parsed so that key-specific rules apply and the escaping is rebuilt. */
function redactFences(text: string, ctx: Context): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(JSON_FENCE)) {
    let data: unknown;
    try {
      data = JSON.parse(m[1] ?? '');
    } catch {
      continue;
    }
    out += redactTextResolved(text.slice(last, m.index), ctx.rules);
    out += fenceJson(redactValue('', data, { ...ctx, lines: [] }, []));
    last = m.index + m[0].length;
  }
  return out + redactTextResolved(text.slice(last), ctx.rules);
}

/** Key-aware redaction of plain JSON data, for text that is formatted outside the pipeline. */
export function redactData(
  data: unknown,
  options: { rules?: Partial<RedactionRules>; hasRedactionMasks?: boolean } = {},
): unknown {
  return redactValue(
    '',
    data,
    {
      rules: resolveRedactionRules(options.rules),
      hasRedactionMasks: options.hasRedactionMasks ?? false,
      comments: new Set(),
      lines: [],
      sessionId: undefined,
    },
    [],
  );
}

function redactFilename(filename: string, rules: RedactionRules): string {
  const name = redactTextResolved(filename, rules)
    .split('')
    .map((ch) => (ch < ' ' || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
    .join('');
  return name === '' ? REDACTED : name;
}

/**
 * `declaredMime` counts only when the blob has no type of its own: `asset.mime` for assets, PNG
 * for `annotatedPng` and `crops`. `files` declare nothing: a file name is no evidence of what the
 * bytes are, so their blobs need a type. Those from `helpers.images` always have one.
 *
 * Rejects non-image files because their bytes cannot be scanned here, so they would leave the
 * device unredacted. SVG is text and counts as non-image.
 */
function requireSafeImage(blob: Blob, declaredMime: string, policy: RedactionPolicy): void {
  if (!isBlob(blob)) throw new RedactionError('Output image must be a Blob');
  const mime = blob.type || declaredMime;
  if (!/^image\/(?!svg)[\w.+-]+$/i.test(mime)) {
    throw new RedactionError('Only bitmap images may be sent as files; put text in text fields');
  }
  if (policy.hasRedactionMasks && policy.isRedactedImage?.(blob) !== true) {
    throw new RedactionError('Image was not redrawn with redaction masks');
  }
}

function redactAsset(asset: ImageAsset, policy: RedactionPolicy, ctx: Context): ImageAsset {
  if (asset.kind === 'url') {
    if (policy.hasRedactionMasks) {
      throw new RedactionError('A linked image cannot be masked; send text only or remove masks');
    }
    return { kind: 'url', url: redactUrl(asset.url, ctx.rules), reason: asset.reason };
  }
  if (asset.kind !== 'blob') throw new RedactionError('Unknown image asset kind');
  requireSafeImage(asset.blob, asset.mime, policy);
  return { kind: 'blob', blob: asset.blob, mime: asset.mime, source: asset.source };
}

/** Returns the ledger's own entry: blob and file name given by a plugin are not trusted. */
function requireAttachment(assetId: string, policy: RedactionPolicy): OutputAttachment {
  const entry = policy.attachments?.find((known) => known.assetId === assetId);
  if (!entry) throw new RedactionError('Attachment is not registered in this session');
  if (!policy.attachments || !isVerified(policy.attachments)) {
    throw new RedactionError('Attachments must come from verifyAttachments');
  }
  requireSafeImage(entry.blob, '', { hasRedactionMasks: false });
  return { ...entry };
}

function redactPayload(
  payload: OutputPayload,
  policy: RedactionPolicy,
  ctx: Context,
): OutputPayload {
  // Rebuilt field by field: anything a plugin adds beyond the contract is dropped, not leaked.
  switch (payload.kind) {
    case 'text':
      return { kind: 'text', text: redactDocument(payload.text, ctx) };
    case 'json': {
      if (!isPlainObject(payload.data)) {
        throw new RedactionError('JSON payload data must be a plain object');
      }
      return {
        kind: 'json',
        data: redactValue('', payload.data, ctx, []) as Record<string, unknown>,
        filename: redactFilename(payload.filename, ctx.rules),
      };
    }
    case 'image':
      return {
        kind: 'image',
        image: redactAsset(payload.image, policy, ctx),
        filename: redactFilename(payload.filename, ctx.rules),
      };
    case 'bundle': {
      const { annotatedPng, cleanAsset, crops, attachments } = payload;
      if (annotatedPng) requireSafeImage(annotatedPng, 'image/png', policy);
      return {
        kind: 'bundle',
        text: redactDocument(payload.text, ctx),
        ...(annotatedPng && { annotatedPng }),
        ...(cleanAsset && { cleanAsset: redactAsset(cleanAsset, policy, ctx) }),
        ...(crops && {
          crops: crops.map(({ seq, blob }) => {
            requireSafeImage(blob, 'image/png', policy);
            return { seq, blob };
          }),
        }),
        ...(attachments && {
          attachments: attachments.map(({ assetId }) => requireAttachment(assetId, policy)),
        }),
      };
    }
    case 'multipart':
      return {
        kind: 'multipart',
        metadata: redactValue('', payload.metadata, ctx, []) as Record<string, unknown>,
        files: payload.files.map(({ field, filename, blob, assetId }) => {
          if (assetId !== undefined) {
            const known = requireAttachment(assetId, policy);
            return { field, filename: known.filename, blob: known.blob, assetId };
          }
          requireSafeImage(blob, '', policy);
          return { field, filename: redactFilename(filename, ctx.rules), blob };
        }),
      };
    default:
      throw new RedactionError('Unknown output payload kind');
  }
}

/**
 * The only way out. Pure: returns a new payload and shares image blobs by reference. Throws
 * `RedactionError` for anything it cannot make safe; callers must not deliver in that case.
 */
export function redactOutputPayload(payload: OutputPayload, policy: RedactionPolicy): OutputPayload {
  try {
    const items = policy.session?.items ?? [];
    return redactPayload(payload, policy, {
      rules: resolveRedactionRules(policy.rules),
      hasRedactionMasks: policy.hasRedactionMasks,
      comments: new Set(items.map((item) => item.comment)),
      lines: items
        .filter((item) => item.comment.trim() !== '')
        .flatMap((item) => {
          const own = policy.attachments?.filter(({ seq }) => seq === item.seq) ?? [];
          const names = own.map(({ filename }) => filename);
          return [formatItemLine(item), formatItemLine(item, names)];
        })
        .sort((a, b) => b.length - a.length),
      sessionId: policy.session?.id,
    });
  } catch (error) {
    if (error instanceof RedactionError) throw error;
    throw new RedactionError('Redaction failed, nothing was sent', { cause: error });
  }
}

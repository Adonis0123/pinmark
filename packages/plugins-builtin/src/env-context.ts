import type { EnricherPlugin, EnvContext } from '@ua/core';
import { ENV_CONTEXT_PLUGIN_ID, isEnvContext, redactData } from '@ua/core';
import { EMPTY_SCHEMA } from './config-schema.js';
import { definePluginMeta, pluginBase } from './meta.js';

export const envContextMeta = definePluginMeta({
  // Core files extras under the plugin id and reads the environment from exactly this key.
  id: ENV_CONTEXT_PLUGIN_ID,
  kind: 'enricher',
  label: '浏览器与环境信息',
  description: '附上浏览器、系统、语言、时区、窗口和屏幕尺寸，以及脱敏后的网址和标题。',
  supports: ['sdk', 'extension'],
  capabilities: [],
  defaultEnabled: true,
  status: 'ready',
  configSchema: EMPTY_SCHEMA,
});

/** Not in lib.dom: Chromium only. */
type UserAgentData = {
  brands?: ReadonlyArray<{ brand: string; version: string }>;
  platform?: string;
};

/** The parts of `window` that are read. */
export type EnvSource = {
  navigator: Pick<Navigator, 'userAgent' | 'language' | 'platform'> & {
    userAgentData?: UserAgentData;
  };
  screen: { width: number; height: number };
  location: { href: string };
  document: { title: string };
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
};

type NamedVersion = { name: string; version: string };

// Order matters: Chromium browsers also claim to be Chrome and Safari.
const BROWSERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bEdg(?:A|iOS)?\/([\d.]+)/, 'Microsoft Edge'],
  [/\bOPR\/([\d.]+)/, 'Opera'],
  [/\bSamsungBrowser\/([\d.]+)/, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\/([\d.]+)/, 'Firefox'],
  [/\b(?:Chrome|CriOS)\/([\d.]+)/, 'Chrome'],
  [/\bVersion\/([\d.]+).*\bSafari\//, 'Safari'],
];

function browserFromUserAgent(ua: string): NamedVersion {
  for (const [pattern, name] of BROWSERS) {
    const version = pattern.exec(ua)?.[1];
    if (version !== undefined) return { name, version };
  }
  return { name: '', version: '' };
}

function browserFromBrands(data: UserAgentData | undefined): NamedVersion | undefined {
  // Browsers add a random fake brand such as "Not/A)Brand" on purpose.
  const brands = (data?.brands ?? []).filter(({ brand }) => !/not.{0,3}a.{0,3}brand/i.test(brand));
  const brand = brands.find((b) => b.brand !== 'Chromium') ?? brands[0];
  if (!brand) return undefined;
  return { name: brand.brand.replace(/^Google Chrome$/, 'Chrome'), version: brand.version };
}

/**
 * Versions are left out where browsers report a frozen value: macOS is always 10.15.7, Windows 11
 * says 10.0 and Chrome on Android says "Android 10; K".
 */
function osFromUserAgent(ua: string): { name: string; version?: string } {
  const ios = /\b(?:iPhone|iPad|iPod)\b.*? OS ([\d_]+)/.exec(ua)?.[1];
  if (ios !== undefined) return { name: 'iOS', version: ios.replaceAll('_', '.') };
  if (/\bAndroid\b/.test(ua)) {
    const version = /\bAndroid 10; K\)/.test(ua) ? undefined : /\bAndroid ([\d.]+)/.exec(ua)?.[1];
    return { name: 'Android', ...(version !== undefined && { version }) };
  }
  if (/\bWindows\b/.test(ua)) return { name: 'Windows' };
  if (/\bMac OS X\b|\bMacintosh\b/.test(ua)) return { name: 'macOS' };
  if (/\bCrOS\b/.test(ua)) return { name: 'Chrome OS' };
  if (/\bLinux\b/.test(ua)) return { name: 'Linux' };
  return { name: '' };
}

/**
 * Reads browser facts of the current document. Changes nothing on the page.
 *
 * Unknown texts are empty strings and an unknown zoom is left out. Undefined means the window has
 * no usable size, for example a hidden frame: `EnvContext` has no way to say so.
 *
 * `pageZoom` must come from the host, 1 meaning 100%. Pages cannot measure it: `devicePixelRatio`
 * mixes it with the screen density.
 */
export function collectEnvContext(
  options: { source?: EnvSource; pageZoom?: number } = {},
): EnvContext | undefined {
  const source: EnvSource = options.source ?? window;
  const { navigator: nav, screen } = source;
  const data = nav.userAgentData;
  const os = osFromUserAgent(nav.userAgent);
  const page = redactData({ url: source.location.href, title: source.document.title }) as {
    url: string;
    title: string;
  };
  const zoom = options.pageZoom;
  const env: EnvContext = {
    browser: browserFromBrands(data) ?? browserFromUserAgent(nav.userAgent),
    os: {
      name: data?.platform || os.name,
      platform: nav.platform || data?.platform || '',
      ...(os.version !== undefined && { version: os.version }),
    },
    language: nav.language || '',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? '',
    viewport: { w: source.innerWidth, h: source.innerHeight },
    screen: { w: screen.width, h: screen.height },
    dpr: source.devicePixelRatio,
    ...(zoom !== undefined && Number.isFinite(zoom) && zoom > 0 && { pageZoom: zoom }),
    ...page,
  };
  return isEnvContext(env) ? env : undefined;
}

export function createEnvContextEnricher(
  options: { collect?: () => EnvContext | undefined } = {},
): EnricherPlugin & { readonly id: 'env-context' } {
  const collect = options.collect ?? (() => collectEnvContext());
  return {
    ...pluginBase(envContextMeta),
    kind: 'enricher',
    enrichItem: async () => {
      const env = collect();
      return env ? { extras: { [ENV_CONTEXT_PLUGIN_ID]: env } } : {};
    },
  };
}

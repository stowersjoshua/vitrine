/**
 * User-agent handling. Several sites (Teams, WhatsApp, Slack, Google sign-in) degrade or
 * refuse "unsupported browsers" when they spot Electron, so by default Vitrine presents the
 * same UA string that desktop Chrome sends.
 */
import type { AppSpec } from './types';

export interface UABrand {
  brand: string;
  version: string;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function removeToken(ua: string, token: string): string {
  const name = token.trim();
  if (name === '') return ua;
  // "Name/1.2.3" removes exactly that token; "Name" removes Name/<any version>.
  const body = name.includes('/') ? escapeRe(name) : `${escapeRe(name)}/\\S*`;
  return ua.replace(new RegExp(`(^|\\s)${body}(?=\\s|$)`, 'gi'), '$1');
}

/**
 * Remove ` Electron/x.y.z`, the app-name token Electron inserts (` vitrine/x.y.z`, or
 * ` vitrine-outlook/x.y.z` when the app name is set per app) and any extra tokens, then
 * collapse whitespace. `extraTokens` are names ("Teams") or exact tokens ("Teams/1.0").
 */
export function cleanUserAgent(ua: string, extraTokens: readonly string[] = []): string {
  let out = ua.replace(/(^|\s)Electron\/\S*/gi, '$1').replace(/(^|\s)vitrine(?:-[a-z0-9-]+)?\/\S*/gi, '$1');
  for (const t of extraTokens) out = removeToken(out, t);
  return out.replace(/\s+/g, ' ').trim();
}

/** Full Chrome version from a UA string ("144.0.7559.60"), or null. */
export function chromeVersion(ua: string): string | null {
  const m = /(?:^|[\s(])(?:Headless)?Chrome\/(\d+(?:\.\d+)*)/.exec(ua);
  return m ? m[1]! : null;
}

/** Major Chrome version as a number, or null. */
export function chromeMajor(ua: string): number | null {
  const v = chromeVersion(ua);
  return v === null ? null : Number.parseInt(v, 10);
}

/**
 * Apply Chrome's UA reduction: "Chrome/144.0.7559.60" → "Chrome/144.0.0.0". Desktop Chrome has
 * sent the reduced form since v113, so a full version in the UA string is itself a tell.
 */
export function reduceChromeVersion(ua: string): string {
  return ua.replace(/(^|\s)Chrome\/(\d+)(?:\.\d+)*/, '$1Chrome/$2.0.0.0');
}

/**
 * The UA string to use for an app (AppSpec.userAgent):
 *   'chrome' (or empty)  Electron's UA cleaned of Electron/app tokens, version reduced like Chrome
 *   'electron'           Electron's UA unchanged
 *   anything else        used verbatim
 */
export function resolveUserAgent(app: Pick<AppSpec, 'userAgent'>, fallbackUa: string): string {
  const mode = (app.userAgent ?? '').trim();
  const lower = mode.toLowerCase();
  if (lower === '' || lower === 'chrome') return reduceChromeVersion(cleanUserAgent(fallbackUa));
  if (lower === 'electron') return fallbackUa;
  return mode;
}

const GREASE_CHARS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'] as const;
const GREASE_VERSIONS = ['8', '99', '24'] as const;
const ORDERS = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
] as const;

/**
 * `navigator.userAgentData.brands` as desktop Chrome would report it for this UA's version,
 * without Electron. Reproduces Chromium's GREASE algorithm (seeded by the major version), so
 * the brand list and its order match real Chrome exactly, e.g. for 138:
 *   [{brand:'Not)A;Brand',version:'8'}, {brand:'Chromium',version:'138'}, {brand:'Google Chrome',version:'138'}]
 * `full: true` gives `fullVersionList` instead (full versions, GREASE as "8.0.0.0").
 * Returns [] when the UA has no Chrome version.
 */
export function clientHintBrands(ua: string, opts: { full?: boolean; brand?: string } = {}): UABrand[] {
  const fullVersion = chromeVersion(ua);
  if (fullVersion === null) return [];
  const seed = Number.parseInt(fullVersion, 10);
  const version = opts.full ? fullVersion : String(seed);
  const order = ORDERS[seed % ORDERS.length]!;
  const greaseVersion = GREASE_VERSIONS[seed % GREASE_VERSIONS.length]!;
  const grease: UABrand = {
    brand: `Not${GREASE_CHARS[seed % GREASE_CHARS.length]}A${GREASE_CHARS[(seed + 1) % GREASE_CHARS.length]}Brand`,
    version: opts.full ? `${greaseVersion}.0.0.0` : greaseVersion,
  };
  const list: UABrand[] = [];
  list[order[0]] = grease;
  list[order[1]] = { brand: 'Chromium', version };
  list[order[2]] = { brand: opts.brand ?? 'Google Chrome', version };
  return list;
}

/** Format brands as a `Sec-CH-UA` header value: `"Chromium";v="144", "Google Chrome";v="144", …`. */
export function formatSecChUa(brands: readonly UABrand[]): string {
  const q = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;
  return brands.map((b) => `${q(b.brand)};v=${q(b.version)}`).join(', ');
}

/**
 * The language list for `acceptLanguage`, without duplicates ("en-US, en, en" is not
 * something Chrome sends) and with each tag's base language after it, as Chrome does:
 * ["en-US", "de-DE"] → "en-US,en,de-DE,de".
 */
export function acceptLanguageList(languages: readonly string[]): string {
  const out: string[] = [];
  const add = (l: string) => {
    if (l !== '' && !out.some((x) => x.toLowerCase() === l.toLowerCase())) out.push(l);
  };
  for (const raw of languages) {
    const tag = raw.trim().replace('_', '-').replace(/\..*$/, '');
    if (tag === '' || tag === 'C' || tag === 'POSIX') continue;
    add(tag);
    add(tag.split('-')[0]!);
  }
  return out.length ? out.join(',') : 'en-US,en';
}

/**
 * For a Firefox UA: make the navigator properties Chromium exposes agree with it, in every frame,
 * before any page script (sign-in pages included). Firefox has no `userAgentData`, an empty
 * `vendor`, an `oscpu` and a short `appVersion`; Google's sign-in compares these with the UA.
 * Null for any other UA.
 */
export function navigatorShimFor(ua: string): string | null {
  if (!/\bFirefox\/\d+/.test(ua)) return null;
  return `(() => {
  const N = Navigator.prototype;
  const def = (k, v) => { try { Object.defineProperty(N, k, { get: () => v, configurable: true, enumerable: true }); } catch {} };
  try { delete N.userAgentData; } catch {}
  def('vendor', '');
  def('vendorSub', '');
  def('productSub', '20100101');
  def('oscpu', 'Linux x86_64');
  def('appVersion', '5.0 (X11)');
  def('buildID', '20181001000000');
})();`;
}

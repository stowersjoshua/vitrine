/**
 * Discover and parse a site's web app manifest, and turn it into an AppPreset draft for
 * `vitrine add`; pick and download the best icon for `vitrine install`.
 *
 * The parsing functions are pure (strings in, objects out). The network sits in a few thin
 * wrappers that take an injected `fetch`, so tests never touch the network.
 *
 * Manifest processing follows the W3C Web Application Manifest spec where it matters:
 * `start_url`, `scope` and icon `src` resolve against the manifest URL; a cross-origin
 * `start_url` falls back to the document URL; a `scope` that doesn't contain `start_url`
 * falls back to the start URL's directory.
 */
import type { AdapterId, AppPreset } from './types';
import { isAuthHost } from './links';
import { singleLine } from './text';

/**
 * Length caps for text taken from a remote page or manifest. Everything also goes through
 * {@link singleLine}: control characters (C0, C1, DEL), Unicode line and paragraph separators
 * and terminal escape sequences become spaces or disappear, and bidi overrides are removed,
 * so a manifest can't smuggle a newline into the niri config, an escape sequence into the
 * terminal, or a right-to-left override into a file name.
 */
export const MANIFEST_TEXT_LIMITS = Object.freeze({ name: 64, shortName: 32, description: 300, title: 120, display: 32, category: 40, categories: 20, message: 160 });

// ---------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------

export interface IconSize {
  width: number;
  height: number;
}

export type IconSource = 'manifest' | 'apple-touch-icon' | 'icon' | 'favicon';

export interface IconCandidate {
  /** Absolute URL. */
  src: string;
  /** Declared sizes; empty when unknown. */
  sizes: IconSize[];
  /** `sizes="any"` (typically SVG). */
  anySize: boolean;
  /** Declared MIME type, lower-case, or a guess from the file extension. */
  type?: string;
  /** Manifest purposes: "any", "maskable", "monochrome". Empty means "any". */
  purpose: string[];
  source: IconSource;
}

export interface HtmlHead {
  /** Base URL for relative links (document URL, or `<base href>`). */
  baseUrl: string;
  title?: string;
  description?: string;
  applicationName?: string;
  themeColor?: string;
  manifestUrl?: string;
  icons: IconCandidate[];
  stylesheets: string[];
}

export interface WebManifest {
  url: string;
  id?: string;
  name?: string;
  shortName?: string;
  description?: string;
  startUrl: string;
  scope: string;
  display?: string;
  themeColor?: string;
  backgroundColor?: string;
  categories: string[];
  icons: IconCandidate[];
}

// ---------------------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------------------

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return NAMED_ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Attributes of one start tag (`<link rel="icon" href=…>`), names lower-cased, values decoded. */
export function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const body = tag.replace(/^<\s*[a-z0-9-]+/i, '').replace(/\/?>$/, '');
  const re = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const name = m[1]!.toLowerCase();
    if (name in attrs) continue; // first wins, as in browsers
    attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/** The parts of a document worth scanning for tags: comments, scripts and styles removed, cut at </head>. */
function headSource(html: string): string {
  let s = html.slice(0, 1_000_000);
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<script\b[\s\S]*?<\/script\s*>/gi, '');
  s = s.replace(/<style\b[\s\S]*?<\/style\s*>/gi, '');
  const end = s.search(/<\/head\s*>|<body[\s>]/i);
  return end >= 0 ? s.slice(0, end) : s;
}

function resolveUrl(href: string, base: string): string | undefined {
  const h = href.trim();
  if (h === '') return undefined;
  try {
    const u = new URL(h, base);
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'data:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** `"192x192 512x512"` → sizes; `"any"` → anySize. */
export function parseSizes(sizes: string | undefined): { sizes: IconSize[]; anySize: boolean } {
  const out: IconSize[] = [];
  let anySize = false;
  for (const tok of (sizes ?? '').toLowerCase().split(/\s+/)) {
    if (tok === 'any') anySize = true;
    const m = /^(\d+)x(\d+)$/.exec(tok);
    if (m) out.push({ width: Number(m[1]), height: Number(m[2]) });
  }
  return { sizes: out, anySize };
}

/** MIME type guessed from a URL's extension. */
export function guessImageType(url: string): string | undefined {
  let p: string;
  try {
    p = new URL(url).pathname.toLowerCase();
  } catch {
    p = url.toLowerCase();
  }
  if (url.startsWith('data:')) {
    const m = /^data:([^;,]+)/i.exec(url);
    return m ? m[1]!.toLowerCase() : undefined;
  }
  if (p.endsWith('.png')) return 'image/png';
  if (p.endsWith('.svg') || p.endsWith('.svgz')) return 'image/svg+xml';
  if (p.endsWith('.ico')) return 'image/x-icon';
  if (p.endsWith('.webp')) return 'image/webp';
  if (p.endsWith('.jpg') || p.endsWith('.jpeg')) return 'image/jpeg';
  if (p.endsWith('.gif')) return 'image/gif';
  return undefined;
}

/** Parse the `<head>` of a page: title, description, theme colour, manifest link, icon links, stylesheets. */
export function parseHtmlHead(html: string, documentUrl: string): HtmlHead {
  const src = headSource(html);
  let baseUrl = documentUrl;
  const baseTag = /<base\b[^>]*>/i.exec(src);
  if (baseTag) {
    const href = parseAttributes(baseTag[0]).href;
    const resolved = href ? resolveUrl(href, documentUrl) : undefined;
    if (resolved && !resolved.startsWith('data:')) baseUrl = resolved;
  }
  const head: HtmlHead = { baseUrl, icons: [], stylesheets: [] };

  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(src);
  if (title) {
    const t = singleLine(decodeEntities(title[1]!), MANIFEST_TEXT_LIMITS.title);
    if (t) head.title = t;
  }

  for (const m of src.matchAll(/<meta\b[^>]*>/gi)) {
    const a = parseAttributes(m[0]);
    const name = (a.name ?? a.property ?? '').toLowerCase();
    const content = (a.content ?? '').trim();
    if (!content) continue;
    if (name === 'theme-color' && head.themeColor === undefined) {
      // Prefer the un-media'd or dark-agnostic one: first wins.
      head.themeColor = content;
    } else if ((name === 'description' || name === 'og:description') && head.description === undefined) {
      head.description = singleLine(content, MANIFEST_TEXT_LIMITS.description) || undefined;
    } else if ((name === 'application-name' || name === 'apple-mobile-web-app-title' || name === 'og:site_name') && head.applicationName === undefined) {
      head.applicationName = singleLine(content, MANIFEST_TEXT_LIMITS.name) || undefined;
    }
  }

  for (const m of src.matchAll(/<link\b[^>]*>/gi)) {
    const a = parseAttributes(m[0]);
    const rels = (a.rel ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const href = a.href ? resolveUrl(a.href, baseUrl) : undefined;
    if (!href) continue;
    if (rels.includes('manifest')) {
      if (head.manifestUrl === undefined && !href.startsWith('data:')) head.manifestUrl = href;
      continue;
    }
    if (rels.includes('stylesheet')) {
      if (!href.startsWith('data:')) head.stylesheets.push(href);
      continue;
    }
    let source: IconSource | undefined;
    if (rels.includes('apple-touch-icon') || rels.includes('apple-touch-icon-precomposed')) source = 'apple-touch-icon';
    else if (rels.includes('icon')) source = 'icon';
    if (!source) continue; // mask-icon (monochrome), fluid-icon, …
    const { sizes, anySize } = parseSizes(a.sizes);
    const type = a.type?.toLowerCase() || guessImageType(href);
    // apple-touch-icons are 180x180 unless declared otherwise.
    const iconSizes = sizes.length === 0 && source === 'apple-touch-icon' ? [{ width: 180, height: 180 }] : sizes;
    head.icons.push({ src: href, sizes: iconSizes, anySize, ...(type ? { type } : {}), purpose: [], source });
  }
  return head;
}

// ---------------------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------------------

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

function within(url: string, scope: string): boolean {
  try {
    const u = new URL(url);
    const s = new URL(scope);
    return u.origin === s.origin && u.pathname.startsWith(s.pathname);
  } catch {
    return false;
  }
}

/** A manifest text member as one clean line of at most `max` characters, or undefined. */
function text(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = singleLine(v, max);
  return t === '' ? undefined : t;
}

/** A remote value for a warning message: one clean, short, quoted line. */
function quoted(v: unknown): string {
  return JSON.stringify(singleLine(String(v), MANIFEST_TEXT_LIMITS.message));
}

/**
 * Parse a manifest (JSON text or an already-parsed object). Returns undefined for invalid
 * JSON or a non-object; problems with individual members go to `warnings`.
 */
export function parseManifest(
  input: string | unknown,
  manifestUrl: string,
  documentUrl: string,
  warnings: string[] = [],
): WebManifest | undefined {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input.replace(/^﻿/, ''));
    } catch (err) {
      warnings.push(`manifest ${manifestUrl} is not valid JSON (${singleLine((err as Error).message, MANIFEST_TEXT_LIMITS.message)})`);
      return undefined;
    }
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push(`manifest ${manifestUrl} is not a JSON object`);
    return undefined;
  }
  const m = raw as Record<string, unknown>;

  let startUrl = documentUrl;
  if (typeof m.start_url === 'string' && m.start_url.trim() !== '') {
    const s = resolveUrl(m.start_url, manifestUrl);
    if (s && sameOrigin(s, documentUrl)) startUrl = s;
    else warnings.push(`manifest start_url ${quoted(m.start_url)} is not same-origin with the page; using the page URL`);
  }

  // Default scope: start URL with its last path segment removed.
  const startDir = new URL('.', startUrl).href;
  let scope = startDir;
  if (typeof m.scope === 'string' && m.scope.trim() !== '') {
    const s = resolveUrl(m.scope, manifestUrl);
    if (s && within(startUrl, s)) scope = s;
    else warnings.push(`manifest scope ${quoted(m.scope)} does not contain the start URL; ignoring it`);
  }

  const icons: IconCandidate[] = [];
  if (Array.isArray(m.icons)) {
    for (const ic of m.icons) {
      if (ic === null || typeof ic !== 'object') continue;
      const i = ic as Record<string, unknown>;
      if (typeof i.src !== 'string') continue;
      const src = resolveUrl(i.src, manifestUrl);
      if (!src) continue;
      const { sizes, anySize } = parseSizes(typeof i.sizes === 'string' ? i.sizes : undefined);
      const type = (typeof i.type === 'string' && i.type.trim() !== '' ? i.type.trim().toLowerCase() : undefined) ?? guessImageType(src);
      const purpose =
        typeof i.purpose === 'string' ? i.purpose.toLowerCase().split(/\s+/).filter(Boolean) : [];
      icons.push({ src, sizes, anySize, ...(type ? { type } : {}), purpose, source: 'manifest' });
    }
  }

  const out: WebManifest = {
    url: manifestUrl,
    startUrl,
    scope,
    categories: Array.isArray(m.categories)
      ? m.categories
          .filter((c): c is string => typeof c === 'string')
          .slice(0, MANIFEST_TEXT_LIMITS.categories)
          .map((c) => singleLine(c, MANIFEST_TEXT_LIMITS.category))
          .filter(Boolean)
      : [],
    icons,
  };
  const id = typeof m.id === 'string' ? resolveUrl(m.id, startUrl) : undefined;
  if (id) out.id = id;
  const name = text(m.name, MANIFEST_TEXT_LIMITS.name);
  if (name) out.name = name;
  const shortName = text(m.short_name, MANIFEST_TEXT_LIMITS.shortName);
  if (shortName) out.shortName = shortName;
  const description = text(m.description, MANIFEST_TEXT_LIMITS.description);
  if (description) out.description = description;
  const display = text(m.display, MANIFEST_TEXT_LIMITS.display);
  if (display) out.display = display;
  const themeColor = normalizeHexColor(m.theme_color);
  if (themeColor) out.themeColor = themeColor;
  const bg = normalizeHexColor(m.background_color);
  if (bg) out.backgroundColor = bg;
  return out;
}

/** `#abc` / `#AABBCC` / `#aabbccff` → `#aabbcc`; anything else → undefined. */
export function normalizeHexColor(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v.trim());
  if (!m) return undefined;
  let hex = m[1]!.toLowerCase();
  if (hex.length <= 4) hex = [...hex.slice(0, 3)].map((c) => c + c).join('');
  return `#${hex.slice(0, 6)}`;
}

// ---------------------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------------------

function isPng(c: IconCandidate): boolean {
  return c.type === 'image/png' || (c.type === undefined && /\.png(\?|#|$)/i.test(c.src));
}
function isSvg(c: IconCandidate): boolean {
  return c.type === 'image/svg+xml' || (c.type === undefined && /\.svgz?(\?|#|$)/i.test(c.src));
}
function maxSide(c: IconCandidate): number {
  return c.sizes.reduce((m, s) => Math.max(m, Math.min(s.width, s.height)), 0);
}
function isSquare(c: IconCandidate): boolean {
  return c.sizes.length === 0 || c.sizes.some((s) => s.width === s.height);
}

/**
 * Score an icon for use as a desktop icon. Higher is better; ≤ 0 means unusable.
 *   1. PNG of at least 192 px (closest to 256 first, larger is fine)
 *   2. SVG
 *   3. smaller PNGs, apple-touch-icons, PNGs of unknown size
 * Monochrome-only icons are skipped; maskable-only icons rank below "any" ones (they carry
 * a safe-zone margin and often a full-bleed background).
 */
export function scoreIcon(c: IconCandidate): number {
  const purposes = c.purpose.length === 0 ? ['any'] : c.purpose;
  if (!purposes.includes('any') && !purposes.includes('maskable')) return 0; // monochrome only
  const maskablePenalty = purposes.includes('any') ? 0 : 300;
  const sourceBonus = c.source === 'manifest' ? 5 : c.source === 'apple-touch-icon' ? 2 : 0;
  if (isPng(c)) {
    if (!isSquare(c)) return 1;
    const side = maxSide(c);
    if (side >= 192) return 1000 - Math.abs(256 - Math.min(side, 1024)) / 4 - maskablePenalty + sourceBonus;
    if (side > 0) return 300 + side - maskablePenalty + sourceBonus;
    return 250 - maskablePenalty + sourceBonus; // unknown size
  }
  if (isSvg(c)) return 800 - maskablePenalty + sourceBonus;
  return 0; // ico, webp, jpeg: not usable in the hicolor theme
}

/** Usable icons, best first. */
export function rankIcons(candidates: readonly IconCandidate[]): IconCandidate[] {
  const seen = new Set<string>();
  return candidates
    .map((c, i) => ({ c, i, s: scoreIcon(c) }))
    .filter(({ c, s }) => s > 0 && !seen.has(c.src) && (seen.add(c.src), true))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(({ c }) => c);
}

/** The best icon, or undefined. */
export function pickIcon(candidates: readonly IconCandidate[]): IconCandidate | undefined {
  return rankIcons(candidates)[0];
}

export type ImageKind = 'png' | 'svg';

export interface ImageInfo {
  kind: ImageKind;
  width?: number;
  height?: number;
}

/** Sniff PNG (with IHDR dimensions) or SVG from the bytes. Anything else → undefined. */
export function sniffImage(bytes: Uint8Array): ImageInfo | undefined {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 24 && sig.every((b, i) => bytes[i] === b)) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { kind: 'png', width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 2048)).replace(/^﻿/, '');
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) {
    return { kind: 'svg' };
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------
// Adapter guess, ids, drafts
// ---------------------------------------------------------------------------------------

/**
 * Guess the design-system adapter from page HTML and CSS:
 * Fluent 2 (`fui-FluentProvider`, `--colorNeutral…`) → fluent;
 * Material 3 / GM3 / Angular Material (`--md-sys-…`, `--gm3-sys-…`, `--mat-sys-…`) → material;
 * otherwise generic.
 */
export function guessAdapter(sources: readonly string[]): AdapterId {
  let fluent = 0;
  let material = 0;
  for (const s of sources) {
    if (/fui-FluentProvider/.test(s)) fluent += 3;
    fluent += Math.min(5, (s.match(/--colorNeutral[A-Z]/g) ?? []).length);
    if (/--colorBrand(Background|Foreground|Stroke)/.test(s)) fluent += 1;
    material += Math.min(5, (s.match(/--(?:md|gm3|mat)-sys-/g) ?? []).length);
    if (/--gm3-sys-color|--mat-sys-color|--md-sys-color/.test(s)) material += 1;
  }
  if (fluent === 0 && material === 0) return 'generic';
  return fluent >= material ? 'fluent' : 'material';
}

/** A config app id from a name: lower-case letters, digits and dashes, at most 41 characters. */
export function slugifyId(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 41)
    .replace(/-+$/, '');
}

/** An id from a host: `app.example.com` → `example`, `messages.google.com` → `messages-google`. */
export function idFromHost(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, '').split('.');
  if (parts.length > 2) parts.pop(); // drop the TLD
  else if (parts.length === 2) return slugifyId(parts[0]!);
  return slugifyId(parts.filter((p) => !['app', 'web', 'www'].includes(p)).join('-') || parts.join('-'));
}

/** `"Inbox (3) - Fastmail"` → `"Fastmail"`-ish: strip unread counts and pick the brand-looking part. */
export function cleanTitle(title: string): string {
  const t = title.replace(/^\(\d+\+?\)\s*/, '').replace(/\s*\(\d+\+?\)$/, '').trim();
  const parts = t.split(/\s+[|–—-]\s+|\s+[:·]\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length <= 1) return t;
  // The shortest segment is usually the brand ("Mail - Fastmail" → "Fastmail").
  return [...parts].sort((a, b) => a.length - b.length)[0]!;
}

const CATEGORY_GUESSES: Array<[RegExp, string[]]> = [
  [/(mail|inbox)\b/i, ['Network', 'Email']],
  [/\b(calendar|schedule)\b/i, ['Office', 'Calendar']],
  [/\b(chat|messages?|messaging|messenger|slack|discord|whatsapp|telegram|signal|matrix|element)\b/i, ['Network', 'InstantMessaging', 'Chat']],
  [/\b(meet|meeting|video ?call|zoom)\b/i, ['Network', 'VideoConference']],
  [/\b(notes?|docs?|wiki|notion)\b/i, ['Office']],
  [/\b(tasks?|todo|issues?|projects?|linear|jira)\b/i, ['Office', 'ProjectManagement']],
  [/\b(music|spotify|podcasts?)\b/i, ['AudioVideo', 'Audio']],
];

const MANIFEST_CATEGORY_MAP: Record<string, string[]> = {
  social: ['Network', 'Chat'],
  productivity: ['Office'],
  business: ['Office'],
  music: ['AudioVideo', 'Audio'],
  entertainment: ['AudioVideo'],
  news: ['Network', 'News'],
  finance: ['Office', 'Finance'],
  education: ['Education'],
  utilities: ['Utility'],
  developer: ['Development'],
  games: ['Game'],
};

export function guessCategories(name: string, manifestCategories: readonly string[] = []): string[] | undefined {
  for (const [re, cats] of CATEGORY_GUESSES) if (re.test(name)) return cats;
  for (const c of manifestCategories) {
    const cats = MANIFEST_CATEGORY_MAP[c.toLowerCase()];
    if (cats) return cats;
  }
  return undefined;
}

/** Drop analytics parameters (utm_*) from a start URL. */
export function cleanStartUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
    u.hash = u.hash === '#' ? '' : u.hash;
    return u.href;
  } catch {
    return url;
  }
}

export interface DraftInput {
  /** The URL the user typed. */
  inputUrl: string;
  /** Where the page fetch ended up after redirects (undefined if the fetch failed). */
  finalUrl?: string;
  head?: HtmlHead;
  manifest?: WebManifest;
  /** HTML and CSS text used to guess the adapter. */
  sniff?: readonly string[];
  overrides?: { id?: string; name?: string; adapter?: AdapterId };
}

export interface DraftResult {
  draft: AppPreset;
  /** Usable icons, best first. */
  icons: IconCandidate[];
  warnings: string[];
  /** How the adapter was chosen. */
  adapterReason: 'override' | 'sniffed' | 'default';
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const h = new URL(url).hostname;
    return h === '' ? undefined : h;
  } catch {
    return undefined;
  }
}

/** Pure: assemble an AppPreset draft from what discovery found. */
export function buildDraft(input: DraftInput): DraftResult {
  const warnings: string[] = [];
  const { head, manifest } = input;
  const finalHost = hostOf(input.finalUrl);
  const onAuthPage = finalHost !== undefined && finalHost !== hostOf(input.inputUrl) && isAuthHost(finalHost);
  if (onAuthPage) {
    warnings.push(`the page redirected to a sign-in page (${finalHost}); using the URL you gave as the start URL`);
  }
  const pageUrl = onAuthPage || !input.finalUrl ? input.inputUrl : input.finalUrl;

  const url = cleanStartUrl(manifest && !onAuthPage ? manifest.startUrl : pageUrl);
  const startHost = hostOf(url);

  let name = singleLine(input.overrides?.name ?? '', MANIFEST_TEXT_LIMITS.name) || undefined;
  if (!name && manifest) {
    name = manifest.name && manifest.name.length <= 32 ? manifest.name : (manifest.shortName ?? manifest.name);
  }
  if (!name && head && !onAuthPage) name = head.applicationName ?? (head.title ? cleanTitle(head.title) : undefined);
  // Whatever the source (manifest, meta tag, title, a parsed object handed in directly), the
  // name ends up in TOML, .desktop files, niri comments and terminal output: one clean line.
  name = name === undefined ? undefined : singleLine(name, MANIFEST_TEXT_LIMITS.name) || undefined;
  const nameFromHost = !name;
  if (!name) name = startHost ?? 'My App';

  let id = input.overrides?.id?.trim();
  if (!id && !nameFromHost) id = slugifyId(manifest?.shortName ?? name);
  if (!id) id = (startHost ? idFromHost(startHost) : '') || 'my-app';
  if (!/^[a-z0-9]/.test(id)) id = `app-${id}`.slice(0, 41);

  const domains: string[] = [];
  for (const h of [startHost, hostOf(manifest?.scope), onAuthPage ? undefined : finalHost]) {
    if (h && !domains.includes(h) && !isAuthHost(h)) domains.push(h);
  }

  let adapter: AdapterId;
  let adapterReason: DraftResult['adapterReason'];
  if (input.overrides?.adapter) {
    adapter = input.overrides.adapter;
    adapterReason = 'override';
  } else {
    adapter = onAuthPage ? 'generic' : guessAdapter(input.sniff ?? []);
    adapterReason = adapter === 'generic' ? 'default' : 'sniffed';
  }

  const icons = rankIcons([...(manifest?.icons ?? []), ...(onAuthPage ? [] : (head?.icons ?? []))]);
  // 'generic' is the default adapter: leave it out so the TOML stays minimal.
  const draft: AppPreset = { id, name, url, domains, ...(adapter !== 'generic' ? { adapters: [adapter] } : {}) };
  const description = singleLine(manifest?.description ?? (onAuthPage ? undefined : head?.description) ?? '', 200);
  if (description) draft.description = description;
  const themeColor = manifest?.themeColor ?? (onAuthPage ? undefined : normalizeHexColor(head?.themeColor));
  if (themeColor) draft.themeColor = themeColor;
  const categories = guessCategories(name, manifest?.categories);
  if (categories) draft.categories = categories;
  if (icons[0] && !icons[0].src.startsWith('data:')) draft.icon = icons[0].src;
  if (!manifest) warnings.push('no web app manifest found; the draft uses the page title and icons');
  if (icons.length === 0) warnings.push('no usable icon (PNG or SVG) found; `vitrine install` will use the Vitrine icon');
  return { draft, icons, warnings, adapterReason };
}

// ---------------------------------------------------------------------------------------
// Network wrappers (injected fetch)
// ---------------------------------------------------------------------------------------

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** A plain desktop Chrome UA; some sites serve a stripped page (or no manifest) to unknown agents. */
export const CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';

export interface FetchOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
  maxBytes?: number;
  accept?: string;
}

export interface Fetched {
  /** Final URL after redirects. */
  url: string;
  status: number;
  contentType: string;
  body: Uint8Array;
}

/** GET a URL with a timeout and a size cap. Rejects on network errors and non-2xx statuses. */
export async function fetchResource(url: string, opts: FetchOptions = {}): Promise<Fetched> {
  const f = opts.fetch ?? (globalThis.fetch as FetchLike);
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const maxBytes = opts.maxBytes ?? 4 * 1024 * 1024;
  const res = await f(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'user-agent': CHROME_UA,
      accept: opts.accept ?? '*/*',
      'accept-language': 'en-US,en;q=0.9',
    },
  });
  if (!res.ok) {
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > maxBytes) throw new Error(`${url} is too large (${declared} bytes)`);
  const body = new Uint8Array(await res.arrayBuffer());
  if (body.byteLength > maxBytes) throw new Error(`${url} is too large (${body.byteLength} bytes)`);
  return { url: res.url || url, status: res.status, contentType: (res.headers.get('content-type') ?? '').toLowerCase(), body };
}

function decodeText(b: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(b);
}

export interface Discovery extends DraftResult {
  finalUrl?: string;
  head?: HtmlHead;
  manifest?: WebManifest;
}

/**
 * Fetch a page, its manifest and (for the adapter guess) a few same-origin stylesheets,
 * then build a draft. Network failures become warnings; only an unusable input URL throws.
 */
export async function discoverApp(
  inputUrl: string,
  opts: FetchOptions & { overrides?: DraftInput['overrides']; maxStylesheets?: number } = {},
): Promise<Discovery> {
  let normalized = inputUrl.trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(normalized)) normalized = `https://${normalized}`;
  const u = new URL(normalized);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`not a web URL: ${inputUrl}`);
  normalized = u.href;

  const warnings: string[] = [];
  let finalUrl: string | undefined;
  let html = '';
  let head: HtmlHead | undefined;
  let manifest: WebManifest | undefined;
  const sniff: string[] = [];

  try {
    const page = await fetchResource(normalized, { ...opts, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' });
    finalUrl = page.url;
    html = decodeText(page.body);
    head = parseHtmlHead(html, finalUrl);
    sniff.push(html);
  } catch (err) {
    warnings.push(`could not fetch ${normalized}: ${(err as Error).message}`);
  }

  const docUrl = finalUrl ?? normalized;
  const manifestUrl = head?.manifestUrl;
  if (manifestUrl) {
    try {
      const res = await fetchResource(manifestUrl, { ...opts, maxBytes: 512 * 1024, accept: 'application/manifest+json,application/json;q=0.9,*/*;q=0.5' });
      manifest = parseManifest(decodeText(res.body), res.url, docUrl, warnings);
    } catch (err) {
      warnings.push(`could not fetch the manifest ${manifestUrl}: ${(err as Error).message}`);
    }
  }

  if (head && guessAdapter(sniff) === 'generic') {
    const max = opts.maxStylesheets ?? 3;
    const sheets = head.stylesheets
      .filter((s) => sameOrigin(s, docUrl) || /static|cdn|assets/.test(new URL(s).hostname))
      .slice(0, max);
    for (const sheet of sheets) {
      try {
        const res = await fetchResource(sheet, { ...opts, maxBytes: 3 * 1024 * 1024, accept: 'text/css,*/*;q=0.1' });
        sniff.push(decodeText(res.body));
        if (guessAdapter(sniff) !== 'generic') break;
      } catch {
        /* best effort */
      }
    }
  }

  const result = buildDraft({
    inputUrl: normalized,
    ...(finalUrl ? { finalUrl } : {}),
    ...(head ? { head } : {}),
    ...(manifest ? { manifest } : {}),
    sniff,
    ...(opts.overrides ? { overrides: opts.overrides } : {}),
  });
  result.warnings.unshift(...warnings);
  return { ...result, ...(finalUrl ? { finalUrl } : {}), ...(head ? { head } : {}), ...(manifest ? { manifest } : {}) };
}

/**
 * Icon candidates for an installed app: its manifest icons, then the page's icon links,
 * best first. Network failures are swallowed (empty list).
 */
export async function discoverIcons(pageUrl: string, opts: FetchOptions = {}): Promise<IconCandidate[]> {
  try {
    const page = await fetchResource(pageUrl, { ...opts, accept: 'text/html,*/*;q=0.8' });
    const finalHost = hostOf(page.url);
    // Redirected to a sign-in page: its icons are the identity provider's, not the app's.
    if (finalHost && finalHost !== hostOf(pageUrl) && isAuthHost(finalHost)) return [];
    const head = parseHtmlHead(decodeText(page.body), page.url);
    let manifestIcons: IconCandidate[] = [];
    if (head.manifestUrl) {
      try {
        const res = await fetchResource(head.manifestUrl, {
          ...opts,
          maxBytes: 512 * 1024,
          accept: 'application/manifest+json,application/json;q=0.9,*/*;q=0.5',
        });
        manifestIcons = parseManifest(decodeText(res.body), res.url, page.url)?.icons ?? [];
      } catch {
        /* fall through to page icons */
      }
    }
    return rankIcons([...manifestIcons, ...head.icons]);
  } catch {
    return [];
  }
}

export interface DownloadedIcon {
  url: string;
  bytes: Uint8Array;
  info: ImageInfo;
}

/** Download the first candidate that really is a PNG or SVG (tries at most `limit`). */
export async function downloadIcon(
  candidates: readonly (IconCandidate | string)[],
  opts: FetchOptions & { limit?: number } = {},
): Promise<{ icon?: DownloadedIcon; errors: string[] }> {
  const errors: string[] = [];
  for (const c of candidates.slice(0, opts.limit ?? 4)) {
    const src = typeof c === 'string' ? c : c.src;
    try {
      let bytes: Uint8Array;
      let url = src;
      if (src.startsWith('data:')) {
        const m = /^data:[^,]*?(;base64)?,(.*)$/s.exec(src);
        if (!m) throw new Error('bad data: URL');
        bytes = m[1] ? Buffer.from(m[2]!, 'base64') : new TextEncoder().encode(decodeURIComponent(m[2]!));
      } else {
        const res = await fetchResource(src, { ...opts, maxBytes: 2 * 1024 * 1024, accept: 'image/png,image/svg+xml,image/*;q=0.8' });
        bytes = res.body;
        url = res.url;
      }
      const info = sniffImage(bytes);
      if (!info) {
        errors.push(`${src}: not a PNG or SVG`);
        continue;
      }
      return { icon: { url, bytes, info }, errors };
    } catch (err) {
      errors.push(`${src}: ${(err as Error).message}`);
    }
  }
  return { errors };
}

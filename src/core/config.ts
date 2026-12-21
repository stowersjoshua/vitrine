/**
 * Load ~/.config/vitrine/config.toml into a fully resolved VitrineConfig.
 *
 * - The TOML uses kebab-case keys (`keep-alive`); fields in types.ts are camelCase.
 * - Per app, values merge as: base app defaults → built-in preset → the user's `[apps.<id>]`.
 *   A table named after a preset (or with `preset = "<id>"`) starts from that preset.
 * - Every built-in preset is always present unless the user sets `enabled = false`.
 * - Nothing here throws on a bad config: problems become warnings and the affected value
 *   falls back to its default. A missing file is normal and produces no warning.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { domainToASCII } from 'node:url';
import { parse as parseToml, stringify as stringifyToml, TomlError } from 'smol-toml';
import type {
  AdapterId,
  AppPreset,
  AppSpec,
  NiriAppRules,
  NiriSettings,
  PaletteSourceKind,
  ProfileSpec,
  ThemeSettings,
  VitrineConfig,
  WaybarSettings,
} from './types';
import { configDir, configFile, expandHome, niriConfigDir, type Env, type PathOptions } from './paths';
import { hostMatchesAny, LAB_APP_ID, VITRINE_SCHEME } from './links';
import { compileBadgePattern } from './title';
import { compileOfflineTitle } from './offline';
import { validateBindKey } from './bindkey';
import { hasUnsafeChars, singleLine } from './text';
import { DEFAULT_WAYBAR, formatPlaceholders, WAYBAR_PLACEHOLDERS } from './waybar';
import { getPreset, PRESETS } from '../presets';

// ---------------------------------------------------------------------------------------
// Defaults and limits
// ---------------------------------------------------------------------------------------

export const APP_ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

export function isValidAppId(id: string): boolean {
  return APP_ID_RE.test(id);
}

export const LIMITS = Object.freeze({
  opacity: [0.15, 1] as const,
  radius: [0, 48] as const,
  zoom: [0.25, 5] as const,
  delayMs: [0, 60_000] as const,
});

/** Default pause between two launches of `vitrine up`, in milliseconds. */
export const DEFAULT_PROFILE_DELAY_MS = 400;

export { DEFAULT_WAYBAR };

export const DEFAULT_THEME: ThemeSettings = Object.freeze({
  source: 'auto',
  scheme: 'auto',
  opacity: 0.78,
  radius: 10,
  fallback: 'vitrine-dusk',
  watch: true,
});

/** niri defaults for a given environment (rulesFile depends on XDG_CONFIG_HOME / VITRINE_HOME). */
export function defaultNiri(o?: PathOptions): NiriSettings {
  return { cornerRadius: 14, blur: true, xray: true, rulesFile: path.join(niriConfigDir(o), 'vitrine.kdl') };
}

export const DEFAULT_NIRI: NiriSettings = Object.freeze(defaultNiri());

/** What every app starts from, before its preset and the user's table. */
export const APP_DEFAULTS: Readonly<Omit<AppSpec, 'id' | 'name' | 'url'>> = Object.freeze<Omit<AppSpec, 'id' | 'name' | 'url'>>({
  domains: [],
  authDomains: [],
  adapters: ['generic'],
  css: [],
  theming: true,
  userAgent: 'chrome',
  permissions: ['notifications', 'clipboard-sanitized-write'],
  tray: false,
  keepAlive: false,
  categories: ['Network'],
  zoom: 1,
  spellcheck: ['en-US'],
  niri: {},
});

const PALETTE_SOURCES: readonly PaletteSourceKind[] = ['auto', 'matugen', 'wallust', 'pywal', 'file', 'portal', 'builtin'];
const SCHEMES = ['auto', 'dark', 'light'] as const;
const ADAPTERS: readonly AdapterId[] = ['fluent', 'material', 'generic', 'none'];

/** Electron permission names (session.setPermissionRequestHandler). Unknown names warn but are kept. */
export const KNOWN_PERMISSIONS: readonly string[] = Object.freeze([
  'clipboard-read',
  'clipboard-sanitized-write',
  'display-capture',
  'fileSystem',
  'fullscreen',
  'geolocation',
  'hid',
  'idle-detection',
  'keyboardLock',
  'media',
  'mediaKeySystem',
  'midi',
  'midiSysex',
  'notifications',
  'openExternal',
  'pointerLock',
  'serial',
  'speaker-selection',
  'storage-access',
  'top-level-storage-access',
  'usb',
  'window-management',
]);

// ---------------------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------------------

const THEME_FIELDS = {
  source: 'source',
  file: 'file',
  scheme: 'scheme',
  opacity: 'opacity',
  radius: 'radius',
  font: 'font',
  'mono-font': 'monoFont',
  fallback: 'fallback',
  watch: 'watch',
} as const satisfies Record<string, keyof ThemeSettings>;

const NIRI_FIELDS = {
  'corner-radius': 'cornerRadius',
  blur: 'blur',
  xray: 'xray',
  'rules-file': 'rulesFile',
} as const satisfies Record<string, keyof NiriSettings>;

const APP_NIRI_FIELDS = {
  'column-width': 'columnWidth',
  workspace: 'workspace',
  floating: 'floating',
  blur: 'blur',
  bind: 'bind',
} as const satisfies Record<string, keyof NiriAppRules>;

const WAYBAR_FIELDS = {
  format: 'format',
  'format-idle': 'formatIdle',
  icons: 'icons',
} as const satisfies Record<string, keyof WaybarSettings>;

const PROFILE_FIELDS = {
  apps: 'apps',
  'delay-ms': 'delayMs',
  focus: 'focus',
} as const satisfies Record<string, Exclude<keyof ProfileSpec, 'name'>>;

/** TOML key → AppSpec field, for every AppSpec field except id (the table name). */
const APP_FIELDS = {
  name: 'name',
  url: 'url',
  domains: 'domains',
  'auth-domains': 'authDomains',
  adapter: 'adapters',
  css: 'css',
  'inline-css': 'inlineCss',
  opacity: 'opacity',
  theming: 'theming',
  'user-agent': 'userAgent',
  permissions: 'permissions',
  tray: 'tray',
  'keep-alive': 'keepAlive',
  'badge-pattern': 'badgePattern',
  'badge-selector': 'badgeSelector',
  'badge-attribute': 'badgeAttribute',
  'offline-title': 'offlineTitle',
  icon: 'icon',
  description: 'description',
  categories: 'categories',
  zoom: 'zoom',
  spellcheck: 'spellcheck',
  'theme-color': 'themeColor',
  niri: 'niri',
} as const satisfies Record<string, Exclude<keyof AppSpec, 'id'>>;

/** Every key the config understands, per table. Used for "did you mean" and the schema test. */
export const CONFIG_KEYS = Object.freeze({
  root: ['theme', 'niri', 'apps', 'waybar', 'profiles'] as readonly string[],
  theme: Object.keys(THEME_FIELDS) as readonly string[],
  niri: Object.keys(NIRI_FIELDS) as readonly string[],
  waybar: Object.keys(WAYBAR_FIELDS) as readonly string[],
  profile: Object.keys(PROFILE_FIELDS) as readonly string[],
  /** `adapters` is accepted as an alias of `adapter`; `preset` and `enabled` are config-only. */
  app: [...Object.keys(APP_FIELDS), 'adapters', 'preset', 'enabled'] as readonly string[],
  appNiri: Object.keys(APP_NIRI_FIELDS) as readonly string[],
});

// ---------------------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------------------

/** Levenshtein edit distance. */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = cur;
  }
  return prev[b.length]!;
}

function kebab(key: string): string {
  return key
    .replace(/_/g, '-')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
}

/** The closest candidate to `input`, or undefined when nothing is close enough. */
export function didYouMean(input: string, candidates: readonly string[]): string | undefined {
  const needle = kebab(input.trim());
  if (needle === '') return undefined;
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const c of candidates) {
    const d = levenshtein(needle, c.toLowerCase());
    if (d < bestDistance) {
      best = c;
      bestDistance = d;
    }
  }
  const limit = Math.max(1, Math.floor(needle.length / 3));
  if (best !== undefined && bestDistance <= limit) return best;
  if (needle.length >= 4) return candidates.find((c) => c.includes(needle) || needle.includes(c));
  return undefined;
}

function hint(input: string, candidates: readonly string[]): string {
  const s = didYouMean(input, candidates);
  return s === undefined ? '' : ` (did you mean "${s}"?)`;
}

/**
 * The tables an unknown key really belongs to, e.g. `corner-radius` under [theme] → "[niri]",
 * `opacity` at the top level → "[theme] or [apps.<id>]". Empty when it belongs nowhere else.
 * (`where` is the table the key was found in; `known` that table's keys.)
 */
export function misplacedKeyHome(where: string, key: string, known: readonly string[]): string {
  const k = kebab(key.trim());
  const appId = /^apps\.("[^"]*"|[^.]+)/.exec(where)?.[1];
  const app = appId ? `apps.${appId}` : 'apps.<id>';
  const sections: Array<[label: string, keys: readonly string[]]> = [
    ['[theme]', CONFIG_KEYS.theme],
    ['[niri]', CONFIG_KEYS.niri],
    [`[${app}]`, CONFIG_KEYS.app],
    [`[${app}.niri]`, CONFIG_KEYS.appNiri],
    ['[waybar]', CONFIG_KEYS.waybar],
    ['[profiles.<name>]', CONFIG_KEYS.profile],
  ];
  const homes = sections.filter(([, keys]) => keys !== known && keys.includes(k)).map(([label]) => label);
  return homes.join(' or ');
}

// ---------------------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------------------

type Table = Record<string, unknown>;

function isTable(v: unknown): v is Table {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date);
}

function describe(v: unknown): string {
  if (Array.isArray(v)) return 'an array';
  if (v instanceof Date) return 'a date';
  if (isTable(v)) return 'a table';
  if (typeof v === 'string') return `the string ${JSON.stringify(v)}`;
  return `${typeof v} ${String(v)}`;
}

function keyPath(parent: string, key: string): string {
  const k = /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
  return parent === '' ? k : `${parent}.${k}`;
}

class Ctx {
  readonly warnings: string[] = [];
  constructor(
    readonly pathOpts: PathOptions,
    /** Directory relative paths in the config are resolved against. */
    readonly baseDir: string,
  ) {}

  warn(where: string, message: string): void {
    this.warnings.push(where === '' ? message : `${where}: ${message}`);
  }

  /** A table's entries under their canonical keys; unknown keys warn and are dropped. */
  entries(where: string, table: Table, known: readonly string[]): Array<[key: string, value: unknown, where: string]> {
    const out: Array<[string, unknown, string]> = [];
    const seen = new Set<string>();
    for (const [raw, value] of Object.entries(table)) {
      const w = keyPath(where, raw);
      let key = raw;
      if (!known.includes(key)) {
        const k = kebab(raw);
        if (!known.includes(k)) {
          const home = misplacedKeyHome(where, raw, known);
          this.warn(w, home ? `unknown key here; "${k}" belongs under ${home}` : `unknown key${hint(raw, known)}`);
          continue;
        }
        this.warn(w, `keys are kebab-case; read as "${k}"`);
        key = k;
      }
      if (seen.has(key)) {
        this.warn(w, `"${key}" is set twice; ignoring this one`);
        continue;
      }
      seen.add(key);
      out.push([key, value, w]);
    }
    return out;
  }

  string(where: string, v: unknown): string | undefined {
    if (typeof v === 'string') return v;
    this.warn(where, `expected a string, got ${describe(v)}`);
    return undefined;
  }

  nonEmpty(where: string, v: unknown): string | undefined {
    const s = this.string(where, v);
    if (s === undefined) return undefined;
    if (s.trim() === '') {
      this.warn(where, 'must not be empty');
      return undefined;
    }
    return s.trim();
  }

  bool(where: string, v: unknown): boolean | undefined {
    if (typeof v === 'boolean') return v;
    this.warn(where, `expected true or false, got ${describe(v)}`);
    return undefined;
  }

  number(where: string, v: unknown): number | undefined {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    this.warn(where, `expected a number, got ${describe(v)}`);
    return undefined;
  }

  clamped(where: string, v: unknown, [min, max]: readonly [number, number]): number | undefined {
    const n = this.number(where, v);
    if (n === undefined) return undefined;
    if (n < min || n > max) {
      const c = Math.min(max, Math.max(min, n));
      this.warn(where, `${n} is outside ${min}–${max}; using ${c}`);
      return c;
    }
    return n;
  }

  oneOf<T extends string>(where: string, v: unknown, allowed: readonly T[]): T | undefined {
    const s = this.string(where, v);
    if (s === undefined) return undefined;
    if ((allowed as readonly string[]).includes(s)) return s as T;
    this.warn(where, `${JSON.stringify(s)} is not one of ${allowed.map((a) => `"${a}"`).join(', ')}${hint(s, allowed)}`);
    return undefined;
  }

  /** A string or an array of strings; non-string items warn and are dropped. */
  stringList(where: string, v: unknown): string[] | undefined {
    if (typeof v === 'string') return v.trim() === '' ? [] : [v];
    if (!Array.isArray(v)) {
      this.warn(where, `expected a list of strings, got ${describe(v)}`);
      return undefined;
    }
    const out: string[] = [];
    v.forEach((item, i) => {
      if (typeof item === 'string') {
        if (item.trim() !== '') out.push(item.trim());
      } else this.warn(`${where}[${i}]`, `expected a string, got ${describe(item)}`);
    });
    return out;
  }

  /** Expand `~` and resolve relative paths against `base` (default: the config directory). */
  resolvePath(p: string, base = this.baseDir): string {
    const expanded = expandHome(p.trim(), this.pathOpts);
    return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(base, expanded);
  }
}

const URL_LIKE = /^[a-z][a-z0-9+.-]*:/i;
const HOST_LABEL = '[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?';
const HOST_PATTERN_RE = new RegExp(`^(?:\\*\\.|\\.)?${HOST_LABEL}(?:\\.${HOST_LABEL})*$`);
const IPV6_RE = /^\[[0-9a-f:.]+\]$/;

/** Normalise one domain pattern; returns undefined (after warning) when it can't be used. */
function hostPattern(ctx: Ctx, where: string, raw: string): string | undefined {
  let p = raw.trim().toLowerCase();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/.exec(p);
  if (scheme) p = scheme[1]!;
  p = p.split(/[/?#]/)[0]!.replace(/^[^@]*@/, '');
  if (!IPV6_RE.test(p)) p = p.replace(/:\d+$/, '');
  p = p.replace(/\.+$/, '');
  if (/[^\x00-\x7f]/.test(p)) {
    const prefix = /^(\*\.|\.)/.exec(p)?.[0] ?? '';
    const ascii = domainToASCII(p.slice(prefix.length));
    if (ascii) p = prefix + ascii;
  }
  if (!HOST_PATTERN_RE.test(p) && !IPV6_RE.test(p)) {
    const why = p.includes('*')
      ? 'a wildcard is only allowed as a leading "*." (subdomains) or "." (domain and subdomains)'
      : 'not a host name';
    ctx.warn(where, `${JSON.stringify(raw)} is ${why}; ignoring it`);
    return undefined;
  }
  if (p !== raw.trim().toLowerCase()) ctx.warn(where, `${JSON.stringify(raw)} should be a host pattern; using "${p}"`);
  return p;
}

function hostList(ctx: Ctx, where: string, v: unknown): string[] | undefined {
  const list = ctx.stringList(where, v);
  if (!list) return undefined;
  const out: string[] = [];
  list.forEach((item, i) => {
    const p = hostPattern(ctx, `${where}[${i}]`, item);
    if (p !== undefined && !out.includes(p)) out.push(p);
  });
  return out;
}

/** Validate a start URL. Bare hosts ("example.com/app") are accepted as https with a warning. */
function startUrl(ctx: Ctx, where: string, raw: string, id: string): string | undefined {
  let s = raw.trim();
  if (!URL_LIKE.test(s) && /^[a-z0-9.-]+\.[a-z]{2,}(?:[:/?#]|$)/i.test(s)) {
    ctx.warn(where, `${JSON.stringify(raw)} has no scheme; using "https://${s}"`);
    s = `https://${s}`;
  }
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    ctx.warn(where, `${JSON.stringify(raw)} is not a valid URL`);
    return undefined;
  }
  if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  if (u.protocol === VITRINE_SCHEME && id === LAB_APP_ID) return u.href;
  ctx.warn(where, `${JSON.stringify(raw)} must be an http(s) URL`);
  return undefined;
}

function adapterList(ctx: Ctx, where: string, v: unknown): AdapterId[] | undefined {
  const list = ctx.stringList(where, v);
  if (!list) return undefined;
  const out: AdapterId[] = [];
  list.forEach((item, i) => {
    const a = ctx.oneOf(Array.isArray(v) ? `${where}[${i}]` : where, item.toLowerCase(), ADAPTERS);
    if (a !== undefined && !out.includes(a)) out.push(a);
  });
  if (out.includes('none')) {
    if (out.length > 1) ctx.warn(where, '"none" disables the other adapters listed with it');
    return [];
  }
  return out;
}

function themeColor(ctx: Ctx, where: string, v: unknown): string | undefined {
  const s = ctx.string(where, v);
  if (s === undefined) return undefined;
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s.trim());
  if (!m) {
    ctx.warn(where, `${JSON.stringify(s)} is not a colour like "#0f6cbd"`);
    return undefined;
  }
  const hex = m[1]!.toLowerCase();
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`;
}

function titleCase(id: string): string {
  return id
    .split('-')
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ');
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 41) || 'my-app'
  );
}

// ---------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------

function parseTheme(ctx: Ctx, raw: unknown): ThemeSettings {
  const t: ThemeSettings = { ...DEFAULT_THEME };
  if (raw === undefined) return t;
  if (!isTable(raw)) {
    ctx.warn('theme', `expected a [theme] table, got ${describe(raw)}`);
    return t;
  }
  for (const [key, v, w] of ctx.entries('theme', raw, CONFIG_KEYS.theme)) {
    switch (key) {
      case 'source': {
        const s = ctx.oneOf(w, v, PALETTE_SOURCES);
        if (s !== undefined) t.source = s;
        break;
      }
      case 'file': {
        const s = ctx.string(w, v);
        if (s !== undefined) {
          if (s.trim() === '') delete t.file;
          else t.file = ctx.resolvePath(s);
        }
        break;
      }
      case 'scheme': {
        const s = ctx.oneOf(w, v, SCHEMES);
        if (s !== undefined) t.scheme = s;
        break;
      }
      case 'opacity': {
        const n = ctx.clamped(w, v, LIMITS.opacity);
        if (n !== undefined) t.opacity = n;
        break;
      }
      case 'radius': {
        const n = ctx.clamped(w, v, LIMITS.radius);
        if (n !== undefined) t.radius = n;
        break;
      }
      case 'font':
      case 'mono-font': {
        const field = key === 'font' ? 'font' : 'monoFont';
        const s = ctx.string(w, v);
        if (s !== undefined) {
          if (s.trim() === '') delete t[field];
          else t[field] = s.trim();
        }
        break;
      }
      case 'fallback': {
        const s = ctx.nonEmpty(w, v);
        if (s !== undefined) t.fallback = s;
        break;
      }
      case 'watch': {
        const b = ctx.bool(w, v);
        if (b !== undefined) t.watch = b;
        break;
      }
    }
  }
  if (t.source === 'file' && !t.file) {
    ctx.warn('theme.source', '"file" needs theme.file to be set; using "auto"');
    t.source = 'auto';
  }
  return t;
}

function parseNiri(ctx: Ctx, raw: unknown): NiriSettings {
  const n = defaultNiri(ctx.pathOpts);
  if (raw === undefined) return n;
  if (!isTable(raw)) {
    ctx.warn('niri', `expected a [niri] table, got ${describe(raw)}`);
    return n;
  }
  for (const [key, v, w] of ctx.entries('niri', raw, CONFIG_KEYS.niri)) {
    switch (key) {
      case 'corner-radius': {
        const r = ctx.number(w, v);
        if (r !== undefined) {
          if (r < 0) ctx.warn(w, 'must not be negative');
          else n.cornerRadius = r;
        }
        break;
      }
      case 'blur':
      case 'xray': {
        const b = ctx.bool(w, v);
        if (b !== undefined) n[key] = b;
        break;
      }
      case 'rules-file': {
        const s = ctx.nonEmpty(w, v);
        if (s !== undefined) n.rulesFile = ctx.resolvePath(s, niriConfigDir(ctx.pathOpts));
        break;
      }
    }
  }
  return n;
}

function parseAppNiri(ctx: Ctx, where: string, raw: unknown, rules: NiriAppRules): void {
  if (!isTable(raw)) {
    ctx.warn(where, `expected a table ([${where}] or niri = { ... }), got ${describe(raw)}`);
    return;
  }
  for (const [key, v, w] of ctx.entries(where, raw, CONFIG_KEYS.appNiri)) {
    switch (key) {
      case 'column-width': {
        const n = ctx.number(w, v);
        if (n !== undefined) {
          if (n > 0 && n <= 1) rules.columnWidth = n;
          else ctx.warn(w, `${n} must be a fraction of the output width, above 0 and at most 1 (e.g. 0.5)`);
        }
        break;
      }
      case 'workspace': {
        const s = ctx.string(w, v);
        if (s !== undefined) {
          if (s.trim() === '') delete rules.workspace;
          else rules.workspace = s.trim();
        }
        break;
      }
      case 'floating':
      case 'blur': {
        const b = ctx.bool(w, v);
        if (b !== undefined) rules[key] = b;
        break;
      }
      case 'bind': {
        const s = ctx.string(w, v);
        if (s === undefined) break;
        if (s.trim() === '') {
          delete rules.bind;
          break;
        }
        const check = validateBindKey(s);
        if (check.ok) rules.bind = check.key;
        else ctx.warn(w, `${check.reason}; ignored`);
        break;
      }
    }
  }
}

function fromPreset(preset: AppPreset, id: string): AppSpec {
  const base = structuredClone(APP_DEFAULTS) as Omit<AppSpec, 'id' | 'name' | 'url'>;
  const p = structuredClone(preset);
  return { ...base, ...p, id, niri: { ...base.niri, ...p.niri } };
}

function baseApp(id: string): AppSpec {
  return { ...(structuredClone(APP_DEFAULTS) as Omit<AppSpec, 'id' | 'name' | 'url'>), id, name: titleCase(id), url: '' };
}

type OptionalStringField = 'inlineCss' | 'badgePattern' | 'badgeSelector' | 'badgeAttribute' | 'offlineTitle' | 'icon' | 'description';

/** Longest app name and description kept; longer ones are cut (with "…"). */
export const APP_NAME_MAX = 64;
export const APP_DESCRIPTION_MAX = 300;

/**
 * One line of plain text for a name or description that ends up in .desktop files, KDL
 * comments, window titles and notifications: control characters and newlines become spaces,
 * escape sequences and bidi controls go, whitespace collapses, and it is cut to `max`
 * characters. Warns when that changed more than the surrounding whitespace.
 */
function cleanLine(ctx: Ctx, where: string, s: string, max: number): string {
  const out = singleLine(s, max);
  if (hasUnsafeChars(s)) ctx.warn(where, 'control characters or line breaks removed');
  else if (Array.from(singleLine(s)).length > max) ctx.warn(where, `longer than ${max} characters; shortened`);
  return out;
}

type Entries = ReturnType<Ctx['entries']>;

/** Apply the user's `[apps.<id>]` entries onto `app` (mutates and returns it). */
function applyAppTable(ctx: Ctx, where: string, app: AppSpec, entries: Entries): AppSpec {
  const keys = new Set(entries.map(([k]) => k));
  if (keys.has('adapter') && keys.has('adapters')) ctx.warn(where, 'set either "adapter" or "adapters", not both');
  const setOptional = (field: OptionalStringField, w: string, v: unknown, transform?: (s: string) => string | undefined) => {
    const s = ctx.string(w, v);
    if (s === undefined) return;
    if (s.trim() === '') {
      delete app[field];
      return;
    }
    const value = transform ? transform(s) : s;
    if (value !== undefined) app[field] = value;
  };

  for (const [key, v, w] of entries) {
    switch (key) {
      case 'preset':
      case 'enabled':
        break; // handled by buildConfig
      case 'name': {
        const s = ctx.nonEmpty(w, v);
        if (s === undefined) break;
        const name = cleanLine(ctx, w, s, APP_NAME_MAX);
        if (name !== '') app.name = name;
        else ctx.warn(w, 'has no visible characters; using the default name');
        break;
      }
      case 'url': {
        const s = ctx.string(w, v);
        const u = s === undefined ? undefined : startUrl(ctx, w, s, app.id);
        if (u !== undefined) app.url = u;
        break;
      }
      case 'domains':
      case 'auth-domains': {
        const list = hostList(ctx, w, v);
        if (list) app[key === 'domains' ? 'domains' : 'authDomains'] = list;
        break;
      }
      case 'adapter':
      case 'adapters': {
        const list = adapterList(ctx, w, v);
        if (list) app.adapters = list;
        break;
      }
      case 'css': {
        const list = ctx.stringList(w, v);
        if (!list) break;
        const files: string[] = [];
        list.forEach((p, i) => {
          const wi = Array.isArray(v) ? `${w}[${i}]` : w;
          // Only local files: the main process reads entries from disk, and remote CSS would
          // be a security and privacy risk (it styles signed-in pages, and its server would
          // see every launch).
          if (URL_LIKE.test(p) && !/^[a-z]:[\\/]/i.test(p)) {
            ctx.warn(
              wi,
              /^file:/i.test(p)
                ? `${JSON.stringify(p)} is a URL; css takes file paths, so write it without "file://". Ignoring it`
                : `${JSON.stringify(p)} is a URL; css takes local files only, because remote CSS is a security and privacy risk. Download it and list the file instead. Ignoring it`,
            );
            return;
          }
          files.push(ctx.resolvePath(p));
        });
        app.css = files;
        break;
      }
      case 'inline-css':
        setOptional('inlineCss', w, v);
        break;
      case 'opacity': {
        const n = ctx.clamped(w, v, LIMITS.opacity);
        if (n !== undefined) app.opacity = n;
        break;
      }
      case 'theming':
      case 'tray':
      case 'keep-alive': {
        const b = ctx.bool(w, v);
        if (b !== undefined) app[key === 'keep-alive' ? 'keepAlive' : key] = b;
        break;
      }
      case 'user-agent': {
        const s = ctx.nonEmpty(w, v);
        if (s !== undefined) app.userAgent = s;
        break;
      }
      case 'permissions': {
        const list = ctx.stringList(w, v);
        if (!list) break;
        list.forEach((p, i) => {
          if (!KNOWN_PERMISSIONS.includes(p)) {
            ctx.warn(`${w}[${i}]`, `unknown permission ${JSON.stringify(p)}${hint(p, KNOWN_PERMISSIONS)}; passing it on anyway`);
          }
        });
        app.permissions = [...new Set(list)];
        break;
      }
      case 'badge-pattern':
        setOptional('badgePattern', w, v, (s) => {
          if (compileBadgePattern(s)) return s;
          ctx.warn(w, `${JSON.stringify(s)} is not a valid regular expression; using the default title patterns`);
          return undefined;
        });
        break;
      case 'badge-selector':
        setOptional('badgeSelector', w, v, (s) => {
          const t = s.trim();
          if (t.length <= 300) return t;
          ctx.warn(w, 'is longer than 300 characters; ignored');
          return undefined;
        });
        break;
      case 'badge-attribute':
        setOptional('badgeAttribute', w, v, (s) => {
          const t = s.trim();
          if (/^[a-z][a-z0-9_:.-]{0,63}$/i.test(t)) return t;
          ctx.warn(w, `${JSON.stringify(s)} is not an attribute name; reading the element's text`);
          return undefined;
        });
        break;
      case 'offline-title':
        setOptional('offlineTitle', w, v, (s) => {
          if (compileOfflineTitle(s)) return s;
          ctx.warn(w, `${JSON.stringify(s)} is not a valid regular expression; offline recovery is off`);
          return undefined;
        });
        break;
      case 'icon':
        setOptional('icon', w, v, (s) => {
          const t = expandHome(s.trim(), ctx.pathOpts);
          return t.startsWith('./') || t.startsWith('../') ? path.resolve(ctx.baseDir, t) : t;
        });
        break;
      case 'description':
        setOptional('description', w, v, (s) => cleanLine(ctx, w, s, APP_DESCRIPTION_MAX) || undefined);
        break;
      case 'categories': {
        const list = ctx.stringList(w, v);
        if (list) app.categories = [...new Set(list.map((c) => c.replace(/;/g, '').trim()).filter(Boolean))];
        break;
      }
      case 'zoom': {
        const n = ctx.clamped(w, v, LIMITS.zoom);
        if (n !== undefined) app.zoom = n;
        break;
      }
      case 'spellcheck': {
        if (typeof v === 'boolean') {
          app.spellcheck = v ? [...APP_DEFAULTS.spellcheck] : [];
          break;
        }
        const list = ctx.stringList(w, v);
        if (list) app.spellcheck = [...new Set(list)];
        break;
      }
      case 'theme-color': {
        if (v === '') {
          delete app.themeColor;
          break;
        }
        const c = themeColor(ctx, w, v);
        if (c !== undefined) app.themeColor = c;
        break;
      }
      case 'niri':
        parseAppNiri(ctx, w, v, app.niri);
        break;
    }
  }
  return app;
}

/** Final checks once all layers are merged. Returns null when the app can't be used. */
function finalizeApp(ctx: Ctx, where: string, app: AppSpec): AppSpec | null {
  if (app.url === '') {
    ctx.warn(where, `needs a url, e.g. url = "https://example.com/"; skipping this app`);
    return null;
  }
  const u = new URL(app.url);
  if (u.protocol === VITRINE_SCHEME && app.id !== LAB_APP_ID) {
    ctx.warn(where, `vitrine: URLs are reserved for the built-in "${LAB_APP_ID}" app; skipping this app`);
    return null;
  }
  // The start page must count as inside the app, or it would open in the browser.
  if (u.hostname !== '' && !hostMatchesAny(u.hostname, app.domains)) app.domains = [u.hostname, ...app.domains];
  return app;
}

/** Why an app id can't be used in a profile or icon table, or undefined when it can. */
function unknownApp(id: string, apps: Readonly<Record<string, AppSpec>>): string | undefined {
  if (Object.hasOwn(apps, id)) return undefined;
  if (getPreset(id)) return `"${id}" is disabled (enabled = false)`;
  return `unknown app ${JSON.stringify(id)}${hint(id, Object.keys(apps))}`;
}

/** Warn about `{…}` placeholders a waybar format doesn't understand (the format is kept). */
function checkPlaceholders(ctx: Ctx, where: string, format: string, apps: Readonly<Record<string, AppSpec>>): void {
  const known = [...WAYBAR_PLACEHOLDERS, ...Object.keys(apps)];
  for (const name of formatPlaceholders(format)) {
    if (!known.includes(name)) {
      ctx.warn(where, `unknown placeholder {${name}}${hint(name, known)}; use {total}, {apps} or {<app id>}`);
    }
  }
}

function parseWaybar(ctx: Ctx, raw: unknown, apps: Readonly<Record<string, AppSpec>>): WaybarSettings {
  const w: WaybarSettings = { format: DEFAULT_WAYBAR.format, formatIdle: DEFAULT_WAYBAR.formatIdle, icons: {} };
  if (raw === undefined) return w;
  if (!isTable(raw)) {
    ctx.warn('waybar', `expected a [waybar] table, got ${describe(raw)}`);
    return w;
  }
  for (const [key, v, where] of ctx.entries('waybar', raw, CONFIG_KEYS.waybar)) {
    switch (key) {
      case 'format':
      case 'format-idle': {
        const s = ctx.string(where, v);
        if (s === undefined) break;
        checkPlaceholders(ctx, where, s, apps);
        w[key === 'format' ? 'format' : 'formatIdle'] = s;
        break;
      }
      case 'icons': {
        if (!isTable(v)) {
          ctx.warn(where, `expected a table such as icons = { outlook = "✉" }, got ${describe(v)}`);
          break;
        }
        for (const [id, glyph] of Object.entries(v)) {
          const wi = keyPath(where, id);
          const why = unknownApp(id, apps);
          if (why) {
            ctx.warn(wi, `${why}; ignoring its icon`);
            continue;
          }
          const s = ctx.string(wi, glyph);
          if (s !== undefined && s.trim() !== '') w.icons[id] = s.trim();
        }
        break;
      }
    }
  }
  return w;
}

function parseProfiles(ctx: Ctx, raw: unknown, apps: Readonly<Record<string, AppSpec>>): Record<string, ProfileSpec> {
  const out: Record<string, ProfileSpec> = {};
  if (raw === undefined) return out;
  if (!isTable(raw)) {
    ctx.warn('profiles', `expected [profiles.<name>] tables, got ${describe(raw)}`);
    return out;
  }
  for (const [name, table] of Object.entries(raw)) {
    const where = keyPath('profiles', name);
    if (!isValidAppId(name)) {
      ctx.warn(where, `invalid profile name; use lower-case letters, digits and dashes, at most 41 characters (e.g. "${slugify(name)}")`);
      continue;
    }
    if (!isTable(table)) {
      ctx.warn(where, `expected a table, got ${describe(table)}`);
      continue;
    }
    const profile: ProfileSpec = { name, apps: [], delayMs: DEFAULT_PROFILE_DELAY_MS };
    let listed = 0;
    for (const [key, v, w] of ctx.entries(where, table, CONFIG_KEYS.profile)) {
      switch (key) {
        case 'apps': {
          if (typeof v !== 'string' && !Array.isArray(v)) {
            ctx.warn(w, `expected a list of app ids, got ${describe(v)}`);
            break;
          }
          const items: Array<[unknown, string]> = Array.isArray(v) ? v.map((item, i) => [item, `${w}[${i}]`]) : [[v, w]];
          for (const [item, wi] of items) {
            const id = ctx.string(wi, item)?.trim();
            if (!id) continue;
            listed++;
            const why = unknownApp(id, apps);
            if (why) ctx.warn(wi, `${why}; skipping it`);
            else if (profile.apps.includes(id)) ctx.warn(wi, `"${id}" is listed twice`);
            else profile.apps.push(id);
          }
          break;
        }
        case 'delay-ms': {
          const n = ctx.clamped(w, v, LIMITS.delayMs);
          if (n !== undefined) profile.delayMs = Math.round(n);
          break;
        }
        case 'focus': {
          const s = ctx.string(w, v);
          if (s === undefined || s.trim() === '') break;
          const why = unknownApp(s.trim(), apps);
          if (why) ctx.warn(w, `${why}; nothing will be focused`);
          else profile.focus = s.trim();
          break;
        }
      }
    }
    if (profile.apps.length === 0) {
      ctx.warn(
        where,
        listed > 0 ? 'none of its apps can be used; skipping this profile' : 'needs apps, e.g. apps = ["outlook", "teams"]; skipping this profile',
      );
      continue;
    }
    out[name] = profile;
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------

export interface ConfigResult {
  config: VitrineConfig;
  /** Human-readable problems, each prefixed with the key path ("apps.outlook.opacity: …"). */
  warnings: string[];
}

export interface ParseConfigOptions {
  env?: Env;
  home?: string;
  /** Path of the file the text came from: recorded as config.path and used to resolve relative paths. */
  path?: string;
}

export interface LoadConfigOptions {
  /** Config file to read. Default: `$VITRINE_CONFIG`, else `configDir()/config.toml`. */
  path?: string;
  env?: Env;
  home?: string;
  /** File reader; return null/undefined or throw ENOENT for a missing file. Default: fs.readFileSync. */
  readFile?: (path: string) => string | null | undefined;
}

/** Validate an already-parsed TOML document (a plain object) into a VitrineConfig. */
export function buildConfig(raw: unknown, opts: ParseConfigOptions = {}): ConfigResult {
  const pathOpts: PathOptions = { env: opts.env, home: opts.home };
  const ctx = new Ctx(pathOpts, opts.path ? path.dirname(opts.path) : configDir(pathOpts));
  let doc: Table = {};
  if (isTable(raw)) doc = raw;
  else if (raw !== undefined) ctx.warn('', `expected a TOML document, got ${describe(raw)}; using defaults`);

  // Top-level keys, with a dedicated hint for "[outlook]" instead of "[apps.outlook]".
  const rootTable: Table = {};
  for (const [key, value] of Object.entries(doc)) {
    if (CONFIG_KEYS.root.includes(key)) rootTable[key] = value;
    else if (isTable(value) && (getPreset(key) || 'url' in value)) {
      ctx.warn(keyPath('', key), `unknown table; app tables go under "apps", as [apps.${key}]`);
    } else rootTable[key] = value;
  }
  const root = new Map(ctx.entries('', rootTable, CONFIG_KEYS.root).map(([k, v]) => [k, v]));

  const theme = parseTheme(ctx, root.get('theme'));
  const niri = parseNiri(ctx, root.get('niri'));

  const apps: Record<string, AppSpec> = {};
  for (const preset of PRESETS) apps[preset.id] = fromPreset(preset, preset.id);

  const rawApps = root.get('apps');
  if (rawApps !== undefined && !isTable(rawApps)) {
    ctx.warn('apps', `expected [apps.<id>] tables, got ${describe(rawApps)}`);
  } else if (rawApps !== undefined) {
    for (const [id, table] of Object.entries(rawApps)) {
      const where = keyPath('apps', id);
      if (!isValidAppId(id)) {
        ctx.warn(where, `invalid app id; use lower-case letters, digits and dashes, at most 41 characters (e.g. "${slugify(id)}")`);
        continue;
      }
      if (!isTable(table)) {
        ctx.warn(where, `expected a table, got ${describe(table)}`);
        continue;
      }
      const entries = ctx.entries(where, table, CONFIG_KEYS.app);
      const enabledEntry = entries.find(([k]) => k === 'enabled');
      if (enabledEntry && ctx.bool(enabledEntry[2], enabledEntry[1]) === false) {
        delete apps[id];
        continue;
      }
      let preset: AppPreset | undefined = getPreset(id);
      const presetEntry = entries.find(([k]) => k === 'preset');
      if (presetEntry) {
        const name = ctx.string(presetEntry[2], presetEntry[1]);
        if (name !== undefined) {
          preset = getPreset(name);
          if (!preset) {
            ctx.warn(presetEntry[2], `unknown preset ${JSON.stringify(name)}${hint(name, PRESETS.map((p) => p.id))}`);
          }
        }
      }
      const app = applyAppTable(ctx, where, preset ? fromPreset(preset, id) : baseApp(id), entries);
      const final = finalizeApp(ctx, where, app);
      if (final) apps[id] = final;
      else delete apps[id];
    }
  }

  // After the apps: icons and profiles refer to app ids.
  const waybar = parseWaybar(ctx, root.get('waybar'), apps);
  const profiles = parseProfiles(ctx, root.get('profiles'), apps);

  const config: VitrineConfig = { theme, niri, apps, waybar, profiles };
  if (opts.path !== undefined) config.path = opts.path;
  return { config, warnings: ctx.warnings };
}

/** Parse TOML text. Invalid TOML gives the default config plus a warning with the line and column. */
export function parseConfig(text: string, opts: ParseConfigOptions = {}): ConfigResult {
  let raw: unknown;
  try {
    raw = parseToml(text.replace(/^﻿/, ''));
  } catch (err) {
    const result = buildConfig({}, opts);
    const where = opts.path ?? 'config';
    const detail =
      err instanceof TomlError
        ? `line ${err.line}, column ${err.column}: ${err.message.split('\n')[0]!.replace(/^Invalid TOML document: /, '')}`
        : String(err);
    result.warnings.unshift(`${where}: invalid TOML (${detail}); using defaults`);
    return result;
  }
  return buildConfig(raw, opts);
}

/** The configuration with no user file: defaults plus every preset. */
export function defaultConfig(opts: Omit<ParseConfigOptions, 'path'> = {}): VitrineConfig {
  return buildConfig({}, opts).config;
}

/**
 * Read and resolve the config file. Never throws: a missing file gives the defaults with no
 * warning (unless `opts.path` was given explicitly); unreadable or invalid files give the
 * defaults plus a warning.
 */
export function loadConfig(opts: LoadConfigOptions = {}): ConfigResult {
  const pathOpts: PathOptions = { env: opts.env, home: opts.home };
  const file = opts.path !== undefined ? path.resolve(expandHome(opts.path, pathOpts)) : configFile(pathOpts);
  const read = opts.readFile ?? ((p: string) => fs.readFileSync(p, 'utf8'));
  let text: string | null | undefined;
  let error: unknown;
  try {
    text = read(file);
  } catch (err) {
    error = err;
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (text === null || text === undefined) {
    const result = buildConfig({}, pathOpts);
    if (error !== undefined && code !== 'ENOENT') {
      const message = error instanceof Error ? error.message : String(error);
      result.warnings.push(`${file}: could not read the config (${message}); using defaults`);
    } else if (opts.path !== undefined) {
      result.warnings.push(`${file}: no such file; using defaults`);
    }
    return result;
  }
  return parseConfig(text, { ...pathOpts, path: file });
}

/** A profile by name, or a helpful error listing the configured ones. */
export function resolveProfile(config: VitrineConfig, name: string): ProfileSpec {
  if (Object.hasOwn(config.profiles, name)) return config.profiles[name]!;
  const known = Object.keys(config.profiles);
  if (known.length === 0) {
    throw new Error(
      `Unknown profile "${name}": no profiles are configured.\n` +
        `Add one to ${config.path ?? configFile()}, e.g.\n  [profiles.${isValidAppId(name) ? name : 'work'}]\n  apps = ["outlook", "teams"]`,
    );
  }
  const s = didYouMean(name, known);
  throw new Error(`Unknown profile "${name}".${s ? ` Did you mean "${s}"?` : ''}\nProfiles: ${known.join(', ')}.`);
}

/** An app by id, or a helpful error listing the known ids. */
export function resolveApp(config: VitrineConfig, id: string): AppSpec {
  if (Object.hasOwn(config.apps, id)) return config.apps[id]!;
  const known = Object.keys(config.apps);
  const lines = [`Unknown app "${id}".`];
  if (getPreset(id)) {
    lines[0] += ` It is a built-in preset, but your config disables it with enabled = false.`;
  } else {
    const s = didYouMean(id, known);
    if (s) lines[0] += ` Did you mean "${s}"?`;
  }
  lines.push(`Known apps: ${known.length > 0 ? known.join(', ') : '(none)'}.`);
  if (!getPreset(id)) {
    const table = isValidAppId(id) ? id : '<id>';
    lines.push(`To add it, run "vitrine add <url>" or add an [apps.${table}] table to ${config.path ?? configFile()}.`);
  }
  throw new Error(lines.join('\n'));
}

const FIELD_TO_KEY: Record<string, string> = Object.fromEntries(Object.entries(APP_FIELDS).map(([k, f]) => [f, k]));
const NIRI_FIELD_TO_KEY: Record<string, string> = Object.fromEntries(
  Object.entries(APP_NIRI_FIELDS).map(([k, f]) => [f, k]),
);

/**
 * Serialise an app (or a preset draft from `vitrine add`) as an `[apps.<id>]` TOML table with
 * kebab-case keys, ready to append to config.toml.
 */
export function appToToml(app: AppPreset | AppSpec): string {
  const table: Table = {};
  for (const [field, value] of Object.entries(app)) {
    if (field === 'id' || field === 'niri' || value === undefined) continue;
    const key = FIELD_TO_KEY[field];
    if (key) table[key] = value;
  }
  const niri: Table = {};
  for (const [field, value] of Object.entries(app.niri ?? {})) {
    const key = NIRI_FIELD_TO_KEY[field];
    if (key && value !== undefined) niri[key] = value;
  }
  if (Object.keys(niri).length > 0) table.niri = niri;
  return `${stringifyToml({ apps: { [app.id]: table } }).trim()}\n`;
}

/**
 * The commented starter config written by `vitrine config --init`. Identical to
 * docs/config.example.toml (a test enforces it): edit both together.
 */
export function defaultConfigToml(): string {
  return STARTER_TOML;
}

// BEGIN STARTER_TOML (generated from docs/config.example.toml)
const STARTER_TOML = String.raw`#:schema https://raw.githubusercontent.com/stowersjoshua/vitrine/master/docs/config.schema.json
#
# Vitrine configuration
# =====================
#
# This file lives at ~/.config/vitrine/config.toml ($XDG_CONFIG_HOME/vitrine/config.toml).
# Set VITRINE_CONFIG to use a different file. "vitrine config --init" writes this starter,
# "vitrine config --edit" opens it, and "vitrine doctor" reports any mistakes in it.
#
# The #:schema line above gives editors with Taplo or Even Better TOML completion and
# inline docs for every key. Keep it as the first line.
#
# Everything is optional. An empty file gives you every built-in app with sensible defaults.
# Lines like "# key = value" show a default or an example: delete the "# " to use one.
# The [theme], [niri] and [waybar] headers below are already active, so a key you uncomment
# there lands in the right table. The [profiles.…] and [apps.…] examples are whole blocks:
# uncomment the [table] line together with the keys you want.
# Keys are kebab-case. Unknown keys are reported (with a suggestion, or the table they belong
# in) and ignored, and a bad value falls back to its default, so a typo never stops an app
# from starting. "vitrine config" lists any problems.


# =============================================================================
# Theme: re-colouring pages from your desktop palette
# =============================================================================

[theme]

# Where colours come from:
#   "auto"      matugen, then wallust, then pywal, then the portal accent colour,
#               then the "fallback" palette
#   "matugen"   matugen's generated colours
#   "wallust"   wallust's generated colours
#   "pywal"     pywal's colors.json
#   "portal"    the xdg-desktop-portal accent colour and light/dark preference
#   "file"      the file set below
#   "builtin"   always the "fallback" palette
# source = "auto"

# Palette file, used when source = "file". One of: a Vitrine palette JSON; matugen's own
# JSON ("matugen ... --json hex"); pywal's colors.json; or a CSS file defining --vitrine-*
# or Material (--md-sys-color-*, --mat-sys-*, --gm3-sys-color-*) custom properties.
# A .css, .scss or .less file is read as CSS, a .json file as JSON; anything else is JSON
# when it starts with "{". A relative path is relative to this file.
# file = "~/.config/vitrine/palette.json"

# "auto" follows the palette (or the portal's light/dark preference).
# "dark" or "light" forces one.
# scheme = "auto"

# Opacity of the outermost glass layer, from 0.15 to 1 (1 = opaque, no transparency).
# Inner layers (sidebars, panes, dialogs) are progressively more opaque so text stays legible.
# opacity = 0.78

# Corner radius in pixels for cards, buttons and inputs inside pages (0 to 48).
# radius = 10

# Override the UI and monospace fonts used inside pages.
# font = "Inter"
# mono-font = "JetBrains Mono"

# Built-in palette used when no source yields colours.
# fallback = "vitrine-dusk"

# Re-theme open windows live when the palette changes (after a wallpaper switch, say).
# watch = true


# =============================================================================
# niri: the window rules written by "vitrine niri --write"
# =============================================================================

[niri]

# geometry-corner-radius for Vitrine windows, in pixels.
# corner-radius = 14

# Blur behind Vitrine windows. With xray = true only the wallpaper is blurred (cheap);
# with xray = false whatever is actually behind the window is blurred.
# blur = true
# xray = true

# Where the rules are written. "vitrine niri --write" prints the line to add to
# ~/.config/niri/config.kdl; for the default path (niri 26.04 or newer) it is
#   include optional=true "vitrine.kdl"
# A relative path is relative to the niri config directory.
# rules-file = "~/.config/niri/vitrine.kdl"


# =============================================================================
# Waybar: the custom module printed by "vitrine waybar"
# =============================================================================
#
# docs/integrations/waybar/README.md has a module to paste into your Waybar config.

[waybar]

# Module text while something is unread. Placeholders: {total} (all unread),
# {apps} (glyph and count for each app with unread, e.g. "✉3 💬2") and
# {<app id>} (one app's count, e.g. {outlook}). Pango markup is allowed.
# format = "{apps}"

# Module text when nothing is unread, same placeholders. "" hides the module.
# format-idle = ""

# Glyphs for {apps}, by app id. Built-in apps have a default glyph; other apps
# use the first letter of their name.
# icons = { outlook = "✉", teams = "💬", google-messages = "📱" }


# =============================================================================
# Profiles: sets of apps for "vitrine up <name>" and "vitrine down <name>"
# =============================================================================
#
# "vitrine up work" starts the apps of [profiles.work] that aren't running yet and
# leaves running ones alone; "vitrine down work" quits them. "vitrine up" on its own
# uses the profile named "default". To start a profile when niri starts, copy its
# commented-out spawn-at-startup line from the file "vitrine niri --write" writes
# into ~/.config/niri/config.kdl.

# Uncomment the [profiles.work] line too, or these keys would land in [waybar].
# [profiles.work]

# Apps to start, in this order.
# apps = ["outlook", "teams", "google-messages"]

# Pause between two launches, in milliseconds.
# delay-ms = 400

# App to focus once every window is up.
# focus = "outlook"


# =============================================================================
# Apps
# =============================================================================
#
# Built-in apps (presets) are always available; "vitrine list" shows them:
#   google-messages  outlook  outlook-calendar  teams  gmail  google-calendar
#   google-chat  google-meet  whatsapp  discord  slack  microsoft-todo  notion
#   linear  lab
#
# A table named after a preset changes only the keys you set. A table with any other
# name is a new app: it needs a url, and everything else has a default.
# Launch with "vitrine run <id>"; add launcher entries with "vitrine install <id>".


# --- Override a preset ---------------------------------------------------------

# [apps.outlook]
# url = "https://outlook.office365.com/mail/"
# opacity = 0.85
# css = ["~/.config/vitrine/outlook.css"]
# keep-alive = false

# [apps.outlook.niri]
# column-width = 0.5
# workspace = "mail"
# bind = "Mod+Shift+O"


# --- Hide a preset you don't use -----------------------------------------------

# [apps.discord]
# enabled = false


# --- A second copy of a preset, e.g. a personal account next to a work one ------
# Every app has its own browser profile, so the two stay signed in separately.

# [apps.outlook-personal]
# preset = "outlook"
# name = "Outlook (personal)"
# url = "https://outlook.live.com/mail/"


# --- A custom app, showing every key -------------------------------------------
# The table name is the app id: lower-case letters, digits and dashes.

# [apps.grafana]

# Display name. Default: made from the id.
# name = "Grafana"

# Start URL. Required for a custom app.
# url = "https://grafana.example.com/"

# Hosts that stay inside the app window; links anywhere else open in your browser.
# "*.example.com" matches subdomains only, ".example.com" the domain and its subdomains.
# The start URL's host is always included.
# domains = ["grafana.example.com"]

# Extra sign-in hosts allowed in the app (SSO redirects and OAuth popups). Microsoft,
# Google, Apple, Duo and Ping sign-in hosts are always allowed. Okta, OneLogin, Auth0
# and Entra B2C / External ID are allowed only as a tenant host, <tenant>.<suffix> with
# exactly one label in front: acme.okta.com or acme.us.auth0.com, not www.okta.com or
# login.acme.okta.com. List any other host of theirs (a custom sign-in domain) here.
# auth-domains = ["sso.example.com"]

# How the palette is mapped onto the site: "fluent" (Microsoft apps), "material"
# (Google apps), "generic" (anything else) or "none" (base glass only).
# A list applies several, in order: adapter = ["fluent", "material"].
# adapter = "generic"

# Your own CSS files (injected after the adapter CSS) and inline CSS (injected last).
# Relative paths are relative to this file. Local files only: URLs are ignored, since
# remote CSS would be a security and privacy risk.
# css = ["~/.config/vitrine/grafana.css"]
# inline-css = ".sidemenu { backdrop-filter: none; }"

# Glass opacity for this app only (overrides theme.opacity).
# opacity = 0.9

# Set to false to keep the site's own look (no CSS, opaque window).
# theming = true

# "chrome" presents a plain Chrome user agent, "electron" keeps Electron's,
# and anything else is used verbatim.
# user-agent = "chrome"

# Permissions granted without prompting; everything else is denied. Common ones:
# "notifications", "media" (camera and microphone), "display-capture" (screen sharing),
# "clipboard-read", "clipboard-sanitized-write", "fullscreen", "geolocation".
# permissions = ["notifications", "clipboard-sanitized-write"]

# tray: a tray icon with the unread count (Waybar and other StatusNotifier hosts).
# keep-alive: closing the window hides it to the tray instead of quitting. It needs
# "tray = true" and a running tray host (a StatusNotifierWatcher, e.g. Waybar's "tray"
# module); without one, closing quits.
# tray = true
# keep-alive = true

# Regex for the unread count in the page title; the first capture group is the count.
# The default understands "(3) Inbox", "Inbox (3)", "Chat | 3 new" and a leading bullet.
# badge-pattern = '^\((\d+)\)'

# For sites whose title has no count: a CSS selector of the element that shows it, and
# optionally the attribute to read instead of its text. Parsed like a title (badge-pattern
# applies); when the element is on the page it wins over the title.
# badge-selector = '[role="treeitem"][data-folder-name="inbox"]'
# badge-attribute = "title"

# A page title (regex, any case) that means the site has given up connecting, as Google
# Messages does after waking from sleep ("… - Not Connected"). While the title matches and
# the site answers, Vitrine reloads the page: after 10 s, then 1, 2 and every 5 minutes.
# offline-title = ' - Not Connected$'

# Icon: a file path or URL (PNG, SVG or ICO; the tray and window need a PNG, since
# Electron can't load SVG). Default: the site's web app manifest icon, else its public
# favicon.ico, fetched by "vitrine install".
# icon = "~/.local/share/icons/grafana.png"

# Shown as the launcher comment.
# description = "Dashboards and alerts"

# freedesktop menu categories.
# categories = ["Development", "Network"]

# Default zoom factor.
# zoom = 1.0

# Spell-check languages; [] (or false) turns spell checking off.
# spellcheck = ["en-US"]

# Brand colour, used for the tray badge and as the fallback accent.
# theme-color = "#f46800"

# [apps.grafana.niri]

# Default column width, as a fraction of the output width.
# column-width = 0.66

# Named workspace to open on.
# workspace = "dev"

# Open floating instead of tiled.
# floating = false

# Per-app blur (overrides niri.blur).
# blur = true

# A bind for "vitrine focus grafana", added to the generated rules.
# bind = "Mod+Shift+G"
`;
// END STARTER_TOML

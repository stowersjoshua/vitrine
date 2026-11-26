/**
 * Pure parsers for palette sources. Each turns file text (or command output) into a
 * {@link PaletteCandidate}; {@link resolveCandidate} then picks the variant for the requested
 * scheme and fills in missing roles. Nothing here touches the filesystem.
 *
 * Accepted shapes:
 * - Vitrine palette JSON: roles at the top level in any spelling (`onSurface`, `on_surface`,
 *   `on-surface`), optional `scheme`/`mode`/`is_dark_mode`, and optional `dark` / `light`
 *   objects of roles (the shipped matugen template writes both, plus a `default` hint).
 * - matugen's own JSON (`matugen … --json hex`): v2 `colors.<scheme>.<role>`, v3/v4
 *   `colors.<role>.<dark|light|default>` with either strings or `{ "color": … }` objects.
 * - pywal `colors.json` and the shipped wallust template: `special` + `colors.color0…15`.
 * - CSS defining `--vitrine-*`, `--md-sys-color-*`, `--mat-sys-*` or `--gm3-sys-color-*`.
 */
import type { Palette, Scheme } from '../types';
import { normalizeHex, toHex } from '../color';
import { roleFromName, type PartialPalette, type PaletteRole } from './roles';
import { completePalette, inferScheme, paletteFromAccent, paletteFromAnsi, type AnsiColors } from './derive';

export interface PaletteCandidate {
  /** Role sets found in the source, by scheme. */
  variants: Partial<Record<Scheme, PartialPalette>>;
  /** The scheme the source itself prefers (its "mode"), when it says. */
  preferred?: Scheme;
  /** A terminal colour set that needs mapping onto roles. */
  ansi?: AnsiColors;
  /** Scheme hint for the terminal colour set (wallust's palette name). */
  ansiScheme?: Scheme;
}

export interface Resolved {
  palette: Palette;
  warnings: string[];
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type JsonObject = { [k: string]: Json };

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A colour from a JSON value: a string, or an object holding one under color/hex/value, or {red,green,blue}. */
export function colorValue(v: unknown, depth = 0): string | undefined {
  if (typeof v === 'string') return normalizeHex(v);
  if (!isObject(v) || depth > 3) return undefined;
  for (const k of ['color', 'hex', 'value']) {
    if (k in v) {
      const c = colorValue(v[k], depth + 1);
      if (c) return c;
    }
  }
  const { red, green, blue } = v as Record<string, unknown>;
  if (typeof red === 'number' && typeof green === 'number' && typeof blue === 'number') {
    const scale = red <= 1 && green <= 1 && blue <= 1 && !Number.isInteger(red + green + blue) ? 255 : 1;
    return toHex({ r: red * scale, g: green * scale, b: blue * scale });
  }
  return undefined;
}

/** Collect the Palette roles from an object of `role → colour`. */
function rolesFrom(obj: JsonObject): PartialPalette {
  const out: PartialPalette = {};
  for (const [k, v] of Object.entries(obj)) {
    const role = roleFromName(k);
    if (!role) continue;
    const c = colorValue(v);
    if (c) out[role] = c;
  }
  return out;
}

const countRoles = (p: PartialPalette): number => Object.keys(p).filter((k) => k !== 'scheme' && k !== 'source').length;

/** `dark`/`light`/`Dark`/`amoled`/true/1/2 → Scheme. */
export function schemeFrom(v: unknown): Scheme | undefined {
  if (v === true) return 'dark';
  if (v === false) return 'light';
  if (typeof v === 'number') return v === 1 ? 'dark' : v === 2 ? 'light' : undefined;
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  if (s.includes('light')) return 'light';
  if (s.includes('dark') || s === 'amoled') return 'dark';
  return undefined;
}

function preferredFrom(obj: JsonObject): Scheme | undefined {
  return schemeFrom(obj.scheme) ?? schemeFrom(obj.mode) ?? schemeFrom(obj.is_dark_mode) ?? schemeFrom(obj.isDarkMode);
}

/** pywal / wallust shape: `{ special: {background, foreground}, colors: {color0…} }`. */
function ansiFrom(obj: JsonObject): AnsiColors | undefined {
  const colors = obj.colors;
  if (!isObject(colors) || !('color0' in colors || 'color1' in colors)) return undefined;
  const special = isObject(obj.special) ? obj.special : {};
  const list: (string | undefined)[] = [];
  for (let i = 0; i < 16; i++) list.push(colorValue(colors[`color${i}`]));
  return {
    background: colorValue(special.background) ?? colorValue(obj.background),
    foreground: colorValue(special.foreground) ?? colorValue(obj.foreground),
    colors: list,
  };
}

/** Parse any supported JSON palette text. Throws on invalid JSON; returns undefined for unknown shapes. */
export function parsePaletteJson(text: string): PaletteCandidate | undefined {
  const data = JSON.parse(text) as unknown;
  if (!isObject(data)) return undefined;
  const preferred = preferredFrom(data);

  // pywal colors.json, wallust template output.
  const ansi = ansiFrom(data);
  if (ansi) {
    const hint = schemeFrom(data.palette) ?? preferred;
    return { variants: {}, ansi, ...(hint ? { ansiScheme: hint } : {}) };
  }

  const variants: Partial<Record<Scheme, PartialPalette>> = {};
  let defaultHint: PartialPalette | undefined;

  const colors = data.colors;
  if (isObject(colors)) {
    // matugen v2: colors.dark.primary
    for (const s of ['dark', 'light'] as const) {
      const v = colors[s];
      if (isObject(v)) {
        const roles = rolesFrom(v);
        if (countRoles(roles) > 0) variants[s] = roles;
      }
    }
    // matugen v3/v4: colors.primary.dark (string or {color})
    if (!variants.dark && !variants.light) {
      const byScheme: Record<'dark' | 'light' | 'default', PartialPalette> = { dark: {}, light: {}, default: {} };
      for (const [k, v] of Object.entries(colors)) {
        const role = roleFromName(k);
        if (!role || !isObject(v)) continue;
        for (const s of ['dark', 'light', 'default'] as const) {
          const c = colorValue(v[s]);
          if (c) byScheme[s][role] = c;
        }
      }
      if (countRoles(byScheme.dark) > 0) variants.dark = byScheme.dark;
      if (countRoles(byScheme.light) > 0) variants.light = byScheme.light;
      if (countRoles(byScheme.default) > 0) defaultHint = byScheme.default;
    }
  }

  // Vitrine format: dark / light objects, a default hint, and/or top-level roles.
  for (const s of ['dark', 'light'] as const) {
    const v = data[s];
    if (isObject(v) && !variants[s]) {
      const roles = rolesFrom(v);
      if (countRoles(roles) > 0) variants[s] = roles;
    }
  }
  if (isObject(data.default)) {
    const roles = rolesFrom(data.default);
    if (countRoles(roles) > 0) defaultHint = { ...defaultHint, ...roles };
  }
  const top = rolesFrom(data);
  let pref = preferred;
  if (countRoles(top) > 0) {
    const s = preferred ?? inferScheme(top) ?? 'dark';
    // Top-level roles describe the preferred scheme and win over a same-scheme sub-object.
    variants[s] = { ...variants[s], ...top };
    pref = s;
  }
  if (!pref && defaultHint) {
    pref = inferScheme(defaultHint);
    // A full "default" set with no explicit variants is a palette in its own right.
    if (pref && !variants[pref] && countRoles(defaultHint) >= 4) variants[pref] = defaultHint;
  }
  if (!variants.dark && !variants.light) return undefined;
  return { variants, ...(pref ? { preferred: pref } : {}) };
}

const CSS_PREFIXES = ['vitrine', 'md-sys-color', 'mat-sys', 'gm3-sys-color'] as const;

/**
 * Parse CSS custom properties: `--vitrine-<role>`, `--md-sys-color-<role>`, `--mat-sys-<role>`
 * or `--gm3-sys-color-<role>`. The first declaration of each role wins. The scheme comes from
 * `--vitrine-scheme`, a `color-scheme:` declaration, or the surface's lightness.
 */
export function parsePaletteCss(text: string): PaletteCandidate | undefined {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const roles: PartialPalette = {};
  let scheme: Scheme | undefined;
  const re = /--([a-z0-9-]+)\s*:\s*([^;{}]+)/gi;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    const name = (m[1] ?? '').toLowerCase();
    const value = (m[2] ?? '').replace(/!important/i, '').trim();
    if (name === 'vitrine-scheme') {
      scheme ??= schemeFrom(value);
      continue;
    }
    const prefix = CSS_PREFIXES.find((p) => name.startsWith(`${p}-`));
    if (!prefix) continue;
    const role = roleFromName(name.slice(prefix.length + 1));
    if (!role || roles[role]) continue;
    const c = normalizeHex(value);
    if (c) roles[role] = c;
  }
  if (!scheme) {
    const cs = /(?:^|[;{\s])color-scheme\s*:\s*([^;}]+)/i.exec(css);
    if (cs?.[1]) {
      const words = cs[1].trim().toLowerCase().split(/\s+/);
      if (words[0] === 'dark' || words[0] === 'light') scheme = words[0];
    }
  }
  if (countRoles(roles) === 0) return undefined;
  const s = scheme ?? inferScheme(roles) ?? 'dark';
  return { variants: { [s]: roles }, preferred: s };
}

/** Parse a palette file by extension, sniffing the content when the extension says nothing. */
export function parsePaletteText(text: string, filePath = ''): PaletteCandidate | undefined {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.css') || lower.endsWith('.scss') || lower.endsWith('.less')) return parsePaletteCss(text);
  if (lower.endsWith('.json')) return parsePaletteJson(text);
  return text.trimStart().startsWith('{') ? parsePaletteJson(text) : parsePaletteCss(text);
}

/**
 * Turn a candidate into a complete palette for the requested scheme. When the source has the
 * requested scheme, it is used as is; when it does not, the palette is regenerated from its
 * primary with {@link paletteFromAccent} and a warning says so.
 */
export function resolveCandidate(cand: PaletteCandidate, requested: Scheme | 'auto', source: string): Resolved {
  const warnings: string[] = [];
  let palette: Palette | undefined;
  if (cand.ansi) {
    palette = paletteFromAnsi(cand.ansi, cand.ansiScheme, source);
    if (!palette) throw new Error('no background colour in the terminal palette');
  } else {
    const available = (['dark', 'light'] as const).filter((s) => cand.variants[s]);
    const want: Scheme | undefined =
      requested !== 'auto' ? requested : (cand.preferred && cand.variants[cand.preferred] ? cand.preferred : undefined);
    const pick: Scheme | undefined = want && cand.variants[want] ? want : available[0];
    if (!pick) throw new Error('no colours found');
    const roles = cand.variants[pick] ?? {};
    // A variant listed under a scheme key is that scheme, whatever its colours say.
    const sch: Scheme = available.length > 1 || cand.preferred === pick ? pick : (inferScheme(roles) ?? pick);
    palette = completePalette(roles, sch, source);
  }
  if (requested !== 'auto' && palette.scheme !== requested) {
    warnings.push(
      `${source} has a ${palette.scheme} palette but theme.scheme = "${requested}": derived a ${requested} palette from its primary colour ${palette.primary}`,
    );
    palette = paletteFromAccent(palette.primary, requested, `${source} (regenerated ${requested})`);
  }
  return { palette, warnings };
}

// ---------------------------------------------------------------------------------------
// xdg-desktop-portal Settings output (busctl --json=short, or gdbus text)
// ---------------------------------------------------------------------------------------

function numbersIn(v: unknown, out: number[]): void {
  if (typeof v === 'number') out.push(v);
  else if (Array.isArray(v)) for (const x of v) numbersIn(x, out);
  else if (isObject(v)) {
    for (const [k, x] of Object.entries(v)) if (k !== 'type') numbersIn(x, out);
  }
}

/**
 * Every number in a portal reply, in order. Accepts busctl's JSON
 * (`{"type":"v","data":[{"type":"(ddd)","data":[0.2,0.5,0.9]}]}`) and gdbus's text
 * (`(<(0.2, 0.5, 0.9)>,)`, `(<uint32 1>,)`), ignoring type names such as `uint32`.
 */
export function portalNumbers(stdout: string): number[] {
  const text = stdout.trim();
  if (text === '') return [];
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const out: number[] = [];
      numbersIn(JSON.parse(text), out);
      return out;
    } catch {
      // fall through to the text form
    }
  }
  const out: number[] = [];
  const re = /(?:^|[^\w.])(-?\d+(?:\.\d+)?(?:e[-+]?\d+)?)/gi;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(Number(m[1]));
  return out.filter((n) => Number.isFinite(n));
}

/** `accent-color` reply → `#rrggbb`, or undefined when unset or out of range (the portal's "no accent"). */
export function parsePortalAccent(stdout: string): string | undefined {
  const n = portalNumbers(stdout);
  if (n.length < 3) return undefined;
  const [r, g, b] = n as [number, number, number];
  if (![r, g, b].every((x) => x >= 0 && x <= 1)) return undefined;
  return toHex({ r: r * 255, g: g * 255, b: b * 255 });
}

/** `color-scheme` reply → 'dark' (1) / 'light' (2), undefined for 0 (no preference) or garbage. */
export function parsePortalScheme(stdout: string): Scheme | undefined {
  const n = portalNumbers(stdout)[0];
  return n === 1 ? 'dark' : n === 2 ? 'light' : undefined;
}

export type { PaletteRole };

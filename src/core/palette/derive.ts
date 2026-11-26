/**
 * Palette derivation: Material-3-style tonal palettes from one accent colour, completing
 * partial palettes, and mapping terminal (pywal / wallust) colour sets onto Material roles.
 *
 * Tones are CIELAB L* (see color.ts). Hue and chroma come from OKLCH, which keeps hues stable
 * across tones (HCT would be closer to Material's own output, but OKLCH needs no dependency and
 * the tone table guarantees the same contrast relationships).
 */
import type { Palette, Scheme } from '../types';
import {
  bestContrast,
  contrastRatio,
  ensureContrast,
  hueDistance,
  isDark,
  mix,
  normalizeHex,
  parseColor,
  toHex,
  toneColor,
  toOklch,
} from '../color';
import { PALETTE_ROLES, type PaletteRole, type PartialPalette } from './roles';

/** Used when an accent cannot be parsed: the brand's periwinkle. */
export const FALLBACK_ACCENT = '#8c9bff';

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

type ToneTable = Record<PaletteRole, readonly [ToneSource, number]>;
type ToneSource = 'p' | 's' | 't' | 'e' | 'n' | 'nv';

/** Material 3 (2023+) scheme tones. */
const DARK_TONES: ToneTable = {
  primary: ['p', 80],
  onPrimary: ['p', 20],
  primaryContainer: ['p', 30],
  onPrimaryContainer: ['p', 90],
  secondary: ['s', 80],
  onSecondary: ['s', 20],
  secondaryContainer: ['s', 30],
  onSecondaryContainer: ['s', 90],
  tertiary: ['t', 80],
  onTertiary: ['t', 20],
  error: ['e', 80],
  onError: ['e', 20],
  background: ['n', 6],
  onBackground: ['n', 90],
  surface: ['n', 6],
  onSurface: ['n', 90],
  surfaceVariant: ['nv', 30],
  onSurfaceVariant: ['nv', 80],
  surfaceContainerLowest: ['n', 4],
  surfaceContainerLow: ['n', 10],
  surfaceContainer: ['n', 12],
  surfaceContainerHigh: ['n', 17],
  surfaceContainerHighest: ['n', 22],
  outline: ['nv', 60],
  outlineVariant: ['nv', 30],
  inverseSurface: ['n', 90],
  inverseOnSurface: ['n', 20],
  shadow: ['n', 0],
};

const LIGHT_TONES: ToneTable = {
  primary: ['p', 40],
  onPrimary: ['p', 100],
  primaryContainer: ['p', 90],
  onPrimaryContainer: ['p', 10],
  secondary: ['s', 40],
  onSecondary: ['s', 100],
  secondaryContainer: ['s', 90],
  onSecondaryContainer: ['s', 10],
  tertiary: ['t', 40],
  onTertiary: ['t', 100],
  error: ['e', 40],
  onError: ['e', 100],
  background: ['n', 98],
  onBackground: ['n', 10],
  surface: ['n', 98],
  onSurface: ['n', 10],
  surfaceVariant: ['nv', 90],
  onSurfaceVariant: ['nv', 30],
  surfaceContainerLowest: ['n', 100],
  surfaceContainerLow: ['n', 96],
  surfaceContainer: ['n', 94],
  surfaceContainerHigh: ['n', 92],
  surfaceContainerHighest: ['n', 90],
  outline: ['nv', 50],
  outlineVariant: ['nv', 80],
  inverseSurface: ['n', 20],
  inverseOnSurface: ['n', 95],
  shadow: ['n', 0],
};

/** OKLCH hue/chroma of each tonal palette derived from a seed. */
export interface KeyColors {
  p: { h: number; c: number };
  s: { h: number; c: number };
  t: { h: number; c: number };
  e: { h: number; c: number };
  n: { h: number; c: number };
  nv: { h: number; c: number };
}

/**
 * Key colours for a seed, roughly Material's "tonal spot": a moderately vivid primary, a
 * quieter secondary of the same hue, a tertiary rotated by 60°, and faintly tinted neutrals.
 * Greys stay grey.
 */
export function keyColors(seed: string): KeyColors {
  const o = toOklch(parseColor(seed) ? seed : FALLBACK_ACCENT);
  const grey = o.c < 0.025;
  const h = o.h;
  const cp = grey ? o.c : clamp(o.c, 0.09, 0.17);
  return {
    p: { h, c: cp },
    s: { h, c: grey ? o.c * 0.5 : Math.max(cp * 0.35, 0.03) },
    t: { h: (h + 60) % 360, c: grey ? o.c : cp * 0.7 },
    e: { h: 27, c: 0.19 },
    n: { h, c: grey ? Math.min(o.c, 0.006) : Math.min(cp * 0.1, 0.014) },
    nv: { h, c: grey ? Math.min(o.c, 0.01) : Math.min(cp * 0.22, 0.03) },
  };
}

/**
 * Derive a complete palette from one accent colour (for the portal accent, `paletteFromAccent(
 * primary, forcedScheme)` regeneration, and as the base for partial palettes). An unparseable
 * accent falls back to {@link FALLBACK_ACCENT}.
 */
export function paletteFromAccent(accent: string, scheme: Scheme, source: string): Palette {
  const keys = keyColors(accent);
  const table = scheme === 'dark' ? DARK_TONES : LIGHT_TONES;
  const out: Record<string, string> = { scheme, source };
  for (const role of PALETTE_ROLES) {
    const [src, tone] = table[role];
    const k = keys[src];
    out[role] = toneColor(k.h, k.c, tone);
  }
  return out as unknown as Palette;
}

/** A tone of the seed's primary / tertiary / error palette, for roles Palette has no slot for. */
export function keyTone(seed: string, which: keyof KeyColors, tone: number): string {
  const k = keyColors(seed)[which];
  return toneColor(k.h, k.c, tone);
}

/** Dark or light, judged from whichever surface-like role is present. */
export function inferScheme(p: PartialPalette): Scheme | undefined {
  const bg = p.surface ?? p.background ?? p.surfaceContainer ?? p.surfaceContainerLow;
  if (bg) return isDark(bg) ? 'dark' : 'light';
  const fg = p.onSurface ?? p.onBackground;
  if (fg) return isDark(fg) ? 'light' : 'dark';
  return undefined;
}

/** Surface family derived from a surface and its ink, by mixing in OKLab. */
export function neutralsFrom(surface: string, onSurface: string | undefined, scheme: Scheme): Partial<Record<PaletteRole, string>> {
  const s = toHex(surface);
  const dark = scheme === 'dark';
  const on = ensureContrast(onSurface ?? (dark ? mix(s, '#ffffff', 0.88) : mix(s, '#000000', 0.86)), s, 7);
  const n = dark
    ? {
        surfaceContainerLowest: mix(s, '#000000', 0.35),
        surfaceContainerLow: mix(s, on, 0.035),
        surfaceContainer: mix(s, on, 0.06),
        surfaceContainerHigh: mix(s, on, 0.11),
        surfaceContainerHighest: mix(s, on, 0.16),
        surfaceVariant: mix(s, on, 0.2),
        outlineVariant: mix(s, on, 0.24),
        outline: mix(s, on, 0.48),
      }
    : {
        surfaceContainerLowest: mix(s, '#ffffff', 0.7),
        surfaceContainerLow: mix(s, on, 0.02),
        surfaceContainer: mix(s, on, 0.04),
        surfaceContainerHigh: mix(s, on, 0.065),
        surfaceContainerHighest: mix(s, on, 0.09),
        surfaceVariant: mix(s, on, 0.1),
        outlineVariant: mix(s, on, 0.2),
        outline: mix(s, on, 0.5),
      };
  return {
    background: s,
    onBackground: on,
    surface: s,
    onSurface: on,
    ...n,
    // surfaceVariant is the container closest to the ink, so it is the one to clear.
    onSurfaceVariant: ensureContrast(
      ensureContrast(mix(on, s, dark ? 0.22 : 0.25), n.surfaceVariant, 4.5),
      n.surfaceContainerHighest,
      4.5,
    ),
    inverseSurface: on,
    inverseOnSurface: s,
  };
}

/** Background/ink pairs whose ink is fixed up when only the background was given. */
const ON_PAIRS: readonly (readonly [PaletteRole, PaletteRole])[] = [
  ['primary', 'onPrimary'],
  ['primaryContainer', 'onPrimaryContainer'],
  ['secondary', 'onSecondary'],
  ['secondaryContainer', 'onSecondaryContainer'],
  ['tertiary', 'onTertiary'],
  ['error', 'onError'],
  ['background', 'onBackground'],
  ['surface', 'onSurface'],
  ['surfaceVariant', 'onSurfaceVariant'],
  ['inverseSurface', 'inverseOnSurface'],
];

/**
 * Fill in the roles a partial palette lacks. Missing accent roles come from a tonal palette of
 * its primary (or secondary/tertiary); missing neutrals are mixed from its surface and ink;
 * missing "on" roles are nudged until they reach 4.5:1 against what they sit on.
 */
export function completePalette(partial: PartialPalette, scheme?: Scheme, source?: string): Palette {
  const given: Partial<Record<PaletteRole, string>> = {};
  for (const role of PALETTE_ROLES) {
    const v = partial[role];
    const hex = typeof v === 'string' ? normalizeHex(v) : undefined;
    if (hex) given[role] = hex;
  }
  const sch: Scheme = scheme ?? partial.scheme ?? inferScheme(given) ?? 'dark';
  const src = source ?? partial.source ?? 'file';
  const seed = given.primary ?? given.secondary ?? given.tertiary ?? given.primaryContainer ?? FALLBACK_ACCENT;
  const out: Record<string, string> = { ...paletteFromAccent(seed, sch, src) } as unknown as Record<string, string>;
  out.scheme = sch;
  out.source = src;
  const surface = given.surface ?? given.background;
  if (surface) Object.assign(out, neutralsFrom(surface, given.onSurface ?? given.onBackground, sch));
  Object.assign(out, given);
  for (const [bg, fg] of ON_PAIRS) {
    if (given[fg] === undefined) out[fg] = ensureContrast(out[fg] ?? '#000000', out[bg] ?? '#ffffff', 4.5);
  }
  return out as unknown as Palette;
}

/** A terminal colour set: pywal's colors.json, wallust's template output. */
export interface AnsiColors {
  background?: string;
  foreground?: string;
  /** color0 … color15 (missing entries may be undefined). */
  colors: (string | undefined)[];
}

/** Score an ANSI accent as a primary: vivid, and readable against the background. */
function accentScore(color: string, bg: string): number {
  const o = toOklch(color);
  const con = contrastRatio(color, bg);
  return o.c * 10 + Math.min(con, 7) * 0.35 - (con < 2 ? 2 : 0);
}

/**
 * Map a terminal palette onto Material roles. The background and foreground become the
 * surface family; primary is the most vivid readable colour among color1–color6, secondary
 * and tertiary the next ones with clearly different hues. Accents are nudged to 4.5:1 against
 * the surface so they work as text.
 */
export function paletteFromAnsi(ansi: AnsiColors, scheme: Scheme | undefined, source: string): Palette | undefined {
  const c = (i: number): string | undefined => {
    const v = ansi.colors[i];
    return v === undefined ? undefined : normalizeHex(v);
  };
  const bg = (ansi.background && normalizeHex(ansi.background)) ?? c(0);
  if (!bg) return undefined;
  const fgRaw = (ansi.foreground && normalizeHex(ansi.foreground)) ?? c(15) ?? c(7);
  const sch: Scheme = scheme ?? (isDark(bg) ? 'dark' : 'light');
  const dark = sch === 'dark';
  const neutrals = neutralsFrom(bg, fgRaw, sch);
  const surface = neutrals.surface ?? bg;
  const fg = neutrals.onSurface ?? (dark ? '#ffffff' : '#000000');

  const accents = [1, 2, 3, 4, 5, 6]
    .map(c)
    .filter((x): x is string => x !== undefined)
    .map((color) => ({ color, score: accentScore(color, surface), hue: toOklch(color).h }))
    .sort((a, b) => b.score - a.score);
  const first = accents[0]?.color ?? FALLBACK_ACCENT;
  const firstHue = toOklch(first).h;
  const second = accents.find((a) => hueDistance(a.hue, firstHue) >= 35)?.color ?? accents[1]?.color ?? first;
  const secondHue = toOklch(second).h;
  const third =
    accents.find((a) => hueDistance(a.hue, firstHue) >= 35 && hueDistance(a.hue, secondHue) >= 35)?.color ??
    accents[2]?.color ??
    second;

  const base = paletteFromAccent(first, sch, source);
  const accentRoles = (color: string): [string, string, string, string] => {
    const main = ensureContrast(color, surface, 4.5);
    const on = ensureContrast(bestContrast(main, surface, fg), main, 4.5);
    const container = mix(surface, main, dark ? 0.32 : 0.22);
    const onContainer = ensureContrast(mix(fg, main, dark ? 0.2 : 0.35), container, 4.5);
    return [main, on, container, onContainer];
  };
  const [primary, onPrimary, primaryContainer, onPrimaryContainer] = accentRoles(first);
  const [secondary, onSecondary, secondaryContainer, onSecondaryContainer] = accentRoles(second);
  const [tertiary, onTertiary] = accentRoles(third);
  const error = ensureContrast(base.error, surface, 4.5);
  const onError = ensureContrast(base.onError, error, 4.5);
  return {
    ...base,
    ...(neutrals as Partial<Palette>),
    scheme: sch,
    source,
    primary,
    onPrimary,
    primaryContainer,
    onPrimaryContainer,
    secondary,
    onSecondary,
    secondaryContainer,
    onSecondaryContainer,
    tertiary,
    onTertiary,
    error,
    onError,
    shadow: '#000000',
  };
}

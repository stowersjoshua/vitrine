/**
 * Colour maths for the theme engine: parsing, formatting, OKLab/OKLCH, mixing, alpha
 * compositing, WCAG luminance and contrast, and tonal ramps.
 *
 * Conventions:
 * - {@link Rgba} channels r, g, b are gamma-encoded sRGB in 0–255 (floats allowed), a is 0–1.
 * - Functions that take "a colour" accept either a CSS colour string or an {@link Rgba}/{@link Rgb}.
 *   Unparseable strings fall back to black, so callers that need validation should use
 *   {@link parseColor} first.
 * - Hex output is always lower-case `#rrggbb` (or `#rrggbbaa` when asked for).
 * - "Tone" means CIELAB L* (0 = black, 100 = white), as in Material 3. Two colours whose tones
 *   differ by 50 or more have a WCAG contrast of at least ~4.5:1, whatever their hue.
 *
 * OKLab constants are from Björn Ottosson, https://bottosson.github.io/posts/oklab/ (public domain).
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface Rgba extends Rgb {
  /** 0–1 */
  a: number;
}

export interface Oklab {
  l: number;
  a: number;
  b: number;
}

export interface Oklch {
  /** Perceived lightness, 0–1. */
  l: number;
  /** Chroma, 0 to about 0.37 for sRGB. */
  c: number;
  /** Hue in degrees, 0–360. Meaningless (0) for greys. */
  h: number;
}

export type ColorInput = string | Rgb | Rgba;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// ---------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------

const NAMED: Record<string, Rgba> = {
  black: { r: 0, g: 0, b: 0, a: 1 },
  white: { r: 255, g: 255, b: 255, a: 1 },
  transparent: { r: 0, g: 0, b: 0, a: 0 },
};

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` (the `#` is optional). */
export function parseHex(input: string): Rgba | undefined {
  let s = input.trim();
  if (s.startsWith('#')) s = s.slice(1);
  if (!/^[0-9a-f]+$/i.test(s)) return undefined;
  if (s.length === 3 || s.length === 4) s = [...s].map((ch) => ch + ch).join('');
  if (s.length !== 6 && s.length !== 8) return undefined;
  const n = (i: number): number => parseInt(s.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), a: s.length === 8 ? n(6) / 255 : 1 };
}

/** Split the inside of a CSS colour function into components (comma or space syntax, optional `/ alpha`). */
function splitArgs(body: string): { parts: string[]; alpha?: string } | undefined {
  let main = body.trim();
  let alpha: string | undefined;
  const slash = main.indexOf('/');
  if (slash >= 0) {
    alpha = main.slice(slash + 1).trim();
    main = main.slice(0, slash).trim();
  }
  let parts = main.includes(',') ? main.split(',').map((p) => p.trim()) : main.split(/\s+/);
  parts = parts.filter((p) => p !== '');
  if (alpha === undefined && parts.length === 4) {
    alpha = parts[3];
    parts = parts.slice(0, 3);
  }
  if (parts.length !== 3) return undefined;
  return { parts, alpha };
}

function num(s: string | undefined): number | undefined {
  if (s === undefined) return undefined;
  const v = Number(s);
  return Number.isFinite(v) ? v : undefined;
}

/** A number or percentage; percentages are scaled so 100% = `full`. */
function numOrPct(s: string | undefined, full: number): number | undefined {
  if (s === undefined) return undefined;
  if (s.endsWith('%')) {
    const v = num(s.slice(0, -1));
    return v === undefined ? undefined : (v / 100) * full;
  }
  return num(s);
}

function parseAlpha(s: string | undefined): number | undefined {
  if (s === undefined) return 1;
  const v = numOrPct(s, 1);
  return v === undefined ? undefined : clamp(v, 0, 1);
}

function parseHue(s: string): number | undefined {
  const m = /^(-?[\d.]+(?:e-?\d+)?)(deg|turn|rad|grad)?$/i.exec(s);
  if (!m) return undefined;
  const v = Number(m[1]);
  if (!Number.isFinite(v)) return undefined;
  switch ((m[2] ?? 'deg').toLowerCase()) {
    case 'turn':
      return v * 360;
    case 'rad':
      return (v * 180) / Math.PI;
    case 'grad':
      return v * 0.9;
    default:
      return v;
  }
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  h = (((h % 360) + 360) % 360) / 360;
  s = clamp(s, 0, 1);
  l = clamp(l, 0, 1);
  if (s === 0) return { r: l * 255, g: l * 255, b: l * 255 };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number): number => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return { r: f(h + 1 / 3) * 255, g: f(h) * 255, b: f(h - 1 / 3) * 255 };
}

/**
 * Parse a CSS colour: hex (3/4/6/8 digits), `rgb()`/`rgba()` (comma or space syntax,
 * numbers or percentages), `hsl()`/`hsla()`, `oklch()`, `black`, `white` and `transparent`.
 * Returns undefined for anything else (including `var(…)`).
 */
export function parseColor(input: string): Rgba | undefined {
  if (typeof input !== 'string') return undefined;
  const s = input.trim().toLowerCase();
  if (s === '') return undefined;
  const named = NAMED[s];
  if (named) return { ...named };
  if (s.startsWith('#')) return parseHex(s);
  const m = /^(rgba?|hsla?|oklch)\(\s*([^()]*)\)$/.exec(s);
  if (!m) return /^[0-9a-f]{6}$|^[0-9a-f]{8}$/.test(s) ? parseHex(s) : undefined;
  const fn = m[1] ?? '';
  const args = splitArgs(m[2] ?? '');
  if (!args) return undefined;
  const a = parseAlpha(args.alpha);
  if (a === undefined) return undefined;
  const [p0, p1, p2] = args.parts;
  if (fn === 'rgb' || fn === 'rgba') {
    const r = numOrPct(p0, 255);
    const g = numOrPct(p1, 255);
    const b = numOrPct(p2, 255);
    if (r === undefined || g === undefined || b === undefined) return undefined;
    return { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255), a };
  }
  if (fn === 'hsl' || fn === 'hsla') {
    const h = p0 === undefined ? undefined : parseHue(p0);
    const sat = numOrPct(p1?.endsWith('%') ? p1 : p1 === undefined ? undefined : `${p1}%`, 1);
    const lig = numOrPct(p2?.endsWith('%') ? p2 : p2 === undefined ? undefined : `${p2}%`, 1);
    if (h === undefined || sat === undefined || lig === undefined) return undefined;
    return { ...hslToRgb(h, sat, lig), a };
  }
  // oklch(L C H): L is 0–1 or a percentage, C a number (or % of 0.4), H an angle.
  const l = numOrPct(p0, 1);
  const c = numOrPct(p1, 0.4);
  const h = p2 === undefined ? undefined : parseHue(p2);
  if (l === undefined || c === undefined || h === undefined) return undefined;
  return { ...oklchToRgb({ l: clamp(l, 0, 1), c: Math.max(0, c), h }), a };
}

/** Parse, or throw-free fallback to opaque black. */
function toRgba(c: ColorInput): Rgba {
  if (typeof c === 'string') return parseColor(c) ?? { r: 0, g: 0, b: 0, a: 1 };
  return { r: c.r, g: c.g, b: c.b, a: 'a' in c && typeof c.a === 'number' ? c.a : 1 };
}

/** True when `input` is a colour {@link parseColor} understands. */
export function isColor(input: string): boolean {
  return parseColor(input) !== undefined;
}

// ---------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------

const hex2 = (v: number): string => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0');

/** `#rrggbb` (alpha dropped), or `#rrggbbaa` when `withAlphaChannel` is set. */
export function toHex(c: ColorInput, withAlphaChannel = false): string {
  const x = toRgba(c);
  const base = `#${hex2(x.r)}${hex2(x.g)}${hex2(x.b)}`;
  return withAlphaChannel ? base + hex2(x.a * 255) : base;
}

/** Normalise any parseable colour to opaque `#rrggbb`, or undefined. */
export function normalizeHex(input: string): string | undefined {
  const c = parseColor(input);
  return c ? toHex(c) : undefined;
}

/** Round an alpha for CSS output: three decimals, no trailing zeros. */
export function formatAlpha(a: number): string {
  const v = Math.round(clamp(a, 0, 1) * 1000) / 1000;
  return String(v);
}

/** `rgba(r, g, b, a)` with integer channels. `alpha` overrides the colour's own alpha. */
export function toRgbaString(c: ColorInput, alpha?: number): string {
  const x = toRgba(c);
  const a = alpha ?? x.a;
  return `rgba(${Math.round(clamp(x.r, 0, 255))}, ${Math.round(clamp(x.g, 0, 255))}, ${Math.round(clamp(x.b, 0, 255))}, ${formatAlpha(a)})`;
}

/** CSS for a colour: hex when (effectively) opaque, `transparent` when fully clear, else rgba(). */
export function cssColor(c: ColorInput): string {
  const x = toRgba(c);
  if (x.a >= 0.9995) return toHex(x);
  if (x.a <= 0.0005) return 'transparent';
  return toRgbaString(x);
}

/** `rgba()` of `color` at `alpha` (0–1). */
export function withAlpha(color: ColorInput, alpha: number): string {
  return toRgbaString(color, clamp(alpha, 0, 1));
}

/** `r, g, b` triplet (for sites that use `rgba(var(--x-rgb), .5)`). */
export function toRgbTriplet(color: ColorInput): string {
  const x = toRgba(color);
  return `${Math.round(x.r)}, ${Math.round(x.g)}, ${Math.round(x.b)}`;
}

// ---------------------------------------------------------------------------------------
// Linear light, OKLab, OKLCH
// ---------------------------------------------------------------------------------------

/** sRGB channel 0–1 → linear 0–1. */
export function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** Linear 0–1 → sRGB channel 0–1. */
export function linearToSrgb(v: number): number {
  const s = Math.sign(v);
  const a = Math.abs(v);
  return s * (a <= 0.0031308 ? 12.92 * a : 1.055 * a ** (1 / 2.4) - 0.055);
}

function linearRgb(c: Rgb): [number, number, number] {
  return [srgbToLinear(c.r / 255), srgbToLinear(c.g / 255), srgbToLinear(c.b / 255)];
}

function linearToOklab(r: number, g: number, b: number): Oklab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

/** OKLab → *unclamped* linear sRGB (may fall outside 0–1 for out-of-gamut colours). */
function oklabToLinear(c: Oklab): [number, number, number] {
  const l = (c.l + 0.3963377774 * c.a + 0.2158037573 * c.b) ** 3;
  const m = (c.l - 0.1055613458 * c.a - 0.0638541728 * c.b) ** 3;
  const s = (c.l - 0.0894841775 * c.a - 1.291485548 * c.b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function rgbToOklab(c: ColorInput): Oklab {
  const [r, g, b] = linearRgb(toRgba(c));
  return linearToOklab(r, g, b);
}

/** OKLab → sRGB, clamped per channel. */
export function oklabToRgb(c: Oklab): Rgb {
  const [r, g, b] = oklabToLinear(c);
  return {
    r: clamp(linearToSrgb(r), 0, 1) * 255,
    g: clamp(linearToSrgb(g), 0, 1) * 255,
    b: clamp(linearToSrgb(b), 0, 1) * 255,
  };
}

export function oklabToOklch(c: Oklab): Oklch {
  const chroma = Math.hypot(c.a, c.b);
  let h = (Math.atan2(c.b, c.a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: c.l, c: chroma, h: chroma < 1e-6 ? 0 : h };
}

export function oklchToOklab(c: Oklch): Oklab {
  const rad = (c.h * Math.PI) / 180;
  return { l: c.l, a: c.c * Math.cos(rad), b: c.c * Math.sin(rad) };
}

export function rgbToOklch(c: ColorInput): Oklch {
  return oklabToOklch(rgbToOklab(c));
}

const GAMUT_EPS = 1e-5;

function inGamut(c: Oklch): boolean {
  const [r, g, b] = oklabToLinear(oklchToOklab(c));
  return (
    r >= -GAMUT_EPS && r <= 1 + GAMUT_EPS && g >= -GAMUT_EPS && g <= 1 + GAMUT_EPS && b >= -GAMUT_EPS && b <= 1 + GAMUT_EPS
  );
}

/** The largest chroma ≤ `c.c` that is inside sRGB at the given lightness and hue. */
export function maxInGamutChroma(c: Oklch): number {
  if (c.l <= 0 || c.l >= 1) return 0;
  if (inGamut(c)) return c.c;
  let lo = 0;
  let hi = c.c;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut({ ...c, c: mid })) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** OKLCH → sRGB, gamut-mapped by reducing chroma (hue and lightness are kept). */
export function oklchToRgb(c: Oklch): Rgb {
  const l = clamp(c.l, 0, 1);
  const chroma = Math.max(0, c.c);
  return oklabToRgb(oklchToOklab({ l, c: maxInGamutChroma({ l, c: chroma, h: c.h }), h: c.h }));
}

export function oklchToHex(c: Oklch): string {
  return toHex(oklchToRgb(c));
}

export function toOklch(color: ColorInput): Oklch {
  return rgbToOklch(color);
}

/** Smallest angular distance between two hues, 0–180. */
export function hueDistance(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

// ---------------------------------------------------------------------------------------
// Mixing and compositing
// ---------------------------------------------------------------------------------------

/**
 * Mix two colours in OKLab: t = 0 gives `a`, t = 1 gives `b`. Alpha is interpolated linearly;
 * the result is `#rrggbb` when both inputs are opaque, otherwise `rgba()`.
 */
export function mix(a: ColorInput, b: ColorInput, t: number): string {
  return cssColor(mixRgba(a, b, t));
}

export function mixRgba(a: ColorInput, b: ColorInput, t: number): Rgba {
  const ca = toRgba(a);
  const cb = toRgba(b);
  const k = clamp(t, 0, 1);
  const la = rgbToOklab(ca);
  const lb = rgbToOklab(cb);
  const rgb = oklabToRgb({ l: la.l + (lb.l - la.l) * k, a: la.a + (lb.a - la.a) * k, b: la.b + (lb.b - la.b) * k });
  return { ...rgb, a: ca.a + (cb.a - ca.a) * k };
}

/**
 * Porter-Duff source-over of `top` on `bottom`, in gamma-encoded sRGB (what browsers do when
 * they paint one translucent layer over another).
 */
export function composite(top: ColorInput, bottom: ColorInput): Rgba {
  const t = toRgba(top);
  const b = toRgba(bottom);
  const a = t.a + b.a * (1 - t.a);
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const ch = (ct: number, cb: number): number => (ct * t.a + cb * b.a * (1 - t.a)) / a;
  return { r: ch(t.r, b.r), g: ch(t.g, b.g), b: ch(t.b, b.b), a };
}

// ---------------------------------------------------------------------------------------
// Luminance, contrast, tone
// ---------------------------------------------------------------------------------------

/** WCAG 2 relative luminance (alpha ignored), 0–1. */
export function relativeLuminance(color: ColorInput): number {
  const [r, g, b] = linearRgb(toRgba(color));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio, 1–21. */
export function contrastRatio(a: ColorInput, b: ColorInput): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** CIELAB L* from relative luminance. */
export function lstarFromY(y: number): number {
  return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y;
}

/** Relative luminance from CIELAB L*. */
export function yFromLstar(l: number): number {
  return l > 8 ? ((l + 16) / 116) ** 3 : l / (24389 / 27);
}

/** Material-style tone (CIELAB L*, 0–100) of a colour. */
export function toneOf(color: ColorInput): number {
  return lstarFromY(relativeLuminance(color));
}

/** True when the colour reads as dark (tone below 50). */
export function isDark(color: ColorInput): boolean {
  return toneOf(color) < 50;
}

function yOfOklch(c: Oklch): number {
  const [r, g, b] = oklabToLinear(oklchToOklab({ ...c, c: maxInGamutChroma(c) }));
  return 0.2126 * clamp(r, 0, 1) + 0.7152 * clamp(g, 0, 1) + 0.0722 * clamp(b, 0, 1);
}

/**
 * The colour with the given OKLCH hue and (at most) the given chroma whose tone (L*) is `tone`.
 * Chroma is reduced where sRGB cannot reach it. This is how palettes are derived from an accent.
 */
export function toneColor(hue: number, chroma: number, tone: number): string {
  if (tone <= 0) return '#000000';
  if (tone >= 100) return '#ffffff';
  const target = yFromLstar(tone);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 26; i++) {
    const mid = (lo + hi) / 2;
    if (yOfOklch({ l: mid, c: chroma, h: hue }) < target) lo = mid;
    else hi = mid;
  }
  return oklchToHex({ l: (lo + hi) / 2, c: chroma, h: hue });
}

/** Move a colour to another tone, keeping its hue and chroma where possible. */
export function withTone(color: ColorInput, tone: number): string {
  const o = toOklch(color);
  return toneColor(o.h, o.c, tone);
}

export const DEFAULT_TONES = [0, 4, 6, 10, 12, 17, 20, 22, 24, 30, 40, 50, 60, 70, 80, 87, 90, 92, 94, 95, 96, 98, 99, 100] as const;

/** A tonal ramp of a colour's hue and chroma: tone → `#rrggbb`. */
export function tonalRamp(color: ColorInput, tones: readonly number[] = DEFAULT_TONES, chroma?: number): Record<number, string> {
  const o = toOklch(color);
  const out: Record<number, string> = {};
  for (const t of tones) out[t] = toneColor(o.h, chroma ?? o.c, t);
  return out;
}

/**
 * Return `fg`, or the nearest colour of the same hue whose contrast with `bg` is at least
 * `min`. Lightness moves in whichever direction needs the smaller change; if neither
 * direction can reach `min`, the better of black and white is returned.
 */
export function ensureContrast(fg: ColorInput, bg: ColorInput, min: number): string {
  const fgHex = toHex(fg);
  const bgHex = toHex(bg);
  if (contrastRatio(fgHex, bgHex) >= min) return fgHex;
  const o = toOklch(fgHex);
  const t0 = toneOf(fgHex);
  const ok = (t: number): boolean => contrastRatio(toneColor(o.h, o.c, t), bgHex) >= min;
  const candidates: { tone: number; color: string }[] = [];
  // Lighter: find the smallest tone in [t0, 100] that passes.
  if (ok(100)) {
    let lo = t0;
    let hi = 100;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (ok(mid)) hi = mid;
      else lo = mid;
    }
    candidates.push({ tone: hi, color: toneColor(o.h, o.c, hi) });
  }
  // Darker: the largest tone in [0, t0] that passes.
  if (ok(0)) {
    let lo = 0;
    let hi = t0;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (ok(mid)) lo = mid;
      else hi = mid;
    }
    candidates.push({ tone: lo, color: toneColor(o.h, o.c, lo) });
  }
  candidates.sort((a, b) => Math.abs(a.tone - t0) - Math.abs(b.tone - t0));
  for (const c of candidates) if (contrastRatio(c.color, bgHex) >= min) return c.color;
  return contrastRatio('#ffffff', bgHex) >= contrastRatio('#000000', bgHex) ? '#ffffff' : '#000000';
}

/** Whichever of `a` and `b` has more contrast against `bg`. */
export function bestContrast(bg: ColorInput, a: ColorInput, b: ColorInput): string {
  return contrastRatio(a, bg) >= contrastRatio(b, bg) ? toHex(a) : toHex(b);
}

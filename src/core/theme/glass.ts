/**
 * The glass model and the colours every adapter draws from.
 *
 * The window is fully transparent and the compositor blurs what is behind it. The page paints
 * four layers of tinted glass:
 *
 *   glass-0  the window / app background (`html`), at alpha `opacity`
 *   glass-1  navigation rails and sidebars
 *   glass-2  content panes (message list, reading pane, chat thread)
 *   glass-3  floating surfaces (menus, dialogs, popovers): never below 0.92
 *
 * Layers 1 and 2 are painted *over* glass-0 (everything sits inside `html`), so their alpha is
 * a constant k: the effective opacity of a pane is then `1 - (1 - opacity) * (1 - k)`, i.e. it
 * closes a fixed fraction k of the gap between the window opacity and fully opaque. That keeps
 * panes legible at low opacity and converges on opaque as opacity → 1, without the layers ever
 * multiplying into mud: big containers that nest inside each other are made transparent by the
 * adapters, so each region is tinted once, at its level.
 *
 * At opacity ≥ 0.999 nothing is translucent: every layer is its solid palette colour.
 */
import type { Palette, Scheme, ThemeContext } from '../types';
import {
  composite,
  cssColor,
  ensureContrast,
  mix,
  parseColor,
  type Rgba,
  withAlpha,
  withTone,
} from '../color';
import type { PaletteRole } from '../palette/roles';

export type Level = 0 | 1 | 2 | 3;

/** Roles the Palette has no slot for, derived from it. */
export type DerivedRole =
  | 'inversePrimary'
  | 'errorContainer'
  | 'onErrorContainer'
  | 'inverseError'
  | 'tertiaryContainer'
  | 'onTertiaryContainer'
  | 'primaryFixed'
  | 'primaryFixedDim'
  | 'onPrimaryFixed'
  | 'onPrimaryFixedVariant'
  | 'secondaryFixed'
  | 'secondaryFixedDim'
  | 'onSecondaryFixed'
  | 'onSecondaryFixedVariant'
  | 'tertiaryFixed'
  | 'tertiaryFixedDim'
  | 'onTertiaryFixed'
  | 'onTertiaryFixedVariant'
  | 'surfaceDim'
  | 'surfaceBright'
  | 'surfaceDeep'
  | 'scrim'
  | 'link'
  | 'white'
  | 'black';

export type Role = PaletteRole | DerivedRole;
/** A role, or a `[dark, light]` pair chosen by the palette's scheme. */
export type RoleRef = Role | readonly [dark: Role, light: Role];

/** Fraction of the gap to opaque that layers 1 and 2 close (their alpha over glass-0). */
export const GLASS_K1 = 0.2;
export const GLASS_K2 = 0.55;
/** Floating surfaces are never more transparent than this. */
export const GLASS_FLOAT_MIN = 0.92;
/** At or above this opacity the theme is an opaque recolour. */
export const OPAQUE_AT = 0.999;

/** Default state-layer strengths (Material: hover 8 %, pressed 12 %; selected sits between). */
export const STATE = { hover: 0.08, pressed: 0.12, selected: 0.1 } as const;

/** Clamp an opacity setting to the supported 0.15–1 range (non-numbers become 1). */
export function clampOpacity(o: number): number {
  if (typeof o !== 'number' || !Number.isFinite(o)) return 1;
  return Math.min(1, Math.max(0.15, o));
}

/** The alpha of each glass layer for a window opacity. */
export function glassAlphas(opacity: number): [number, number, number, number] {
  const o = clampOpacity(opacity);
  if (o >= OPAQUE_AT) return [1, 1, 1, 1];
  return [o, GLASS_K1, GLASS_K2, Math.max(GLASS_FLOAT_MIN, 1 - (1 - o) * 0.1)];
}

/** Effective opacity of each layer once composited over glass-0 (layer 3 is reported as painted). */
export function effectiveOpacity(opacity: number): [number, number, number, number] {
  const [a0, a1, a2, a3] = glassAlphas(opacity);
  return [a0, 1 - (1 - a0) * (1 - a1), 1 - (1 - a0) * (1 - a2), a3];
}

/** The palette colour of each glass layer, by scheme. */
export const GLASS_ROLES: Record<Scheme, readonly [Role, Role, Role, Role]> = {
  // Dark: layers get lighter as they rise (Material elevation).
  dark: ['surface', 'surfaceContainerLow', 'surfaceContainer', 'surfaceContainerHigh'],
  // Light: grey-ish rails, white panes, near-white floating surfaces.
  light: ['surface', 'surfaceContainer', 'surfaceContainerLowest', 'surfaceContainerLow'],
};

function deriveRoles(p: Palette): Record<DerivedRole, string> {
  const dark = p.scheme === 'dark';
  const errorContainer = withTone(p.error, dark ? 30 : 90);
  const tertiaryContainer = withTone(p.tertiary, dark ? 30 : 90);
  // Material "fixed" roles: the same tones in both schemes.
  const [pF, pFD, onPF, onPFV] = [90, 80, 10, 30].map((t) => withTone(p.primary, t)) as [string, string, string, string];
  const [sF, sFD, onSF, onSFV] = [90, 80, 10, 30].map((t) => withTone(p.secondary, t)) as [string, string, string, string];
  const [tF, tFD, onTF, onTFV] = [90, 80, 10, 30].map((t) => withTone(p.tertiary, t)) as [string, string, string, string];
  return {
    inversePrimary: withTone(p.primary, dark ? 40 : 80),
    errorContainer,
    onErrorContainer: ensureContrast(withTone(p.error, dark ? 90 : 10), errorContainer, 4.5),
    inverseError: withTone(p.error, dark ? 40 : 80),
    tertiaryContainer,
    onTertiaryContainer: ensureContrast(withTone(p.tertiary, dark ? 90 : 10), tertiaryContainer, 4.5),
    primaryFixed: pF,
    primaryFixedDim: pFD,
    onPrimaryFixed: onPF,
    onPrimaryFixedVariant: onPFV,
    secondaryFixed: sF,
    secondaryFixedDim: sFD,
    onSecondaryFixed: onSF,
    onSecondaryFixedVariant: onSFV,
    tertiaryFixed: tF,
    tertiaryFixedDim: tFD,
    onTertiaryFixed: onTF,
    onTertiaryFixedVariant: onTFV,
    surfaceDim: dark ? p.surface : withTone(p.surface, 87),
    surfaceBright: dark ? withTone(p.surfaceContainerHighest, 24) : p.surface,
    surfaceDeep: dark ? mix(p.surfaceContainerLowest, '#000000', 0.5) : p.surfaceContainerHighest,
    scrim: p.shadow,
    link: ensureContrast(p.primary, p.surface, 4.5),
    white: '#ffffff',
    black: '#000000',
  };
}

/** Everything an adapter needs, computed once per ThemeContext. */
export class ThemeColors {
  readonly palette: Palette;
  readonly dark: boolean;
  readonly opaque: boolean;
  readonly opacity: number;
  readonly alphas: readonly [number, number, number, number];
  readonly glassRoles: readonly [Role, Role, Role, Role];
  private readonly derived: Record<DerivedRole, string>;

  constructor(ctx: Pick<ThemeContext, 'palette' | 'opacity'>) {
    this.palette = { ...ctx.palette };
    this.dark = ctx.palette.scheme === 'dark';
    this.opacity = clampOpacity(ctx.opacity);
    this.opaque = this.opacity >= OPAQUE_AT;
    this.alphas = glassAlphas(this.opacity);
    this.glassRoles = GLASS_ROLES[this.dark ? 'dark' : 'light'];
    this.derived = deriveRoles(ctx.palette);
  }

  /** Resolve a role reference to `#rrggbb`. */
  hex(ref: RoleRef): string {
    const role: Role = typeof ref === 'string' ? ref : this.dark ? ref[0] : ref[1];
    const v = (this.palette as unknown as Record<string, string>)[role] ?? this.derived[role as DerivedRole];
    return v ?? '#000000';
  }

  rgba(ref: RoleRef, alpha = 1): Rgba {
    return { ...(parseColor(this.hex(ref)) ?? { r: 0, g: 0, b: 0, a: 1 }), a: alpha };
  }

  /** A role painted at a glass level (default colour: the level's own). */
  glassRgba(level: Level, ref?: RoleRef): Rgba {
    return this.rgba(ref ?? this.glassRoles[level], this.alphas[level]);
  }

  /** CSS colour of a role at a glass level. */
  glass(level: Level, ref?: RoleRef): string {
    return cssColor(this.glassRgba(level, ref));
  }

  /** A state layer (`layer` at `amount`) composited over `base`. */
  state(base: Rgba, amount: number, layer: RoleRef = 'onSurface'): string {
    return cssColor(composite(this.rgba(layer, amount), base));
  }

  /** `rgba()` of a role. */
  alpha(ref: RoleRef, a: number): string {
    return withAlpha(this.hex(ref), a);
  }

  mix(a: RoleRef, b: RoleRef, t: number): string {
    return mix(this.hex(a), this.hex(b), t);
  }

  /** Scheme-dependent number. */
  pick<T>(dark: T, light: T): T {
    return this.dark ? dark : light;
  }
}

const cache = new Map<string, ThemeColors>();
const CACHE_SIZE = 8;

/**
 * ThemeColors for a context. Memoised by value (palette contents + opacity), so mutating a
 * palette object in place and rebuilding still gives fresh colours.
 */
export function colorsFor(ctx: Pick<ThemeContext, 'palette' | 'opacity'>): ThemeColors {
  const key = `${clampOpacity(ctx.opacity)}|${JSON.stringify(ctx.palette)}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const fresh = new ThemeColors(ctx);
  cache.set(key, fresh);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string);
  return fresh;
}

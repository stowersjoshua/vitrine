/**
 * A tiny vocabulary for data-driven token tables. A table is a list of
 * `[css-custom-property, resolver]`; a resolver turns {@link ThemeColors} into a CSS value.
 *
 *   ['--colorNeutralForeground1', v.role('onSurface')]
 *   ...interactive('--colorNeutralBackground1', glassBase(2, ['surfaceContainerHigh', 'surfaceContainerLowest']))
 *
 * `interactive()` expands a rest token into its Hover / Pressed / Selected variants by
 * compositing a state layer (onSurface at 8 / 12 / 10 %) over the rest colour, which gives
 * visible but subtle deltas on glass and on opaque surfaces alike.
 */
import { contrastRatio, ensureContrast, type Rgba } from '../color';
import { STATE, type Level, type RoleRef, type ThemeColors } from './glass';
import type { Decl } from './css';

export type Resolver = (c: ThemeColors) => string;
export type TokenEntry = readonly [name: string, value: Resolver];
export type TokenTable = readonly TokenEntry[];

/** What a rest token paints, so its states can be layered over it. */
export type Base =
  | { readonly kind: 'glass'; readonly level: Level; readonly ref?: RoleRef }
  | { readonly kind: 'solid'; readonly ref: RoleRef }
  | { readonly kind: 'clear' };

export const glassBase = (level: Level, ref?: RoleRef): Base => ({ kind: 'glass', level, ...(ref ? { ref } : {}) });
export const solidBase = (ref: RoleRef): Base => ({ kind: 'solid', ref });
export const clearBase: Base = { kind: 'clear' };

export function baseRgba(c: ThemeColors, b: Base): Rgba {
  switch (b.kind) {
    case 'glass':
      return c.glassRgba(b.level, b.ref);
    case 'solid':
      return c.rgba(b.ref);
    default:
      return { r: 0, g: 0, b: 0, a: 0 };
  }
}

export function baseCss(c: ThemeColors, b: Base): string {
  switch (b.kind) {
    case 'glass':
      return c.glass(b.level, b.ref);
    case 'solid':
      return c.hex(b.ref);
    default:
      return 'transparent';
  }
}

/** Resolver constructors. */
export const v = {
  role: (ref: RoleRef): Resolver => (c) => c.hex(ref),
  glass: (level: Level, ref?: RoleRef): Resolver => (c) => c.glass(level, ref),
  base: (b: Base): Resolver => (c) => baseCss(c, b),
  clear: (): Resolver => () => 'transparent',
  alpha: (ref: RoleRef, a: number): Resolver => (c) => c.alpha(ref, a),
  /** Scheme-dependent alpha. */
  alphaBy: (ref: RoleRef, dark: number, light: number): Resolver => (c) => c.alpha(ref, c.pick(dark, light)),
  mix: (a: RoleRef, b: RoleRef, t: number): Resolver => (c) => c.mix(a, b, t),
  /** A state layer over a base. */
  state: (b: Base, amount: number, layer: RoleRef = 'onSurface'): Resolver => (c) => c.state(baseRgba(c, b), amount, layer),
  /** `fg` (a role or resolver producing an opaque colour), nudged to `min` contrast against `bg`. */
  readable: (fg: RoleRef | Resolver, bg: RoleRef, min = 4.5): Resolver => (c) => {
    const f = typeof fg === 'function' ? fg(c) : c.hex(fg);
    const b = c.hex(bg);
    return contrastRatio(f, b) >= min ? f : ensureContrast(f, b, min);
  },
  literal: (s: string): Resolver => () => s,
};

export type StateName = 'Hover' | 'Pressed' | 'Selected' | 'Disabled';

export interface InteractiveOptions {
  /** Which variants to emit. Default: Hover, Pressed, Selected. */
  states?: readonly StateName[];
  /** The state-layer colour. Default onSurface. */
  layer?: RoleRef;
  /** Override individual strengths. */
  amounts?: Partial<Record<Exclude<StateName, 'Disabled'>, number>>;
}

/** `name` plus its state variants, layered over `base`. */
export function interactive(name: string, base: Base, opts: InteractiveOptions = {}): TokenEntry[] {
  const states = opts.states ?? ['Hover', 'Pressed', 'Selected'];
  const layer = opts.layer ?? 'onSurface';
  const amount = {
    Hover: opts.amounts?.Hover ?? STATE.hover,
    Pressed: opts.amounts?.Pressed ?? STATE.pressed,
    Selected: opts.amounts?.Selected ?? STATE.selected,
  };
  const out: TokenEntry[] = [[name, v.base(base)]];
  for (const s of states) {
    out.push([`${name}${s}`, s === 'Disabled' ? v.alpha('onSurface', 0.06) : v.state(base, amount[s], layer)]);
  }
  return out;
}

/** The same resolver for several names. */
export function alias(names: readonly string[], value: Resolver): TokenEntry[] {
  return names.map((n) => [n, value] as const);
}

/** Resolve a table into declarations. */
export function resolveTable(c: ThemeColors, table: TokenTable): Decl[] {
  return table.map(([name, r]) => [name, r(c)] as const);
}

/**
 * Base CSS for every themed app: the `--vitrine-*` variable contract, the glass-0 window
 * background, color-scheme, scrollbars, selection, focus rings and font overrides.
 *
 * Variable contract (on `:root`, consumed by the Theme Lab and the offline page):
 *   --vitrine-<kebab-case Palette role>      every colour role, e.g. --vitrine-surface-container-high
 *   --vitrine-glass-0 … --vitrine-glass-3    layer colours (rgba; solid hex when opaque)
 *   --vitrine-opacity                        window opacity, 0.15–1
 *   --vitrine-radius                         corner radius in px
 *   --vitrine-font, --vitrine-mono-font      font stacks (system defaults when unset)
 *   --vitrine-scheme                         dark | light
 * Extras: --vitrine-inverse-primary, --vitrine-error-container, --vitrine-on-error-container,
 *   --vitrine-tertiary-container, --vitrine-on-tertiary-container, --vitrine-state-hover,
 *   --vitrine-state-pressed (onSurface state layers).
 */
import type { ThemeContext } from '../types';
import { PALETTE_ROLES, kebabRole } from '../palette/roles';
import { colorsFor, STATE, type DerivedRole, type ThemeColors } from './glass';
import { MONO_FONT_FALLBACK, UI_FONT_FALLBACK, fontStack, joinCss, rule, type Decl } from './css';

/** Attribute the preload may set on `<html>` in sub-frames, so their root stays clear instead of stacking another glass-0. */
export const SUBFRAME_ATTR = 'data-vitrine-subframe';

const EXTRA_VARS: readonly DerivedRole[] = [
  'inversePrimary',
  'errorContainer',
  'onErrorContainer',
  'tertiaryContainer',
  'onTertiaryContainer',
];

/** Clamp a radius setting to 0–48 px (non-numbers become 10). */
export function clampRadius(r: number): number {
  if (typeof r !== 'number' || !Number.isFinite(r)) return 10;
  return Math.min(48, Math.max(0, Math.round(r)));
}

export function uiFont(ctx: ThemeContext): string | undefined {
  return fontStack(ctx.font, UI_FONT_FALLBACK);
}

export function monoFont(ctx: ThemeContext): string | undefined {
  return fontStack(ctx.monoFont, MONO_FONT_FALLBACK);
}

/** The `--vitrine-*` declarations. */
export function vitrineVars(ctx: ThemeContext, c: ThemeColors = colorsFor(ctx)): Decl[] {
  const decls: Decl[] = [];
  for (const role of PALETTE_ROLES) decls.push([`--vitrine-${kebabRole(role)}`, c.hex(role)]);
  for (const role of EXTRA_VARS) decls.push([`--vitrine-${kebabRole(role)}`, c.hex(role)]);
  for (const level of [0, 1, 2, 3] as const) decls.push([`--vitrine-glass-${level}`, c.glass(level)]);
  decls.push(['--vitrine-state-hover', c.alpha('onSurface', STATE.hover)]);
  decls.push(['--vitrine-state-pressed', c.alpha('onSurface', STATE.pressed)]);
  decls.push(['--vitrine-opacity', String(Math.round(c.opacity * 1000) / 1000)]);
  decls.push(['--vitrine-radius', `${clampRadius(ctx.radius)}px`]);
  decls.push(['--vitrine-font', uiFont(ctx) ?? UI_FONT_FALLBACK]);
  decls.push(['--vitrine-mono-font', monoFont(ctx) ?? MONO_FONT_FALLBACK]);
  decls.push(['--vitrine-scheme', c.palette.scheme]);
  return decls;
}

/** Just the `:root { --vitrine-* }` block. */
export function paletteCssVars(ctx: ThemeContext): string {
  return rule(':root', vitrineVars(ctx));
}

/** Everything every themed app gets, before the adapters. */
export function baseCss(ctx: ThemeContext): string {
  const c = colorsFor(ctx);
  const ui = uiFont(ctx);
  const mono = monoFont(ctx);
  const thumb = c.alpha('onSurfaceVariant', 0.45);
  return joinCss([
    paletteCssVars(ctx),
    rule(':root', [
      ['color-scheme', c.palette.scheme],
      ['accent-color', c.hex('primary')],
      // scrollbar-color is inherited, so this themes every scroller that doesn't set its own.
      ['scrollbar-color', `${thumb} transparent`],
      ['scrollbar-width', 'thin'],
    ]),
    // glass-0: the one layer that covers the whole window.
    rule('html:root', [['background', c.glass(0)]]),
    // Frames inside the page sit on glass that is already painted.
    rule(`html:root[${SUBFRAME_ATTR}]`, [['background', 'transparent']]),
    rule('::selection', [
      ['background-color', c.hex('primaryContainer')],
      ['color', c.hex('onPrimaryContainer')],
    ]),
    rule(':focus-visible', [['outline-color', c.hex('primary')]]),
    ui
      ? rule(
          ['html', 'body', 'input', 'textarea', 'select', 'button:not([class*="icon" i]):not([class*="symbol" i])'],
          [['font-family', ui]],
        )
      : '',
    mono ? rule(['code', 'kbd', 'pre', 'samp'], [['font-family', mono]]) : '',
  ]);
}

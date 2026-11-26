/**
 * The theme engine: ThemeContext → CSS.
 *
 * The CSS is injected by the preload into every frame with `webFrame.insertCSS(css,
 * { cssOrigin: 'user' })`, so every declaration carries `!important` (user-origin important
 * beats author styles, author `!important` and inline styles). The output is a pure function of
 * the context: rebuild and re-inject when the palette or settings change.
 *
 * Order: base (variables, glass-0, color-scheme, scrollbars, selection, focus, fonts), then each
 * adapter in `ctx.app.adapters` order. Theming off → ''.
 */
import type { AdapterId, AppSpec, Palette, ThemeAdapter, ThemeContext, ThemeSettings } from '../types';
import { baseCss, clampRadius } from './base';
import { comment, joinCss } from './css';
import { fluentCss } from './fluent';
import { genericCss } from './generic';
import { clampOpacity } from './glass';
import { materialCss } from './material';

export { paletteCssVars, vitrineVars, SUBFRAME_ATTR, baseCss } from './base';
export {
  GLASS_K1,
  GLASS_K2,
  GLASS_FLOAT_MIN,
  GLASS_ROLES,
  OPAQUE_AT,
  STATE,
  glassAlphas,
  effectiveOpacity,
  clampOpacity,
  colorsFor,
  ThemeColors,
} from './glass';
export type { Level, Role, RoleRef, DerivedRole } from './glass';

export const ADAPTERS: Record<AdapterId, ThemeAdapter> = Object.freeze({
  fluent: {
    id: 'fluent',
    description: 'Fluent 2 (Fluent UI v9 tokens) with Outlook and Teams extras',
    css: fluentCss,
  },
  material: {
    id: 'material',
    description: 'Material 3 / GM3 (Google Messages, Gmail, Calendar)',
    css: materialCss,
  },
  generic: {
    id: 'generic',
    description: 'Best effort for unknown sites: glass behind a transparent body where safe',
    css: genericCss,
  },
  none: {
    id: 'none',
    description: 'No site mapping (base glass, scrollbars, selection and fonts only)',
    css: () => '',
  },
});

const trimmed = (s: string | undefined): string | undefined => {
  const t = typeof s === 'string' ? s.trim() : '';
  return t === '' ? undefined : t;
};

/**
 * The context an app is themed with: opacity = override ?? app ?? theme (clamped 0.15–1; 1 when
 * theming is off), radius clamped 0–48, fonts trimmed.
 */
export function themeContext(app: AppSpec, theme: ThemeSettings, palette: Palette, overrides?: { opacity?: number }): ThemeContext {
  const raw = overrides?.opacity ?? app.opacity ?? theme.opacity;
  const font = trimmed(theme.font);
  const monoFont = trimmed(theme.monoFont);
  return {
    palette,
    opacity: app.theming === false ? 1 : clampOpacity(raw),
    radius: clampRadius(theme.radius),
    ...(font ? { font } : {}),
    ...(monoFont ? { monoFont } : {}),
    app,
  };
}

/** Base CSS followed by each adapter in `ctx.app.adapters` order; '' when theming is off. */
export function buildCss(ctx: ThemeContext): string {
  if (ctx.app.theming === false) return '';
  const seen = new Set<AdapterId>();
  const parts: string[] = [];
  for (const id of ctx.app.adapters ?? []) {
    const adapter = ADAPTERS[id];
    if (!adapter || seen.has(id)) continue;
    seen.add(id);
    parts.push(adapter.css(ctx));
  }
  const header = comment(
    `Vitrine theme for ${ctx.app.id}: ${ctx.palette.source}, ${ctx.palette.scheme}, opacity ${clampOpacity(ctx.opacity)}, adapters ${[...seen].join(' ') || 'none'}`,
  );
  return `${header}${joinCss([baseCss(ctx), ...parts])}`;
}

/**
 * Best-effort adapter for sites with no known token system. The base CSS already paints
 * glass-0 on `html` and themes color-scheme, scrollbars, selection, focus and fonts; this adds
 * only a transparent `<body>`, and only where that is safe: when the page says it is drawing in
 * the palette's scheme. Otherwise a light-only page under a dark palette would put its dark text
 * straight onto dark glass.
 *
 * "Says it is drawing in the scheme" means (I):
 * - dark palette: a `<meta name="color-scheme">` that includes `dark`, or a common dark-mode
 *   marker on `<html>`/`<body>` (`.dark`, `.theme-dark`, `[data-theme="dark"]`, …);
 * - light palette: no dark-mode marker and no colour-scheme meta that excludes `light`
 *   (pages without any declaration are light by default).
 */
import type { ThemeContext } from '../types';
import { colorsFor } from './glass';
import { joinCss, rule } from './css';

const DARK_HTML = [
  '.dark',
  '.theme-dark',
  '.dark-mode',
  '[data-theme="dark"]',
  '[data-color-mode="dark"]',
  '[data-bs-theme="dark"]',
  '[data-mode="dark"]',
  '[dark]',
] as const;

const DARK_BODY = ['.dark', '.theme-dark', '.dark-theme', '.dark-mode', '.dark_mode', '[data-theme="dark"]'] as const;

/** Selectors for `<body>` elements that are safe to make transparent under a palette of this scheme. */
export function safeBodySelectors(dark: boolean): string[] {
  if (dark) {
    return [
      'html:has(> head > meta[name="color-scheme" i][content*="dark" i]) > body',
      ...DARK_HTML.map((m) => `html:is(${m}) > body`),
      ...DARK_BODY.map((m) => `body:is(${m})`),
    ];
  }
  const notDarkHtml = DARK_HTML.map((m) => `:not(${m})`).join('');
  const notDarkBody = DARK_BODY.map((m) => `:not(${m})`).join('');
  return [`html${notDarkHtml}:not(:has(> head > meta[name="color-scheme" i]:not([content*="light" i]))) > body${notDarkBody}`];
}

export function genericCss(ctx: ThemeContext): string {
  const c = colorsFor(ctx);
  return joinCss([
    rule(safeBodySelectors(c.dark), [
      ['background-color', 'transparent'],
      ['background-image', 'none'],
    ]),
  ]);
}

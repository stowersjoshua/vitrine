/**
 * Full-output snapshots, kept as readable CSS under test/__snapshots__/. Review the diff when a
 * mapping changes on purpose, then update with `npx vitest run -u test/theme-snapshot.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import type { AdapterId, AppSpec, ThemeSettings } from '../src/core/types';
import { BUILTIN_PALETTES } from '../src/core/palette/index';
import { buildCss, themeContext } from '../src/core/theme/index';

function app(id: string, adapters: AdapterId[]): AppSpec {
  return {
    id,
    name: id,
    url: 'https://example.com/',
    domains: [],
    authDomains: [],
    adapters,
    css: [],
    theming: true,
    userAgent: 'chrome',
    permissions: [],
    tray: false,
    keepAlive: false,
    categories: [],
    zoom: 1,
    spellcheck: [],
    niri: {},
  };
}

const THEME: ThemeSettings = {
  source: 'builtin',
  scheme: 'auto',
  opacity: 0.78,
  radius: 10,
  fallback: 'vitrine-dusk',
  watch: true,
  font: 'Inter',
  monoFont: 'JetBrains Mono',
};

describe('CSS snapshots', () => {
  it('fluent, vitrine-dusk, opacity 0.78', async () => {
    const css = buildCss(themeContext(app('outlook', ['fluent']), THEME, BUILTIN_PALETTES['vitrine-dusk']!));
    await expect(css).toMatchFileSnapshot('./__snapshots__/fluent-dusk.css');
  });
  it('material, vitrine-dawn, opacity 0.78', async () => {
    const css = buildCss(themeContext(app('google-messages', ['material']), THEME, BUILTIN_PALETTES['vitrine-dawn']!));
    await expect(css).toMatchFileSnapshot('./__snapshots__/material-dawn.css');
  });
});

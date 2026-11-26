/**
 * Built-in palettes, drawn from the brand (docs/brand.md): ink surfaces lit by the aurora
 * (lagoon → periwinkle → orchid). Every "on" colour reaches at least 4.5:1 against its
 * background (checked in test/palette.test.ts).
 */
import type { Palette } from '../types';

/** Dark: ink surfaces, periwinkle primary, lagoon secondary, orchid tertiary, frost text. */
const VITRINE_DUSK: Palette = {
  scheme: 'dark',
  source: 'builtin:vitrine-dusk',
  primary: '#8c9bff', // periwinkle
  onPrimary: '#0b0d2e',
  primaryContainer: '#2b3480',
  onPrimaryContainer: '#dfe2ff',
  secondary: '#3fe0c9', // lagoon
  onSecondary: '#00382f',
  secondaryContainer: '#0f4a43',
  onSecondaryContainer: '#b8f5ea',
  tertiary: '#d57cf5', // orchid
  onTertiary: '#3a0f52',
  error: '#ffb4ab',
  onError: '#690005',
  background: '#0d0f27', // ink 900
  onBackground: '#f3f5ff', // frost
  surface: '#0d0f27',
  onSurface: '#f3f5ff',
  surfaceVariant: '#2a2f5e',
  onSurfaceVariant: '#aeb4d8', // haze
  surfaceContainerLowest: '#07081a', // ink 950
  surfaceContainerLow: '#12152f',
  surfaceContainer: '#161a38',
  surfaceContainerHigh: '#1d2152', // ink 700
  surfaceContainerHighest: '#272c63',
  outline: '#7a80aa',
  outlineVariant: '#363b6e',
  inverseSurface: '#f3f5ff',
  inverseOnSurface: '#14162e', // ink text
  shadow: '#000000',
};

/** Light: mist and frost surfaces, the deep aurora variants for accents, ink text. */
const VITRINE_DAWN: Palette = {
  scheme: 'light',
  source: 'builtin:vitrine-dawn',
  primary: '#5563e0', // periwinkle deep
  onPrimary: '#ffffff',
  primaryContainer: '#dfe2ff',
  onPrimaryContainer: '#1d2152', // ink 700
  secondary: '#0a7468', // lagoon, deepened past "lagoon deep" so white text passes 4.5:1
  onSecondary: '#ffffff',
  secondaryContainer: '#c4f3ea',
  onSecondaryContainer: '#00382f',
  tertiary: '#a23fd0', // orchid deep
  onTertiary: '#ffffff',
  error: '#ba1a1a',
  onError: '#ffffff',
  background: '#f7f8fe',
  onBackground: '#14162e', // ink text
  surface: '#f7f8fe',
  onSurface: '#14162e',
  surfaceVariant: '#e1e4f5',
  onSurfaceVariant: '#575d82', // slate
  surfaceContainerLowest: '#ffffff',
  surfaceContainerLow: '#f3f5ff', // frost
  surfaceContainer: '#eef1fa', // mist
  surfaceContainerHigh: '#e8ebf7',
  surfaceContainerHighest: '#e1e5f4',
  outline: '#7a80a6',
  outlineVariant: '#c9cde6',
  inverseSurface: '#2a2d45',
  inverseOnSurface: '#f3f5ff',
  shadow: '#000000',
};

function freeze<T extends object>(o: T): T {
  return Object.freeze(o);
}

/** Built-in palettes by name. Frozen: copy before modifying. */
export const BUILTIN_PALETTES: Record<string, Palette> = Object.freeze({
  'vitrine-dusk': freeze(VITRINE_DUSK),
  'vitrine-dawn': freeze(VITRINE_DAWN),
});

/** The built-in that pairs with `name` in the other scheme (dusk ↔ dawn), if any. */
export const BUILTIN_COUNTERPARTS: Readonly<Record<string, string>> = Object.freeze({
  'vitrine-dusk': 'vitrine-dawn',
  'vitrine-dawn': 'vitrine-dusk',
});

export const DEFAULT_BUILTIN = 'vitrine-dusk';

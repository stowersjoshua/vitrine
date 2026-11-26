/**
 * The colour roles of a {@link Palette} and helpers to match role names written in other
 * conventions (matugen's snake_case, CSS kebab-case, Material's `on-surface-variant`…).
 */
import type { Palette } from '../types';

/** A colour role of the Palette (every key except `scheme` and `source`). */
export type PaletteRole = Exclude<keyof Palette, 'scheme' | 'source'>;

/** Every colour role, in the order the Palette interface declares them. */
export const PALETTE_ROLES: readonly PaletteRole[] = Object.freeze([
  'primary',
  'onPrimary',
  'primaryContainer',
  'onPrimaryContainer',
  'secondary',
  'onSecondary',
  'secondaryContainer',
  'onSecondaryContainer',
  'tertiary',
  'onTertiary',
  'error',
  'onError',
  'background',
  'onBackground',
  'surface',
  'onSurface',
  'surfaceVariant',
  'onSurfaceVariant',
  'surfaceContainerLowest',
  'surfaceContainerLow',
  'surfaceContainer',
  'surfaceContainerHigh',
  'surfaceContainerHighest',
  'outline',
  'outlineVariant',
  'inverseSurface',
  'inverseOnSurface',
  'shadow',
] as const);

/** A partial palette: any subset of roles, plus optional scheme/source. */
export type PartialPalette = Partial<Pick<Palette, PaletteRole>> & { scheme?: Palette['scheme']; source?: string };

const BY_FOLDED = new Map<string, PaletteRole>(PALETTE_ROLES.map((r) => [fold(r), r]));

/** Lower-case and drop separators, so `surface_container_high`, `surface-container-high` and `surfaceContainerHigh` match. */
function fold(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The Palette role for a name in any common spelling, or undefined. */
export function roleFromName(name: string): PaletteRole | undefined {
  return BY_FOLDED.get(fold(name));
}

/** `surfaceContainerHigh` → `surface-container-high`. */
export function kebabRole(role: string): string {
  return role.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

const HEX_RE = /^#[0-9a-f]{6}$/;

/** True when `p` has a valid scheme and every role is a lower-case `#rrggbb`. */
export function isCompletePalette(p: unknown): p is Palette {
  if (!p || typeof p !== 'object') return false;
  const o = p as Record<string, unknown>;
  if (o.scheme !== 'dark' && o.scheme !== 'light') return false;
  if (typeof o.source !== 'string') return false;
  return PALETTE_ROLES.every((r) => typeof o[r] === 'string' && HEX_RE.test(o[r] as string));
}

import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Palette, ThemeSettings } from '../src/core/types';
import { contrastRatio, hueDistance, rgbToOklch, toneOf } from '../src/core/color';
import {
  BUILTIN_PALETTES,
  PALETTE_ROLES,
  builtinPalette,
  completePalette,
  isCompletePalette,
  kebabRole,
  loadPalette,
  paletteFilePath,
  paletteFromAccent,
  paletteFromAnsi,
  palettePaths,
  paletteCacheFile,
  paletteWatchList,
  parsePaletteCss,
  parsePaletteJson,
  parsePaletteText,
  parsePortalAccent,
  parsePortalScheme,
  portalNumbers,
  readCachedPalette,
  readPortalAppearance,
  resolveCandidate,
  writeCachedPalette,
  roleFromName,
  type PaletteDeps,
} from '../src/core/palette/index';

// ---------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------

const ROOT = path.resolve(__dirname, '..');
const HOME = '/home/u';
const ENV = { HOME, XDG_CACHE_HOME: '/xc', XDG_CONFIG_HOME: '/xcfg' };
const MATUGEN = '/xc/vitrine/palette-matugen.json';
const WALLUST = '/xc/vitrine/palette-wallust.json';
const PYWAL = '/home/u/.cache/wal/colors.json';

const DUSK = BUILTIN_PALETTES['vitrine-dusk']!;
const DAWN = BUILTIN_PALETTES['vitrine-dawn']!;

const settings = (over: Partial<ThemeSettings> = {}): ThemeSettings => ({
  source: 'auto',
  scheme: 'auto',
  opacity: 0.78,
  radius: 10,
  fallback: 'vitrine-dusk',
  watch: true,
  ...over,
});

const enoent = (p: string): Error => Object.assign(new Error(`ENOENT: no such file, open '${p}'`), { code: 'ENOENT' });

interface Calls {
  reads: string[];
  execs: string[];
}

/** Deps with an in-memory filesystem and a scripted portal. */
function deps(files: Record<string, string>, portal?: PortalScript, calls?: Calls): PaletteDeps {
  return {
    env: ENV,
    home: HOME,
    readFile: async (p) => {
      calls?.reads.push(p);
      const v = files[p];
      if (v === undefined) throw enoent(p);
      return v;
    },
    exec: async (cmd, args) => {
      calls?.execs.push(`${cmd} ${args.join(' ')}`);
      return runPortal(portal ?? { tools: [] }, cmd, args);
    },
  };
}

interface PortalScript {
  /** Tools that exist. */
  tools: ('busctl' | 'gdbus')[];
  accent?: [number, number, number];
  scheme?: 0 | 1 | 2;
  /** Only the deprecated Read method works. */
  oldPortal?: boolean;
}

function runPortal(s: PortalScript, cmd: string, args: string[]): { stdout: string; code: number } {
  if (!s.tools.includes(cmd as 'busctl' | 'gdbus')) throw Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: 'ENOENT' });
  const key = args[args.length - 1];
  const methodArg = cmd === 'busctl' ? args[6] : args[7];
  const method = methodArg?.split('.').pop();
  if (s.oldPortal && method === 'ReadOne') return { stdout: '', code: 1 };
  if (key === 'accent-color') {
    if (!s.accent) return { stdout: '', code: 1 };
    const [r, g, b] = s.accent;
    if (cmd === 'busctl') {
      const inner = { type: '(ddd)', data: [r, g, b] };
      return { stdout: JSON.stringify({ type: 'v', data: [method === 'Read' ? { type: 'v', data: inner } : inner] }), code: 0 };
    }
    return { stdout: method === 'Read' ? `(<<(${r}, ${g}, ${b})>>,)\n` : `(<(${r}, ${g}, ${b})>,)\n`, code: 0 };
  }
  if (key === 'color-scheme') {
    if (s.scheme === undefined) return { stdout: '', code: 1 };
    if (cmd === 'busctl') return { stdout: JSON.stringify({ type: 'v', data: [{ type: 'u', data: s.scheme }] }), code: 0 };
    return { stdout: `(<uint32 ${s.scheme}>,)\n`, code: 0 };
  }
  return { stdout: '', code: 1 };
}

const camel = (snake: string): string => snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** Render the shipped matugen template the way matugen would. */
function renderMatugen(dark: Palette, light: Palette, mode: 'dark' | 'light'): string {
  const tpl = fs.readFileSync(path.join(ROOT, 'docs/integrations/matugen/vitrine.json'), 'utf8');
  const out = tpl.replace(/\{\{\s*colors\.([a-z_]+)\.(dark|light|default)\.hex\s*\}\}/g, (_m, role: string, s: string) => {
    const p = s === 'dark' ? dark : s === 'light' ? light : mode === 'dark' ? dark : light;
    const v = (p as unknown as Record<string, string>)[camel(role)];
    if (!v) throw new Error(`template references unknown role ${role}`);
    return v;
  });
  expect(out).not.toContain('{{');
  return out;
}

/** A pywal-style 16-colour set: dark background, saturated accents. */
const WAL_DARK = {
  background: '#1a1b26',
  foreground: '#c0caf5',
  colors: ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6', '#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5'],
};

const WAL_LIGHT = {
  background: '#e1e2e7',
  foreground: '#3760bf',
  colors: ['#e9e9ed', '#f52a65', '#587539', '#8c6c3e', '#2e7de9', '#9854f1', '#007197', '#6172b0', '#a1a6c5', '#f52a65', '#587539', '#8c6c3e', '#2e7de9', '#9854f1', '#007197', '#3760bf'],
};

function pywalJson(w: typeof WAL_DARK): string {
  const colors: Record<string, string> = {};
  w.colors.forEach((c, i) => (colors[`color${i}`] = c));
  return JSON.stringify({ wallpaper: '/w.jpg', alpha: '100', special: { background: w.background, foreground: w.foreground, cursor: w.foreground }, colors });
}

/** Render the shipped wallust template the way wallust would. */
function renderWallust(w: typeof WAL_DARK, palette: string): string {
  const tpl = fs.readFileSync(path.join(ROOT, 'docs/integrations/wallust/vitrine.json'), 'utf8');
  const vars: Record<string, string> = { background: w.background, foreground: w.foreground, cursor: w.foreground, palette };
  w.colors.forEach((c, i) => (vars[`color${i}`] = c.toUpperCase()));
  const out = tpl.replace(/\{\{\s*([a-z0-9]+)\s*\}\}/g, (_m, k: string) => {
    const v = vars[k];
    if (v === undefined) throw new Error(`unknown wallust variable ${k}`);
    return v;
  });
  expect(out).not.toContain('{{');
  return out;
}

const ON_PAIRS = [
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
] as const;

function expectReadable(p: Palette, min = 4.5): void {
  for (const [bg, fg] of ON_PAIRS) {
    expect(contrastRatio(p[fg], p[bg]), `${fg} on ${bg} (${p[fg]} on ${p[bg]})`).toBeGreaterThanOrEqual(min);
  }
  for (const c of ['surfaceContainerLowest', 'surfaceContainerLow', 'surfaceContainer', 'surfaceContainerHigh', 'surfaceContainerHighest'] as const) {
    expect(contrastRatio(p.onSurface, p[c]), `onSurface on ${c}`).toBeGreaterThanOrEqual(min);
  }
}

// ---------------------------------------------------------------------------------------
// Roles and built-ins
// ---------------------------------------------------------------------------------------

describe('roles', () => {
  it('lists every colour role of the Palette type', () => {
    expect(PALETTE_ROLES).toHaveLength(28);
    expect(new Set(PALETTE_ROLES).size).toBe(28);
    expect(Object.keys(DUSK).filter((k) => k !== 'scheme' && k !== 'source').sort()).toEqual([...PALETTE_ROLES].sort());
  });
  it('matches role names in any spelling', () => {
    expect(roleFromName('surface_container_high')).toBe('surfaceContainerHigh');
    expect(roleFromName('surface-container-high')).toBe('surfaceContainerHigh');
    expect(roleFromName('SurfaceContainerHigh')).toBe('surfaceContainerHigh');
    expect(roleFromName('on_surface_variant')).toBe('onSurfaceVariant');
    expect(roleFromName('surface_tint')).toBeUndefined();
    expect(kebabRole('inverseOnSurface')).toBe('inverse-on-surface');
  });
  it('validates complete palettes', () => {
    expect(isCompletePalette(DUSK)).toBe(true);
    expect(isCompletePalette({ ...DUSK, primary: '#FFF' })).toBe(false);
    expect(isCompletePalette({ ...DUSK, scheme: 'dim' })).toBe(false);
    expect(isCompletePalette(null)).toBe(false);
  });
});

describe('built-in palettes', () => {
  it('has dusk (dark) and dawn (light), drawn from the brand', () => {
    expect(DUSK.scheme).toBe('dark');
    expect(DAWN.scheme).toBe('light');
    expect(DUSK.primary).toBe('#8c9bff'); // periwinkle
    expect(DUSK.secondary).toBe('#3fe0c9'); // lagoon
    expect(DUSK.tertiary).toBe('#d57cf5'); // orchid
    expect(DUSK.surface).toBe('#0d0f27'); // ink 900
    expect(DUSK.onSurface).toBe('#f3f5ff'); // frost
    expect(DAWN.primary).toBe('#5563e0'); // periwinkle deep
    expect(DAWN.onSurface).toBe('#14162e'); // ink text
  });
  it('is complete and readable', () => {
    for (const p of Object.values(BUILTIN_PALETTES)) {
      expect(isCompletePalette(p)).toBe(true);
      expectReadable(p);
      expect(contrastRatio(p.onSurface, p.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.primary, p.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.outline, p.surface)).toBeGreaterThanOrEqual(3);
    }
  });
  it('orders the surface containers by tone in each scheme', () => {
    const order = ['surfaceContainerLowest', 'surfaceContainerLow', 'surfaceContainer', 'surfaceContainerHigh', 'surfaceContainerHighest'] as const;
    const dusk = order.map((r) => toneOf(DUSK[r]));
    const dawn = order.map((r) => toneOf(DAWN[r]));
    for (let i = 1; i < order.length; i++) {
      expect(dusk[i]!).toBeGreaterThan(dusk[i - 1]!);
      expect(dawn[i]!).toBeLessThan(dawn[i - 1]!);
    }
  });
  it('is frozen', () => {
    expect(Object.isFrozen(BUILTIN_PALETTES)).toBe(true);
    expect(Object.isFrozen(DUSK)).toBe(true);
  });
});

describe('builtinPalette', () => {
  it('returns a copy of the named palette', () => {
    const w: string[] = [];
    const p = builtinPalette('vitrine-dawn', 'auto', w);
    expect(p).toEqual(DAWN);
    expect(p).not.toBe(DAWN);
    expect(w).toEqual([]);
  });
  it('swaps dusk and dawn for a forced scheme, with a warning', () => {
    const w: string[] = [];
    expect(builtinPalette('vitrine-dusk', 'light', w).source).toBe('builtin:vitrine-dawn');
    expect(w[0]).toMatch(/vitrine-dawn/);
  });
  it('follows a scheme hint (the portal preference) without warning', () => {
    const w: string[] = [];
    expect(builtinPalette('vitrine-dusk', 'auto', w, 'light').scheme).toBe('light');
    expect(w).toEqual([]);
  });
  it('falls back to vitrine-dusk for unknown names', () => {
    const w: string[] = [];
    expect(builtinPalette('nope', 'auto', w).source).toBe('builtin:vitrine-dusk');
    expect(w[0]).toMatch(/unknown built-in palette "nope"/);
  });
});

// ---------------------------------------------------------------------------------------
// Derivation
// ---------------------------------------------------------------------------------------

describe('paletteFromAccent', () => {
  const accents = ['#3584e4', '#8c9bff', '#ff0000', '#ffff00', '#00ff88', '#808080', '#000000', '#ffffff', '#e66100', '#9141ac'];
  it('derives complete, readable palettes in both schemes', () => {
    for (const a of accents) {
      for (const scheme of ['dark', 'light'] as const) {
        const p = paletteFromAccent(a, scheme, `test:${a}`);
        expect(isCompletePalette(p), a).toBe(true);
        expect(p.scheme).toBe(scheme);
        expect(p.source).toBe(`test:${a}`);
        expectReadable(p);
      }
    }
  });
  it('uses Material tones: primary 80 / surface 6 in dark, primary 40 / surface 98 in light', () => {
    const d = paletteFromAccent('#3584e4', 'dark', 's');
    const l = paletteFromAccent('#3584e4', 'light', 's');
    expect(toneOf(d.primary)).toBeCloseTo(80, 0);
    expect(toneOf(d.surface)).toBeCloseTo(6, 0);
    expect(toneOf(l.primary)).toBeCloseTo(40, 0);
    expect(toneOf(l.surface)).toBeCloseTo(98, 0);
    expect(l.surfaceContainerLowest).toBe('#ffffff');
    expect(d.shadow).toBe('#000000');
  });
  it('keeps the accent hue for primary and rotates tertiary', () => {
    const p = paletteFromAccent('#3584e4', 'dark', 's');
    const h = rgbToOklch('#3584e4').h;
    expect(hueDistance(rgbToOklch(p.primary).h, h)).toBeLessThan(4);
    expect(hueDistance(rgbToOklch(p.tertiary).h, h + 60)).toBeLessThan(6);
  });
  it('keeps greys grey', () => {
    const p = paletteFromAccent('#808080', 'dark', 's');
    expect(rgbToOklch(p.primary).c).toBeLessThan(0.01);
    expect(rgbToOklch(p.surface).c).toBeLessThan(0.01);
  });
  it('falls back to the brand accent for garbage', () => {
    expect(paletteFromAccent('not a colour', 'dark', 's').primary).toBe(paletteFromAccent('#8c9bff', 'dark', 's').primary);
  });
  it('is deterministic', () => {
    expect(paletteFromAccent('#3584e4', 'light', 's')).toEqual(paletteFromAccent('#3584e4', 'light', 's'));
  });
});

describe('completePalette', () => {
  it('fills a palette from just a primary colour', () => {
    const p = completePalette({ primary: '#E66100' });
    expect(isCompletePalette(p)).toBe(true);
    expect(p.primary).toBe('#e66100');
    expect(p.scheme).toBe('dark');
    expect(contrastRatio(p.onPrimary, p.primary)).toBeGreaterThanOrEqual(4.5);
  });
  it('derives the neutral family from a given surface and ink', () => {
    const p = completePalette({ surface: '#1e1e2e', onSurface: '#cdd6f4', primary: '#cba6f7' });
    expect(p.scheme).toBe('dark');
    expect(p.surface).toBe('#1e1e2e');
    expect(p.background).toBe('#1e1e2e');
    expect(p.onSurface).toBe('#cdd6f4');
    expect(toneOf(p.surfaceContainerHigh)).toBeGreaterThan(toneOf(p.surface));
    expect(toneOf(p.surfaceContainerLowest)).toBeLessThan(toneOf(p.surface));
    expectReadable(p);
  });
  it('infers a light scheme from a light surface', () => {
    const p = completePalette({ surface: '#eff1f5', primary: '#8839ef' });
    expect(p.scheme).toBe('light');
    expect(toneOf(p.surfaceContainerHighest)).toBeLessThan(toneOf(p.surface));
    expectReadable(p);
  });
  it('repairs missing "on" roles but keeps given ones', () => {
    const p = completePalette({ primary: '#ffff00', onPrimary: '#ffffff' }, 'light');
    expect(p.onPrimary).toBe('#ffffff'); // the user's choice, even if poor
    const q = completePalette({ primary: '#ffff00' }, 'light');
    expect(contrastRatio(q.onPrimary, q.primary)).toBeGreaterThanOrEqual(4.5);
  });
  it('ignores invalid values', () => {
    const p = completePalette({ primary: 'nope' as string, surface: '#101010' });
    expect(isCompletePalette(p)).toBe(true);
  });
});

describe('paletteFromAnsi', () => {
  it('maps a dark terminal palette', () => {
    const p = paletteFromAnsi(WAL_DARK, undefined, 'pywal:x')!;
    expect(p.scheme).toBe('dark');
    expect(p.surface).toBe('#1a1b26');
    expect(isCompletePalette(p)).toBe(true);
    expectReadable(p);
    // The primary is one of the vivid accents, not the grey or the background.
    expect(rgbToOklch(p.primary).c).toBeGreaterThan(0.08);
    expect(hueDistance(rgbToOklch(p.primary).h, rgbToOklch(p.secondary).h)).toBeGreaterThanOrEqual(30);
  });
  it('maps a light terminal palette', () => {
    const p = paletteFromAnsi(WAL_LIGHT, undefined, 'pywal:x')!;
    expect(p.scheme).toBe('light');
    expectReadable(p);
    expect(contrastRatio(p.primary, p.surface)).toBeGreaterThanOrEqual(4.5);
  });
  it('honours a scheme hint and needs a background', () => {
    expect(paletteFromAnsi({ ...WAL_DARK }, 'dark', 's')!.scheme).toBe('dark');
    expect(paletteFromAnsi({ colors: [] }, undefined, 's')).toBeUndefined();
    const p = paletteFromAnsi({ colors: ['#101010', '#ff5555'] }, undefined, 's')!;
    expect(isCompletePalette(p)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------------------

describe('parsePaletteJson', () => {
  it('reads the shipped matugen template output, both schemes', () => {
    const text = renderMatugen(DUSK, DAWN, 'light');
    const cand = parsePaletteJson(text)!;
    expect(cand.preferred).toBe('light');
    const auto = resolveCandidate(cand, 'auto', 'matugen:x');
    expect(auto.palette).toEqual({ ...DAWN, source: 'matugen:x' });
    expect(auto.warnings).toEqual([]);
    const dark = resolveCandidate(cand, 'dark', 'matugen:x');
    expect(dark.palette).toEqual({ ...DUSK, source: 'matugen:x' });
    expect(dark.warnings).toEqual([]);
  });
  it('reads matugen 2 raw JSON (colors.<scheme>.<role>)', () => {
    const snake = (p: Palette): Record<string, string> =>
      Object.fromEntries(PALETTE_ROLES.map((r) => [r.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`), p[r]]));
    const text = JSON.stringify({ colors: { dark: snake(DUSK), light: snake(DAWN), amoled: {} }, mode: 'dark', palettes: {} });
    const r = resolveCandidate(parsePaletteJson(text)!, 'auto', 's');
    expect(r.palette.primary).toBe(DUSK.primary);
    expect(r.palette.scheme).toBe('dark');
    expect(resolveCandidate(parsePaletteJson(text)!, 'light', 's').palette.primary).toBe(DAWN.primary);
  });
  it('reads matugen 3/4 raw JSON (colors.<role>.<scheme>), strings or {color}', () => {
    const colors: Record<string, unknown> = {};
    const colors4: Record<string, unknown> = {};
    for (const r of PALETTE_ROLES) {
      const k = r.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
      colors[k] = { dark: DUSK[r], light: DAWN[r], default: DAWN[r] };
      colors4[k] = { dark: { color: DUSK[r] }, light: { color: DAWN[r] }, default: { color: DAWN[r] } };
    }
    colors.surface_tint = { dark: '#ffffff', light: '#000000', default: '#000000' };
    for (const [obj, extra] of [
      [colors, { mode: 'Light', is_dark_mode: false }],
      [colors4, {}],
    ] as const) {
      const cand = parsePaletteJson(JSON.stringify({ ...extra, colors: obj, image: '/w.png', palettes: { primary: { '0': { color: '#000000' } } } }))!;
      expect(cand.preferred).toBe('light');
      expect(resolveCandidate(cand, 'auto', 's').palette).toEqual({ ...DAWN, source: 's' });
      expect(resolveCandidate(cand, 'dark', 's').palette).toEqual({ ...DUSK, source: 's' });
    }
  });
  it('reads a flat Vitrine palette in any key spelling, partial allowed', () => {
    const cand = parsePaletteJson(JSON.stringify({ scheme: 'light', primary: '#5563E0', 'on-surface': '#14162e', surface_container: '#eef1fa', surface: '#f7f8fe' }))!;
    const p = resolveCandidate(cand, 'auto', 'file:x').palette;
    expect(p.scheme).toBe('light');
    expect(p.primary).toBe('#5563e0');
    expect(p.onSurface).toBe('#14162e');
    expect(p.surfaceContainer).toBe('#eef1fa');
    expect(isCompletePalette(p)).toBe(true);
  });
  it('infers the scheme of a flat palette from its surface', () => {
    const cand = parsePaletteJson(JSON.stringify({ surface: '#101018', primary: '#ffb000' }))!;
    expect(cand.preferred).toBe('dark');
  });
  it('recognises pywal and wallust JSON as terminal palettes', () => {
    const cand = parsePaletteJson(pywalJson(WAL_DARK))!;
    expect(cand.ansi?.background).toBe('#1a1b26');
    expect(cand.ansi?.colors).toHaveLength(16);
    const w = parsePaletteJson(renderWallust(WAL_LIGHT, 'Light16'))!;
    expect(w.ansiScheme).toBe('light');
    expect(resolveCandidate(w, 'auto', 's').palette.scheme).toBe('light');
  });
  it('returns undefined for JSON without colours and throws on invalid JSON', () => {
    expect(parsePaletteJson('{"hello": 1}')).toBeUndefined();
    expect(parsePaletteJson('[1,2]')).toBeUndefined();
    expect(() => parsePaletteJson('{nope')).toThrow();
  });
});

describe('parsePaletteCss', () => {
  it('reads --vitrine-* properties and the scheme', () => {
    const css = `/* mine */ :root { --vitrine-scheme: light; --vitrine-primary: #5563e0 !important; --vitrine-on-surface: rgb(20 22 46); --vitrine-surface: #f7f8fe; --vitrine-glass-0: rgba(0,0,0,.5); }`;
    const cand = parsePaletteCss(css)!;
    expect(cand.preferred).toBe('light');
    const p = resolveCandidate(cand, 'auto', 'file:x').palette;
    expect(p.primary).toBe('#5563e0');
    expect(p.onSurface).toBe('#14162e');
  });
  it('reads --md-sys-color-* with color-scheme, first declaration wins', () => {
    const css = `:root { color-scheme: dark; --md-sys-color-primary: #d0bcff; --md-sys-color-surface: #141218; --md-sys-color-on-surface: #e6e0e9; }
      .light { --md-sys-color-primary: #6750a4; }`;
    const cand = parsePaletteCss(css)!;
    expect(cand.preferred).toBe('dark');
    const p = resolveCandidate(cand, 'auto', 's').palette;
    expect(p.primary).toBe('#d0bcff');
    expect(p.surface).toBe('#141218');
    expect(isCompletePalette(p)).toBe(true);
  });
  it('reads --mat-sys-* and --gm3-sys-color-* too, and infers the scheme', () => {
    const cand = parsePaletteCss(':root{--gm3-sys-color-surface: rgb(255 255 255 / 1); --mat-sys-primary:#0b57d0}')!;
    expect(cand.preferred).toBe('light');
  });
  it('returns undefined without colours', () => {
    expect(parsePaletteCss('body { color: red }')).toBeUndefined();
    expect(parsePaletteCss(':root { --vitrine-primary: var(--x); }')).toBeUndefined();
  });
  it('is chosen by extension or by sniffing', () => {
    expect(parsePaletteText(':root{--vitrine-primary:#fff}', '/a/b.css')).toBeDefined();
    expect(parsePaletteText('{"primary":"#fff"}', '/a/b')).toBeDefined();
    expect(parsePaletteText(':root{--vitrine-primary:#fff}', '/a/b')).toBeDefined();
  });
});

describe('resolveCandidate', () => {
  it('regenerates from the primary when the forced scheme is missing, with a warning', () => {
    const cand = parsePaletteJson(JSON.stringify({ scheme: 'dark', primary: '#8c9bff', surface: '#0d0f27' }))!;
    const r = resolveCandidate(cand, 'light', 'file:/p.json');
    expect(r.palette.scheme).toBe('light');
    expect(r.palette.source).toBe('file:/p.json (regenerated light)');
    expect(r.warnings[0]).toMatch(/theme\.scheme = "light"/);
    expectReadable(r.palette);
  });
  it('throws for a terminal palette without a background', () => {
    expect(() => resolveCandidate({ variants: {}, ansi: { colors: [] } }, 'auto', 's')).toThrow();
  });
});

describe('portal output parsing', () => {
  it('reads busctl JSON', () => {
    expect(portalNumbers('{"type":"v","data":[{"type":"(ddd)","data":[0.2,0.5,0.9]}]}')).toEqual([0.2, 0.5, 0.9]);
    expect(parsePortalAccent('{"type":"v","data":[{"type":"(ddd)","data":[1,0,0]}]}')).toBe('#ff0000');
    expect(parsePortalScheme('{"type":"v","data":[{"type":"u","data":1}]}')).toBe('dark');
    // Deprecated Read: a variant inside a variant.
    expect(parsePortalScheme('{"type":"v","data":[{"type":"v","data":{"type":"u","data":2}}]}')).toBe('light');
  });
  it('reads gdbus text, ignoring type names', () => {
    expect(parsePortalAccent('(<(0.20784313976764679, 0.51764708757400513, 0.89411765336990356)>,)')).toBe('#3584e4');
    expect(parsePortalScheme('(<uint32 2>,)')).toBe('light');
    expect(parsePortalScheme('(<<uint32 1>>,)')).toBe('dark');
    expect(portalNumbers('(<(1e-1, 2.5E-1, 0.5)>,)')).toEqual([0.1, 0.25, 0.5]);
  });
  it('treats out-of-range accents and "no preference" as unset', () => {
    expect(parsePortalAccent('(<(-1.0, -1.0, -1.0)>,)')).toBeUndefined();
    expect(parsePortalAccent('(<(1.5, 0, 0)>,)')).toBeUndefined();
    expect(parsePortalAccent('(<(0.5, 0.5)>,)')).toBeUndefined();
    expect(parsePortalAccent('')).toBeUndefined();
    expect(parsePortalScheme('(<uint32 0>,)')).toBeUndefined();
    expect(parsePortalScheme('garbage')).toBeUndefined();
    expect(portalNumbers('{bad json')).toEqual([]);
  });
});

describe('readPortalAppearance', () => {
  it('uses busctl ReadOne when available', async () => {
    const calls: Calls = { reads: [], execs: [] };
    const d = deps({}, { tools: ['busctl', 'gdbus'], accent: [0.2, 0.5, 0.9], scheme: 2 }, calls);
    const r = await readPortalAppearance(d.exec!);
    expect(r).toEqual({ accent: '#3380e6', scheme: 'light', reachable: true });
    expect(calls.execs).toHaveLength(2);
    expect(calls.execs[0]).toMatch(/^busctl --user --json=short call org\.freedesktop\.portal\.Desktop .* ReadOne ss org\.freedesktop\.appearance accent-color$/);
  });
  it('falls back to gdbus, and to the deprecated Read method', async () => {
    const calls: Calls = { reads: [], execs: [] };
    const d = deps({}, { tools: ['gdbus'], accent: [1, 0, 0], scheme: 1, oldPortal: true }, calls);
    const r = await readPortalAppearance(d.exec!);
    expect(r).toEqual({ accent: '#ff0000', scheme: 'dark', reachable: true });
    // busctl is tried once, then skipped for the second key.
    expect(calls.execs.filter((c) => c.startsWith('busctl'))).toHaveLength(1);
  });
  it('reports an unreachable portal', async () => {
    const r = await readPortalAppearance(deps({}, { tools: [] }).exec!);
    expect(r).toEqual({ reachable: false });
  });
  it('survives an exec that throws non-ENOENT errors', async () => {
    const r = await readPortalAppearance(async () => {
      throw new Error('boom');
    });
    expect(r.reachable).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------
// Paths and loadPalette
// ---------------------------------------------------------------------------------------

describe('palette paths', () => {
  it('uses the Vitrine cache dir and pywal cache', () => {
    expect(palettePaths({ env: ENV, home: HOME })).toEqual({ matugen: MATUGEN, wallust: WALLUST, pywal: PYWAL });
    expect(palettePaths({ env: { VITRINE_HOME: '/vh', PYWAL_CACHE_DIR: '~/wal' }, home: HOME })).toEqual({
      matugen: '/vh/cache/palette-matugen.json',
      wallust: '/vh/cache/palette-wallust.json',
      pywal: '/home/u/wal/colors.json',
    });
  });
  it('resolves theme.file with ~ and relative to the config dir', () => {
    const d = { env: ENV, home: HOME };
    expect(paletteFilePath('~/p.json', d)).toBe('/home/u/p.json');
    expect(paletteFilePath('palette.css', d)).toBe('/xcfg/vitrine/palette.css');
    expect(paletteFilePath('/abs/x.json', d)).toBe('/abs/x.json');
  });
  it('lists the files to watch, whether or not they exist', () => {
    const d = { env: ENV, home: HOME };
    expect(paletteWatchList(settings({ source: 'auto' }), d)).toEqual([MATUGEN, WALLUST, PYWAL]);
    expect(paletteWatchList(settings({ source: 'matugen' }), d)).toEqual([MATUGEN]);
    expect(paletteWatchList(settings({ source: 'wallust' }), d)).toEqual([WALLUST]);
    expect(paletteWatchList(settings({ source: 'pywal' }), d)).toEqual([PYWAL]);
    expect(paletteWatchList(settings({ source: 'file', file: '~/x.css' }), d)).toEqual(['/home/u/x.css']);
    expect(paletteWatchList(settings({ source: 'file' }), d)).toEqual([]);
    expect(paletteWatchList(settings({ source: 'portal' }), d)).toEqual([]);
    expect(paletteWatchList(settings({ source: 'builtin' }), d)).toEqual([]);
  });
});

describe('loadPalette: explicit sources', () => {
  it('builtin', async () => {
    const r = await loadPalette(settings({ source: 'builtin', fallback: 'vitrine-dawn' }), deps({}));
    expect(r).toEqual({ palette: { ...DAWN }, warnings: [], watch: [] });
  });
  it('builtin with a forced scheme swaps dusk/dawn and warns', async () => {
    const r = await loadPalette(settings({ source: 'builtin', scheme: 'light' }), deps({}));
    expect(r.palette.source).toBe('builtin:vitrine-dawn');
    expect(r.warnings).toHaveLength(1);
  });
  it('matugen: follows matugen\'s mode, or picks the forced scheme without regenerating', async () => {
    const files = { [MATUGEN]: renderMatugen(DUSK, DAWN, 'dark') };
    const auto = await loadPalette(settings({ source: 'matugen' }), deps(files));
    expect(auto.palette).toEqual({ ...DUSK, source: `matugen:${MATUGEN}` });
    expect(auto.warnings).toEqual([]);
    expect(auto.watch).toEqual([MATUGEN]);
    const light = await loadPalette(settings({ source: 'matugen', scheme: 'light' }), deps(files));
    expect(light.palette).toEqual({ ...DAWN, source: `matugen:${MATUGEN}` });
    expect(light.warnings).toEqual([]);
  });
  it('matugen missing: built-in fallback with a pointer to the docs', async () => {
    const r = await loadPalette(settings({ source: 'matugen' }), deps({}));
    expect(r.palette).toEqual({ ...DUSK });
    expect(r.warnings[0]).toMatch(/no palette at .*palette-matugen\.json .*docs\/integrations\/matugen/);
    expect(r.watch).toEqual([MATUGEN]);
  });
  it('matugen invalid: warns and falls back', async () => {
    const r = await loadPalette(settings({ source: 'matugen' }), deps({ [MATUGEN]: '{ not json' }));
    expect(r.palette.source).toBe('builtin:vitrine-dusk');
    expect(r.warnings[0]).toMatch(/cannot parse/);
  });
  it('wallust: maps the template output', async () => {
    const r = await loadPalette(settings({ source: 'wallust' }), deps({ [WALLUST]: renderWallust(WAL_DARK, 'Dark16') }));
    expect(r.palette.scheme).toBe('dark');
    expect(r.palette.source).toBe(`wallust:${WALLUST}`);
    expect(r.palette.surface).toBe('#1a1b26');
    expect(r.warnings).toEqual([]);
  });
  it('pywal: maps colors.json; a conflicting forced scheme regenerates with a warning', async () => {
    const files = { [PYWAL]: pywalJson(WAL_DARK) };
    const auto = await loadPalette(settings({ source: 'pywal' }), deps(files));
    expect(auto.palette.scheme).toBe('dark');
    expect(auto.warnings).toEqual([]);
    const light = await loadPalette(settings({ source: 'pywal', scheme: 'light' }), deps(files));
    expect(light.palette.scheme).toBe('light');
    expect(light.palette.source).toMatch(/regenerated light/);
    expect(light.warnings[0]).toMatch(/derived a light palette/);
    expectReadable(light.palette);
  });
  it('file: JSON, CSS, relative paths, and errors', async () => {
    const json = await loadPalette(settings({ source: 'file', file: '~/p.json' }), deps({ '/home/u/p.json': '{"primary":"#e66100","scheme":"light"}' }));
    expect(json.palette.primary).toBe('#e66100');
    expect(json.palette.scheme).toBe('light');
    expect(json.palette.source).toBe('file:/home/u/p.json');
    expect(json.watch).toEqual(['/home/u/p.json']);

    const css = await loadPalette(
      settings({ source: 'file', file: 'colors.css' }),
      deps({ '/xcfg/vitrine/colors.css': ':root { --md-sys-color-primary: #d0bcff; --md-sys-color-surface: #141218; }' }),
    );
    expect(css.palette.primary).toBe('#d0bcff');
    expect(css.palette.scheme).toBe('dark');

    const missing = await loadPalette(settings({ source: 'file', file: '/nope.json' }), deps({}));
    expect(missing.palette.source).toBe('builtin:vitrine-dusk');
    expect(missing.warnings[0]).toMatch(/does not exist/);

    const unset = await loadPalette(settings({ source: 'file' }), deps({}));
    expect(unset.warnings[0]).toMatch(/theme\.file is not set/);

    const empty = await loadPalette(settings({ source: 'file', file: '/e.css' }), deps({ '/e.css': 'body{}' }));
    expect(empty.warnings[0]).toMatch(/no palette colours/);
  });
  it('file: unreadable (not ENOENT) is a warning, not a crash', async () => {
    const d: PaletteDeps = {
      ...deps({}),
      readFile: async () => {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      },
    };
    const r = await loadPalette(settings({ source: 'file', file: '/x.json' }), d);
    expect(r.palette.source).toBe('builtin:vitrine-dusk');
    expect(r.warnings.join('\n')).toMatch(/cannot read .*EACCES/);
  });
  it('portal: derives from the accent and follows the colour scheme', async () => {
    const r = await loadPalette(settings({ source: 'portal' }), deps({}, { tools: ['busctl'], accent: [0.2078, 0.5176, 0.8941], scheme: 2 }));
    expect(r.palette.scheme).toBe('light');
    expect(r.palette.source).toBe('portal:accent-color #3584e4, color-scheme light');
    expect(r.palette).toEqual({ ...paletteFromAccent('#3584e4', 'light', r.palette.source) });
    expect(r.watch).toEqual([]);
    const forced = await loadPalette(settings({ source: 'portal', scheme: 'dark' }), deps({}, { tools: ['busctl'], accent: [0.2078, 0.5176, 0.8941], scheme: 2 }));
    expect(forced.palette.scheme).toBe('dark');
    expect(forced.warnings).toEqual([]);
  });
  it('portal without an accent uses the built-in in the portal\'s scheme', async () => {
    const r = await loadPalette(settings({ source: 'portal' }), deps({}, { tools: ['gdbus'], scheme: 2 }));
    expect(r.palette.source).toBe('builtin:vitrine-dawn');
    expect(r.warnings[0]).toMatch(/no accent colour/);
  });
  it('portal unreachable: warns and falls back', async () => {
    const r = await loadPalette(settings({ source: 'portal' }), deps({}, { tools: [] }));
    expect(r.palette.source).toBe('builtin:vitrine-dusk');
    expect(r.warnings[0]).toMatch(/not reachable/);
  });
});

describe('loadPalette: auto chain', () => {
  it('matugen first', async () => {
    const calls: Calls = { reads: [], execs: [] };
    const r = await loadPalette(
      settings(),
      deps({ [MATUGEN]: renderMatugen(DUSK, DAWN, 'light'), [WALLUST]: renderWallust(WAL_DARK, 'dark'), [PYWAL]: pywalJson(WAL_DARK) }, undefined, calls),
    );
    expect(r.palette.source).toBe(`matugen:${MATUGEN}`);
    expect(r.palette.scheme).toBe('light');
    expect(r.watch).toEqual([MATUGEN, WALLUST, PYWAL]);
    expect(calls.reads).toEqual([MATUGEN]);
    expect(calls.execs).toEqual([]);
  });
  it('then wallust, then pywal', async () => {
    const w = await loadPalette(settings(), deps({ [WALLUST]: renderWallust(WAL_LIGHT, 'light'), [PYWAL]: pywalJson(WAL_DARK) }));
    expect(w.palette.source).toBe(`wallust:${WALLUST}`);
    const p = await loadPalette(settings(), deps({ [PYWAL]: pywalJson(WAL_DARK) }));
    expect(p.palette.source).toBe(`pywal:${PYWAL}`);
    expect(p.warnings).toEqual([]);
  });
  it('skips a broken source with a warning and carries on', async () => {
    const r = await loadPalette(settings(), deps({ [MATUGEN]: '{"x":1}', [PYWAL]: pywalJson(WAL_DARK) }));
    expect(r.palette.source).toBe(`pywal:${PYWAL}`);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/matugen: no palette colours/);
  });
  it('then the portal accent', async () => {
    const r = await loadPalette(settings(), deps({}, { tools: ['busctl'], accent: [1, 0.4, 0], scheme: 1 }));
    expect(r.palette.source).toMatch(/^portal:accent-color #ff6600/);
    expect(r.palette.scheme).toBe('dark');
    expect(r.warnings).toEqual([]);
  });
  it('then the built-in, quietly, following the portal scheme if any', async () => {
    const none = await loadPalette(settings(), deps({}));
    expect(none).toEqual({ palette: { ...DUSK }, warnings: [], watch: [MATUGEN, WALLUST, PYWAL] });
    const light = await loadPalette(settings(), deps({}, { tools: ['busctl'], scheme: 2 }));
    expect(light.palette.source).toBe('builtin:vitrine-dawn');
    expect(light.warnings).toEqual([]);
  });
  it('a forced scheme applies to every link of the chain', async () => {
    const r = await loadPalette(settings({ scheme: 'light' }), deps({}, { tools: ['busctl'], accent: [1, 0.4, 0], scheme: 1 }));
    expect(r.palette.scheme).toBe('light');
  });
});

describe('loadPalette never throws', () => {
  it('survives throwing dependencies and garbage settings', async () => {
    const bad: PaletteDeps = {
      env: ENV,
      home: HOME,
      readFile: () => {
        throw new Error('sync throw');
      },
      exec: () => {
        throw new Error('sync throw');
      },
    };
    const r = await loadPalette(settings(), bad);
    expect(isCompletePalette(r.palette)).toBe(true);
    const g = await loadPalette({ source: 'weird', scheme: 'purple', fallback: 'nope' } as unknown as ThemeSettings, deps({}));
    expect(isCompletePalette(g.palette)).toBe(true);
    expect(g.warnings.join('\n')).toMatch(/unknown source "weird"/);
    expect(g.warnings.join('\n')).toMatch(/unknown built-in palette "nope"/);
    const n = await loadPalette(null as unknown as ThemeSettings, deps({}));
    expect(n.palette.source).toBe('builtin:vitrine-dusk');
  });
});

// ---------------------------------------------------------------------------------------
// First paint: portal time budget and the last-palette cache (first-run review #6)
// ---------------------------------------------------------------------------------------

describe('portal time budget', () => {
  /** An exec whose every call hangs until its timeout, like D-Bus with a broken portal backend. */
  const hanging = (calls: string[]): NonNullable<PaletteDeps['exec']> => (cmd, _args, opts) => {
    calls.push(cmd);
    return new Promise((resolve) => setTimeout(() => resolve({ stdout: '', code: 1, timedOut: true }), opts?.timeoutMs ?? 2500));
  };

  it('stops at the first call that times out, within the budget', async () => {
    const calls: string[] = [];
    const t0 = Date.now();
    const r = await readPortalAppearance(hanging(calls), { budgetMs: 120 });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r).toEqual({ reachable: false, timedOut: true });
    expect(calls).toEqual(['busctl']); // not 8 calls of 2.5 s each
  });

  it('enforces the budget even when exec ignores its timeout', async () => {
    const never: NonNullable<PaletteDeps['exec']> = () => new Promise(() => {});
    const t0 = Date.now();
    const r = await readPortalAppearance(never, { budgetMs: 80 });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r.timedOut).toBe(true);
  });

  it('loadPalette falls back to the built-in, says why, and flags the result as timed out', async () => {
    const r = await loadPalette(settings({ source: 'portal' }), { ...deps({}), exec: hanging([]), portalBudgetMs: 60 });
    expect(r.timedOut).toBe(true);
    expect(r.palette.source).toBe('builtin:vitrine-dusk');
    expect(r.warnings.join('\n')).toMatch(/did not answer within 0\.1 s/);
    const auto = await loadPalette(settings(), { ...deps({}), exec: hanging([]), portalBudgetMs: 60 });
    expect(auto.timedOut).toBe(true);
    const fine = await loadPalette(settings({ source: 'portal' }), deps({}, { tools: ['busctl'], accent: [1, 0, 0] }));
    expect(fine.timedOut).toBeUndefined();
  });
});

describe('last-palette cache', () => {
  it('round-trips per settings, and ignores other settings and junk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-pcache-'));
    const o = { env: { VITRINE_HOME: dir } };
    try {
      const s = settings({ source: 'portal' });
      expect(readCachedPalette(s, o)).toBeUndefined();
      expect(writeCachedPalette(s, DAWN, o)).toBe(true);
      expect(writeCachedPalette(s, DAWN, o)).toBe(false); // unchanged: no write
      expect(readCachedPalette(s, o)).toEqual(DAWN);
      expect(readCachedPalette({ ...s, opacity: 0.5, radius: 3 }, o)).toEqual(DAWN); // look-only settings don't matter
      expect(readCachedPalette(settings({ source: 'matugen' }), o)).toBeUndefined();
      expect(readCachedPalette(settings({ source: 'portal', scheme: 'light' }), o)).toBeUndefined();
      expect(paletteCacheFile(o)).toBe(path.join(dir, 'cache', 'last-palette.json'));
      fs.writeFileSync(paletteCacheFile(o), '{"version":1,"key":"x","palette":{}}');
      expect(readCachedPalette(s, o)).toBeUndefined();
      fs.writeFileSync(paletteCacheFile(o), 'not json');
      expect(readCachedPalette(s, o)).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** `vitrine theme [--json] [--css <id>] [--source X]` */
import { parseArgs } from 'node:util';
import { loadConfig, resolveApp } from '../../core/config';
import type { Palette, PaletteSourceKind, ThemeSettings } from '../../core/types';
import { CliError, UsageError, type CliContext } from '../context';
import { makeStyle, padEnd, type Style } from '../style';

const SOURCES: readonly PaletteSourceKind[] = ['auto', 'matugen', 'wallust', 'pywal', 'file', 'portal', 'builtin'];

/** WCAG relative luminance of `#rrggbb`. */
export function luminance(hex: string): number {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}

/** WCAG contrast ratio, 1–21. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function grade(ratio: number): string {
  if (ratio >= 7) return 'AAA';
  if (ratio >= 4.5) return 'AA';
  if (ratio >= 3) return 'AA large';
  return 'low';
}

type Role = Exclude<keyof Palette, 'scheme' | 'source'>;

/** Each row: a role, and the role it is read against (its "on" colour, or the surface). */
export const PALETTE_ROWS: ReadonlyArray<[Role, Role | null]> = [
  ['primary', 'onPrimary'],
  ['primaryContainer', 'onPrimaryContainer'],
  ['secondary', 'onSecondary'],
  ['secondaryContainer', 'onSecondaryContainer'],
  ['tertiary', 'onTertiary'],
  ['error', 'onError'],
  ['background', 'onBackground'],
  ['surface', 'onSurface'],
  ['surfaceVariant', 'onSurfaceVariant'],
  ['surfaceContainerLowest', 'onSurface'],
  ['surfaceContainerLow', 'onSurface'],
  ['surfaceContainer', 'onSurface'],
  ['surfaceContainerHigh', 'onSurface'],
  ['surfaceContainerHighest', 'onSurface'],
  ['inverseSurface', 'inverseOnSurface'],
  ['outline', 'surface'],
  ['outlineVariant', 'surface'],
  ['shadow', null],
];

/** The swatch table: two columns (role, and what it is read against), hex values and a contrast note. */
export function renderPalette(p: Palette, s: Style): string {
  const lines: string[] = [];
  const nameW = 24;
  for (const [role, on] of PALETTE_ROWS) {
    const bg = p[role];
    const fg = on ? p[on] : undefined;
    const left = `${s.swatch(' Aa ', bg, fg)} ${padEnd(role, nameW)} ${bg}`;
    if (!on || !fg) {
      lines.push(`  ${left}`);
      continue;
    }
    const ratio = contrast(bg, fg);
    const g = grade(ratio);
    const note = `${ratio.toFixed(1).padStart(4)}:1 ${g === 'low' ? s.red(g) : g === 'AA large' ? s.yellow(g) : s.green(g)}`;
    const right = `${s.swatch(' Aa ', fg, bg)} ${padEnd(on, nameW)} ${fg}`;
    lines.push(`  ${left}   ${right}   ${note}`);
  }
  return lines.join('\n');
}

async function loadThemeModules(): Promise<{
  palette: typeof import('../../core/palette/index');
  theme: typeof import('../../core/theme/index');
}> {
  try {
    const [palette, theme] = await Promise.all([import('../../core/palette/index.js'), import('../../core/theme/index.js')]);
    return { palette, theme };
  } catch (e) {
    throw new CliError(`The theme engine is not available (${(e as Error).message}). Run \`npm run build\`.`);
  }
}

export async function run(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { json: { type: 'boolean' }, css: { type: 'string' }, source: { type: 'string' } },
  });
  if (positionals.length > 0) throw new UsageError('theme takes no arguments');
  if (values.source !== undefined && !SOURCES.includes(values.source as PaletteSourceKind)) {
    throw new UsageError(`--source must be one of ${SOURCES.join(', ')}`);
  }
  const { config, warnings: configWarnings } = loadConfig({ env: ctx.env });
  const settings: ThemeSettings = { ...config.theme, ...(values.source ? { source: values.source as PaletteSourceKind } : {}) };
  const mods = await loadThemeModules();
  const { palette, warnings } = await mods.palette.loadPalette(settings, { env: ctx.env, ...(ctx.env.HOME ? { home: ctx.env.HOME } : {}) });
  const e = makeStyle(ctx.stderr, ctx.env);

  if (values.css !== undefined) {
    let app;
    try {
      app = resolveApp(config, values.css);
    } catch (err) {
      throw new CliError((err as Error).message);
    }
    for (const w of warnings) ctx.stderr.write(`${e.warn} ${w}\n`);
    const tctx = mods.theme.themeContext(app, settings, palette);
    ctx.stdout.write(`${mods.theme.buildCss(tctx).trimEnd()}\n`);
    return 0;
  }
  if (values.json) {
    for (const w of warnings) ctx.stderr.write(`${e.warn} ${w}\n`);
    ctx.stdout.write(`${JSON.stringify(palette, null, 2)}\n`);
    return 0;
  }

  const s = makeStyle(ctx.stdout, ctx.env);
  ctx.stdout.write(
    `${s.bold('Palette')}  ${palette.source}  ${s.dim(`(${palette.scheme}; source setting "${settings.source}")`)}\n\n` +
      `${renderPalette(palette, s)}\n`,
  );
  if (!s.enabled) ctx.stdout.write('\n(Colour swatches need a terminal; NO_COLOR is respected.)\n');
  const all = [...warnings, ...configWarnings.map((w) => `config: ${w}`)];
  if (all.length > 0) {
    ctx.stdout.write('\n');
    for (const w of all) ctx.stdout.write(`${s.warn} ${w}\n`);
  }
  ctx.stdout.write(s.dim(`\nGlass opacity ${settings.opacity}, radius ${settings.radius}px. \`vitrine theme --css <id>\` shows an app's CSS.\n`));
  return 0;
}

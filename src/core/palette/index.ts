/**
 * Palette loading: turn ThemeSettings into a complete {@link Palette}.
 *
 * Sources (ThemeSettings.source):
 *   matugen  `cacheDir()/palette-matugen.json`, written by docs/integrations/matugen/vitrine.json
 *   wallust  `cacheDir()/palette-wallust.json`, written by docs/integrations/wallust/vitrine.json
 *   pywal    `$PYWAL_CACHE_DIR/colors.json` (default `~/.cache/wal/colors.json`)
 *   file     ThemeSettings.file: Vitrine palette JSON, matugen's own JSON, pywal JSON, or CSS
 *   portal   xdg-desktop-portal `org.freedesktop.appearance` accent-color + color-scheme
 *   builtin  BUILTIN_PALETTES[ThemeSettings.fallback]
 *   auto     matugen → wallust → pywal → portal → builtin (missing sources are skipped quietly)
 *
 * {@link loadPalette} never throws: every failure becomes a warning and the built-in fallback.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import type { Palette, Scheme, ThemeSettings } from '../types';
import { cacheDir, configDir, expandHome, homeDir, type PathOptions } from '../paths';
import { BUILTIN_COUNTERPARTS, BUILTIN_PALETTES, DEFAULT_BUILTIN } from './builtin';
import { paletteFromAccent } from './derive';
import { parsePaletteText, parsePortalAccent, parsePortalScheme, resolveCandidate } from './parse';
import { isCompletePalette } from './roles';

export { BUILTIN_PALETTES, BUILTIN_COUNTERPARTS, DEFAULT_BUILTIN } from './builtin';
export { paletteFromAccent, completePalette, paletteFromAnsi, keyTone, FALLBACK_ACCENT } from './derive';
export type { AnsiColors } from './derive';
export {
  parsePaletteJson,
  parsePaletteCss,
  parsePaletteText,
  parsePortalAccent,
  parsePortalScheme,
  portalNumbers,
  resolveCandidate,
} from './parse';
export type { PaletteCandidate } from './parse';
export { PALETTE_ROLES, roleFromName, kebabRole, isCompletePalette } from './roles';
export type { PaletteRole, PartialPalette } from './roles';

export interface PaletteDeps {
  env?: Readonly<Record<string, string | undefined>>;
  home?: string;
  /** Defaults to fs.promises.readFile(p, 'utf8'). Missing files should reject with code ENOENT. */
  readFile?: (p: string) => Promise<string>;
  /**
   * Runs a command for the portal source. Resolves with stdout and the exit code even when the
   * command fails; rejects only when it cannot run at all (ENOENT).
   */
  exec?: (cmd: string, args: string[]) => Promise<{ stdout: string; code: number }>;
}

export interface PaletteResult {
  palette: Palette;
  warnings: string[];
  /** absolute files to watch for live re-theming */
  watch: string[];
}

/** Where each file-based source lives, for this environment. */
export function palettePaths(deps: PaletteDeps = {}): { matugen: string; wallust: string; pywal: string } {
  const o: PathOptions = pathOptions(deps);
  const env = deps.env ?? process.env;
  const walDir = env.PYWAL_CACHE_DIR?.trim() ? path.resolve(expandHome(env.PYWAL_CACHE_DIR.trim(), o)) : path.join(homeDir(o), '.cache', 'wal');
  return {
    matugen: path.join(cacheDir(o), 'palette-matugen.json'),
    wallust: path.join(cacheDir(o), 'palette-wallust.json'),
    pywal: path.join(walDir, 'colors.json'),
  };
}

/** ThemeSettings.file, `~`-expanded; relative paths are taken from the config directory. */
export function paletteFilePath(file: string, deps: PaletteDeps = {}): string {
  const o = pathOptions(deps);
  const p = expandHome(file.trim(), o);
  return path.isAbsolute(p) ? path.normalize(p) : path.resolve(configDir(o), p);
}

/** The files whose change should trigger a reload for these settings (whether or not they exist yet). */
export function paletteWatchList(settings: ThemeSettings, deps: PaletteDeps = {}): string[] {
  const p = palettePaths(deps);
  switch (settings.source) {
    case 'matugen':
      return [p.matugen];
    case 'wallust':
      return [p.wallust];
    case 'pywal':
      return [p.pywal];
    case 'file':
      return settings.file?.trim() ? [paletteFilePath(settings.file, deps)] : [];
    case 'auto':
      return [p.matugen, p.wallust, p.pywal];
    default:
      return [];
  }
}

function pathOptions(deps: PaletteDeps): PathOptions {
  return { ...(deps.env ? { env: deps.env } : {}), ...(deps.home !== undefined ? { home: deps.home } : {}) };
}

const defaultReadFile = (p: string): Promise<string> => fs.promises.readFile(p, 'utf8');

/** execFile wrapper: resolves with stdout + exit code; rejects only when the command can't start. */
export function defaultExec(cmd: string, args: string[]): Promise<{ stdout: string; code: number }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 2500, encoding: 'utf8', windowsHide: true }, (err, stdout) => {
      if (err && typeof (err as NodeJS.ErrnoException).code === 'string') {
        reject(err);
        return;
      }
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ stdout: String(stdout ?? ''), code });
    });
  });
}

const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function isMissing(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

type Requested = Scheme | 'auto';

function requestedScheme(settings: ThemeSettings): Requested {
  return settings.scheme === 'dark' || settings.scheme === 'light' ? settings.scheme : 'auto';
}

interface FileAttempt {
  palette?: Palette;
  missing: boolean;
  warnings: string[];
}

async function fromFile(kind: string, file: string, requested: Requested, read: (p: string) => Promise<string>): Promise<FileAttempt> {
  let text: string;
  try {
    text = await read(file);
  } catch (e) {
    if (isMissing(e)) return { missing: true, warnings: [] };
    return { missing: false, warnings: [`${kind}: cannot read ${file}: ${errMessage(e)}`] };
  }
  const source = `${kind}:${file}`;
  try {
    const cand = parsePaletteText(text, file);
    if (!cand) return { missing: false, warnings: [`${kind}: no palette colours found in ${file}`] };
    const { palette, warnings } = resolveCandidate(cand, requested, source);
    if (!isCompletePalette(palette)) return { missing: false, warnings: [...warnings, `${kind}: incomplete palette in ${file}`] };
    return { palette, missing: false, warnings };
  } catch (e) {
    return { missing: false, warnings: [`${kind}: cannot parse ${file}: ${errMessage(e)}`] };
  }
}

// ---------------------------------------------------------------------------------------
// Portal
// ---------------------------------------------------------------------------------------

export interface PortalAppearance {
  /** The accent colour, when the desktop sets one. */
  accent?: string;
  /** The desktop's light/dark preference, when it has one. */
  scheme?: Scheme;
  /** False when neither busctl nor gdbus could reach the portal. */
  reachable: boolean;
}

const PORTAL_DEST = 'org.freedesktop.portal.Desktop';
const PORTAL_PATH = '/org/freedesktop/portal/desktop';
const PORTAL_IFACE = 'org.freedesktop.portal.Settings';
const APPEARANCE = 'org.freedesktop.appearance';

function portalCommands(key: string): { tool: string; cmd: string; args: string[] }[] {
  const out: { tool: string; cmd: string; args: string[] }[] = [];
  for (const method of ['ReadOne', 'Read']) {
    out.push({
      tool: 'busctl',
      cmd: 'busctl',
      args: ['--user', '--json=short', 'call', PORTAL_DEST, PORTAL_PATH, PORTAL_IFACE, method, 'ss', APPEARANCE, key],
    });
  }
  for (const method of ['ReadOne', 'Read']) {
    out.push({
      tool: 'gdbus',
      cmd: 'gdbus',
      args: ['call', '--session', '--dest', PORTAL_DEST, '--object-path', PORTAL_PATH, '--method', `${PORTAL_IFACE}.${method}`, APPEARANCE, key],
    });
  }
  return out;
}

/**
 * Read the portal's accent colour and colour scheme through busctl, falling back to gdbus
 * and to the deprecated `Read` method. Never throws.
 */
export async function readPortalAppearance(exec: NonNullable<PaletteDeps['exec']>): Promise<PortalAppearance> {
  const missingTools = new Set<string>();
  let reachable = false;
  const read = async (key: string): Promise<string | undefined> => {
    for (const c of portalCommands(key)) {
      if (missingTools.has(c.tool)) continue;
      try {
        const r = await exec(c.cmd, c.args);
        if (r.code === 0 && r.stdout.trim() !== '') {
          reachable = true;
          return r.stdout;
        }
      } catch {
        missingTools.add(c.tool);
      }
    }
    return undefined;
  };
  const accentOut = await read('accent-color');
  const schemeOut = await read('color-scheme');
  const accent = accentOut === undefined ? undefined : parsePortalAccent(accentOut);
  const scheme = schemeOut === undefined ? undefined : parsePortalScheme(schemeOut);
  return { ...(accent ? { accent } : {}), ...(scheme ? { scheme } : {}), reachable };
}

function fromPortal(p: PortalAppearance, requested: Requested, fallbackScheme: Scheme): Palette | undefined {
  if (!p.accent) return undefined;
  const scheme: Scheme = requested !== 'auto' ? requested : (p.scheme ?? fallbackScheme);
  return paletteFromAccent(p.accent, scheme, `portal:accent-color ${p.accent}${p.scheme ? `, color-scheme ${p.scheme}` : ''}`);
}

// ---------------------------------------------------------------------------------------
// Built-in
// ---------------------------------------------------------------------------------------

/**
 * The fallback built-in for a requested scheme. `hint` is a scheme preference that is not a
 * user override (the portal's), so following it does not warn.
 */
export function builtinPalette(name: string, requested: Requested, warnings: string[], hint?: Scheme): Palette {
  let key = name;
  let base = BUILTIN_PALETTES[key];
  if (!base) {
    warnings.push(`theme.fallback: unknown built-in palette "${name}"; using "${DEFAULT_BUILTIN}" (known: ${Object.keys(BUILTIN_PALETTES).join(', ')})`);
    key = DEFAULT_BUILTIN;
    base = BUILTIN_PALETTES[key] as Palette;
  }
  const want: Scheme = requested !== 'auto' ? requested : (hint ?? base.scheme);
  if (base.scheme === want) return { ...base };
  const counterpart = BUILTIN_COUNTERPARTS[key];
  const other = counterpart ? BUILTIN_PALETTES[counterpart] : undefined;
  if (requested !== 'auto') {
    warnings.push(
      other
        ? `"${key}" is a ${base.scheme} palette but theme.scheme = "${want}": using "${counterpart}"`
        : `"${key}" is a ${base.scheme} palette but theme.scheme = "${want}": derived a ${want} palette from its primary colour`,
    );
  }
  if (other && other.scheme === want) return { ...other };
  return paletteFromAccent(base.primary, want, `builtin:${key} (regenerated ${want})`);
}

// ---------------------------------------------------------------------------------------
// loadPalette
// ---------------------------------------------------------------------------------------

const DOCS_HINT: Record<string, string> = {
  matugen: 'see docs/integrations/matugen/README.md',
  wallust: 'see docs/integrations/wallust/README.md',
  pywal: 'run `wal -i <wallpaper>` first',
};

/** Resolve the palette for these settings. Never throws; falls back to the built-in palette. */
export async function loadPalette(settings: ThemeSettings, deps: PaletteDeps = {}): Promise<PaletteResult> {
  const warnings: string[] = [];
  let watch: string[] = [];
  const fallbackName = typeof settings?.fallback === 'string' && settings.fallback ? settings.fallback : DEFAULT_BUILTIN;
  try {
    watch = paletteWatchList(settings, deps);
    const palette: Palette | undefined = await resolvePalette(settings, deps, warnings);
    if (palette && isCompletePalette(palette)) return { palette, warnings, watch };
    if (palette) warnings.push(`palette from ${String((palette as { source?: unknown }).source)} is incomplete; using the built-in palette`);
  } catch (e) {
    warnings.push(`palette: ${errMessage(e)}`);
  }
  let requested: Requested = 'auto';
  try {
    requested = requestedScheme(settings);
  } catch {
    // keep auto
  }
  return { palette: builtinPalette(fallbackName, requested, warnings), warnings, watch };
}

async function resolvePalette(settings: ThemeSettings, deps: PaletteDeps, warnings: string[]): Promise<Palette | undefined> {
  const read = deps.readFile ?? defaultReadFile;
  const exec = deps.exec ?? defaultExec;
  const requested = requestedScheme(settings);
  const fallbackName = settings.fallback || DEFAULT_BUILTIN;
  const paths = palettePaths(deps);
  const fallbackScheme = BUILTIN_PALETTES[fallbackName]?.scheme ?? 'dark';

  const explicitFile = async (kind: 'matugen' | 'wallust' | 'pywal', file: string): Promise<Palette> => {
    const r = await fromFile(kind, file, requested, read);
    warnings.push(...r.warnings);
    if (r.palette) return r.palette;
    if (r.missing) warnings.push(`${kind}: no palette at ${file} (${DOCS_HINT[kind]}); using the built-in palette`);
    return builtinPalette(fallbackName, requested, warnings);
  };

  switch (settings.source) {
    case 'matugen':
      return explicitFile('matugen', paths.matugen);
    case 'wallust':
      return explicitFile('wallust', paths.wallust);
    case 'pywal':
      return explicitFile('pywal', paths.pywal);
    case 'file': {
      if (!settings.file?.trim()) {
        warnings.push('theme.source = "file" but theme.file is not set; using the built-in palette');
        return builtinPalette(fallbackName, requested, warnings);
      }
      const file = paletteFilePath(settings.file, deps);
      const r = await fromFile('file', file, requested, read);
      warnings.push(...r.warnings);
      if (r.palette) return r.palette;
      if (r.missing) warnings.push(`file: ${file} does not exist; using the built-in palette`);
      return builtinPalette(fallbackName, requested, warnings);
    }
    case 'portal': {
      const p = await readPortalAppearance(exec);
      const palette = fromPortal(p, requested, fallbackScheme);
      if (palette) return palette;
      warnings.push(
        p.reachable
          ? 'portal: the desktop sets no accent colour; using the built-in palette'
          : 'portal: xdg-desktop-portal is not reachable (busctl/gdbus missing or no portal running); using the built-in palette',
      );
      return builtinPalette(fallbackName, requested, warnings, p.scheme);
    }
    case 'builtin':
      return builtinPalette(fallbackName, requested, warnings);
    case 'auto':
    default: {
      if (settings.source !== 'auto') warnings.push(`theme.source: unknown source "${String(settings.source)}"; using "auto"`);
      for (const kind of ['matugen', 'wallust', 'pywal'] as const) {
        const r = await fromFile(kind, paths[kind], requested, read);
        warnings.push(...r.warnings);
        if (r.palette) return r.palette;
      }
      const p = await readPortalAppearance(exec);
      const palette = fromPortal(p, requested, fallbackScheme);
      if (palette) return palette;
      return builtinPalette(fallbackName, requested, warnings, p.scheme);
    }
  }
}

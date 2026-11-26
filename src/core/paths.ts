/**
 * XDG-aware filesystem locations for Vitrine.
 *
 * Everything here is pure path arithmetic: nothing touches the filesystem. Every function
 * takes an optional {@link PathOptions} so tests (and `vitrine doctor`) can inject an
 * environment and home directory instead of reading `process.env`.
 *
 * Environment:
 *   VITRINE_HOME    when set, *everything* lives under this root (config/, data/, state/,
 *                   cache/, run/, applications/, icons/hicolor/, niri/). For development
 *                   and tests, so a dev build never touches the real desktop.
 *   VITRINE_CONFIG  overrides the config file path (wins over VITRINE_HOME).
 *   XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME, XDG_CACHE_HOME, XDG_RUNTIME_DIR
 *                   per the XDG Base Directory spec; relative values are ignored, as the
 *                   spec requires.
 */
import * as os from 'node:os';
import * as path from 'node:path';

export type Env = Readonly<Record<string, string | undefined>>;

export interface PathOptions {
  /** Environment to read; defaults to `process.env`. */
  env?: Env;
  /** Home directory; defaults to `$HOME`, then `os.homedir()`. */
  home?: string;
  /** Temp directory for the runtime-dir fallback; defaults to `os.tmpdir()`. */
  tmpdir?: string;
  /** User id for the runtime-dir fallback; defaults to `process.getuid()`. */
  uid?: number;
}

function envOf(o?: PathOptions): Env {
  return o?.env ?? process.env;
}

function nonEmpty(v: string | undefined): string | undefined {
  return v !== undefined && v.trim() !== '' ? v : undefined;
}

/** The user's home directory. */
export function homeDir(o?: PathOptions): string {
  return o?.home ?? nonEmpty(envOf(o).HOME) ?? os.homedir();
}

/** Expand a leading `~` or `~/` to the home directory. `~user` forms are left alone. */
export function expandHome(p: string, o?: PathOptions): string {
  if (p === '~') return homeDir(o);
  if (p.startsWith('~/')) return path.join(homeDir(o), p.slice(2));
  return p;
}

/** `$VITRINE_HOME` (expanded and absolute), or undefined when unset. */
export function vitrineHome(o?: PathOptions): string | undefined {
  const v = nonEmpty(envOf(o).VITRINE_HOME);
  return v === undefined ? undefined : path.resolve(expandHome(v, o));
}

/** An XDG base directory: the variable when it is set to an absolute path, else `~/<fallback>`. */
function xdg(name: string, fallback: string, o?: PathOptions): string {
  const v = nonEmpty(envOf(o)[name]);
  if (v !== undefined && path.isAbsolute(v)) return v;
  return path.join(homeDir(o), fallback);
}

export function xdgConfigHome(o?: PathOptions): string {
  return xdg('XDG_CONFIG_HOME', '.config', o);
}
export function xdgDataHome(o?: PathOptions): string {
  return xdg('XDG_DATA_HOME', path.join('.local', 'share'), o);
}
export function xdgStateHome(o?: PathOptions): string {
  return xdg('XDG_STATE_HOME', path.join('.local', 'state'), o);
}
export function xdgCacheHome(o?: PathOptions): string {
  return xdg('XDG_CACHE_HOME', '.cache', o);
}

/** `$XDG_CONFIG_HOME/vitrine` (or `$VITRINE_HOME/config`). */
export function configDir(o?: PathOptions): string {
  const vh = vitrineHome(o);
  return vh ? path.join(vh, 'config') : path.join(xdgConfigHome(o), 'vitrine');
}

/** `$VITRINE_CONFIG`, else `configDir()/config.toml`. */
export function configFile(o?: PathOptions): string {
  const override = nonEmpty(envOf(o).VITRINE_CONFIG);
  if (override !== undefined) return path.resolve(expandHome(override, o));
  return path.join(configDir(o), 'config.toml');
}

/** `$XDG_DATA_HOME/vitrine` (or `$VITRINE_HOME/data`). */
export function dataDir(o?: PathOptions): string {
  const vh = vitrineHome(o);
  return vh ? path.join(vh, 'data') : path.join(xdgDataHome(o), 'vitrine');
}

/** Electron `userData` for one app: `dataDir()/apps/<id>`. Throws on ids that could escape the directory. */
export function appDataDir(id: string, o?: PathOptions): string {
  if (id === '' || id === '.' || id === '..' || /[/\\\0]/.test(id)) {
    throw new Error(`Invalid app id for a data directory: ${JSON.stringify(id)}`);
  }
  return path.join(dataDir(o), 'apps', id);
}

/** `$XDG_STATE_HOME/vitrine` (or `$VITRINE_HOME/state`): logs, window geometry. */
export function stateDir(o?: PathOptions): string {
  const vh = vitrineHome(o);
  return vh ? path.join(vh, 'state') : path.join(xdgStateHome(o), 'vitrine');
}

/** `$XDG_CACHE_HOME/vitrine` (or `$VITRINE_HOME/cache`): fetched icons, manifests. */
export function cacheDir(o?: PathOptions): string {
  const vh = vitrineHome(o);
  return vh ? path.join(vh, 'cache') : path.join(xdgCacheHome(o), 'vitrine');
}

/**
 * `$XDG_RUNTIME_DIR/vitrine` (or `$VITRINE_HOME/run`): sockets and pid files.
 * Without a runtime dir, falls back to `<tmpdir>/vitrine-<uid>`.
 */
export function runtimeDir(o?: PathOptions): string {
  const vh = vitrineHome(o);
  if (vh) return path.join(vh, 'run');
  const v = nonEmpty(envOf(o).XDG_RUNTIME_DIR);
  if (v !== undefined && path.isAbsolute(v)) return path.join(v, 'vitrine');
  const uid = o?.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
  const suffix = uid !== undefined ? String(uid) : os.userInfo().username;
  return path.join(o?.tmpdir ?? os.tmpdir(), `vitrine-${suffix}`);
}

/** Where .desktop files go: `$XDG_DATA_HOME/applications` (or `$VITRINE_HOME/applications`). */
export function applicationsDir(o?: PathOptions): string {
  const vh = vitrineHome(o);
  return vh ? path.join(vh, 'applications') : path.join(xdgDataHome(o), 'applications');
}

/** The user's hicolor icon theme: `$XDG_DATA_HOME/icons/hicolor` (or `$VITRINE_HOME/icons/hicolor`). */
export function iconsDir(o?: PathOptions): string {
  const vh = vitrineHome(o);
  return vh ? path.join(vh, 'icons', 'hicolor') : path.join(xdgDataHome(o), 'icons', 'hicolor');
}

/** niri's config directory: `$XDG_CONFIG_HOME/niri` (or `$VITRINE_HOME/niri`). */
export function niriConfigDir(o?: PathOptions): string {
  const vh = vitrineHome(o);
  return vh ? path.join(vh, 'niri') : path.join(xdgConfigHome(o), 'niri');
}

/** Every location at once, for `vitrine doctor` and `vitrine config --path`. */
export function allPaths(o?: PathOptions): Record<string, string> {
  return {
    configDir: configDir(o),
    configFile: configFile(o),
    dataDir: dataDir(o),
    stateDir: stateDir(o),
    cacheDir: cacheDir(o),
    runtimeDir: runtimeDir(o),
    applicationsDir: applicationsDir(o),
    iconsDir: iconsDir(o),
    niriConfigDir: niriConfigDir(o),
  };
}

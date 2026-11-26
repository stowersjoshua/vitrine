/**
 * XDG-aware filesystem locations for Vitrine.
 *
 * Everything here is pure path arithmetic, except {@link ensurePrivateDir}, which creates and
 * checks the runtime directory (through an injectable fs). Every function takes an optional
 * {@link PathOptions} so tests (and `vitrine doctor`) can inject an environment and home
 * directory instead of reading `process.env`.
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
import * as fs from 'node:fs';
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
 * Without a runtime dir, falls back to `<tmpdir>/vitrine-<uid>`. That name is predictable and
 * lives in a shared directory, so never use it without {@link ensurePrivateDir}.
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

// ---------------------------------------------------------------------------------------
// Private directories
// ---------------------------------------------------------------------------------------

/** The parts of `node:fs` that {@link ensurePrivateDir} and {@link checkPrivateDir} use (injectable for tests). */
export interface PrivateDirFs {
  mkdirSync(p: string, opts: { mode: number; recursive?: boolean }): unknown;
  lstatSync(p: string): { isDirectory(): boolean; isSymbolicLink(): boolean; uid: number; mode: number };
}

export type PrivateDirResult = { ok: true } | { ok: false; error: string };

/** A failed {@link checkPrivateDir}; `missing` when the directory doesn't exist at all. */
export type DirCheckResult = { ok: true } | { ok: false; error: string; missing?: boolean };

/**
 * Check, without creating or changing anything, that `dir` is a real directory (not a
 * symlink, checked with `lstat`) owned by `uid` (default: this process's user) with none of
 * the `forbiddenMode` bits set. The default, 0o077, is what {@link ensurePrivateDir} needs
 * (mode 0700); 0o022 only rules out group- and world-writable, which is enough for a client
 * about to connect to a socket in it: nobody else can have planted or replaced that socket.
 */
export function checkPrivateDir(
  dir: string,
  opts: { fs?: Pick<PrivateDirFs, 'lstatSync'>; uid?: number; forbiddenMode?: number } = {},
): DirCheckResult {
  const fsx = opts.fs ?? fs;
  const uid = opts.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
  const forbidden = opts.forbiddenMode ?? 0o077;
  let st: ReturnType<PrivateDirFs['lstatSync']>;
  try {
    st = fsx.lstatSync(dir);
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    return { ok: false, error: missing ? `${dir} does not exist` : `cannot check ${dir}: ${(err as Error).message}`, missing };
  }
  const fix = 'Remove it, or set XDG_RUNTIME_DIR to your private runtime directory (normally /run/user/<uid>).';
  if (st.isSymbolicLink()) return { ok: false, error: `${dir} is a symbolic link, not a directory; refusing to use it. ${fix}` };
  if (!st.isDirectory()) return { ok: false, error: `${dir} is not a directory; refusing to use it. ${fix}` };
  if (uid !== undefined && st.uid !== uid) {
    return { ok: false, error: `${dir} belongs to another user (uid ${st.uid}, you are ${uid}); refusing to use it. ${fix}` };
  }
  if ((st.mode & forbidden) !== 0) {
    const what = (st.mode & forbidden & 0o055) === 0 ? 'writable by other users' : 'accessible to other users';
    return {
      ok: false,
      error: `${dir} is ${what} (mode ${(st.mode & 0o777).toString(8).padStart(3, '0')}); refusing to use it. Run \`chmod 700 ${dir}\` if it is yours, or remove it.`,
    };
  }
  return { ok: true };
}

/**
 * Make sure `dir` exists and is private: a real directory (not a symlink), owned by `uid`
 * (default: this process's user), with no group or other access bits (mode 0700).
 *
 * A missing directory is created with mode 0700 (its parent recursively, if needed). An
 * existing one that fails a check is refused, never chmod'ed or adopted: in a shared
 * directory such as /tmp, another user may have created it first to intercept or block the
 * control socket. `lstat` is used so a planted symlink is refused too; once the directory is
 * verified, the sticky bit on /tmp stops anyone else from renaming or replacing it.
 */
export function ensurePrivateDir(dir: string, opts: { fs?: PrivateDirFs; uid?: number } = {}): PrivateDirResult {
  const fsx: PrivateDirFs = opts.fs ?? fs;
  try {
    fsx.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  } catch {
    /* the parent exists or can't be made; the mkdir below says which */
  }
  try {
    fsx.mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return { ok: false, error: `cannot create ${dir}: ${(err as Error).message}` };
  }
  return checkPrivateDir(dir, { fs: fsx, ...(opts.uid !== undefined ? { uid: opts.uid } : {}) });
}

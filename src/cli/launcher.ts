/**
 * Starting app windows, and the command line other programs use to start Vitrine.
 *
 * `vitrine run <id>` under plain Node spawns
 *   <electron> [--ozone-platform=wayland] <root>/dist/main/main.js run <id> [--url U] [--devtools]
 * detached, with stdout/stderr appended to `stateDir()/logs/<id>.stdio.log`, and returns at
 * once (desktop launchers and niri binds must not wait for the app). `--foreground` inherits
 * stdio and waits.
 *
 * Two files per app, each rotated by its own writer: the app's own logger (src/main/log.ts)
 * writes `<id>.log`; the launcher hands the Electron child `<id>.stdio.log` for whatever
 * Electron and Chromium print (and the logger's VITRINE_DEBUG mirror).
 *
 * Inside Electron (packaged build, or `electron dist/main/main.js`), main.ts handles `run`
 * itself: the CLI returns {@link RUN_IN_PROCESS} for it.
 *
 * Why `--ozone-platform=wayland` on the real argv: Electron ≥ 38 defaults to "auto", which
 * keys off XDG_SESSION_TYPE; niri started bare from a TTY may not set it, and the app would
 * silently come up under XWayland (wrong app-id, no transparency). The switch must be on
 * argv; appendSwitch is too late for the Ozone choice (docs/research/niri-electron.md §10).
 * No `--enable-features` are needed: WebRTCPipeWireCapturer is a no-op in Electron 45 (§12).
 *
 * Escape hatches:
 *   VITRINE_OZONE=x11|wayland|auto   force a platform (auto = Electron's own choice)
 *   VITRINE_ELECTRON=/path/electron  use this Electron binary
 *   VITRINE_ELECTRON_FLAGS="…"       extra Chromium switches (whitespace-separated)
 *   VITRINE_LAUNCHER="prog [args]"   what .desktop files and niri binds run instead of the
 *                                    auto-detected command (see launcherCommand)
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Env } from '../core/paths';
import { stateDir } from '../core/paths';
import { CliError, type CliContext } from './context';

/** Returned by main() for `run` inside Electron: main.ts must start the app in-process. */
export const RUN_IN_PROCESS = -1;

export function mainScript(root: string): string {
  return path.join(root, 'dist', 'main', 'main.js');
}

export function binScript(root: string): string {
  return path.join(root, 'bin', 'vitrine.js');
}

export interface ElectronInfo {
  path?: string;
  version?: string;
  /** Where the path came from. */
  source?: 'VITRINE_ELECTRON' | 'node_modules' | 'self';
  error?: string;
}

/**
 * Find the Electron binary without side effects. (`require('electron')` downloads Electron
 * when its binary is missing, which `doctor` and `version` must never do.)
 */
export function findElectron(ctx: Pick<CliContext, 'env' | 'root' | 'mode' | 'execPath'>): ElectronInfo {
  if (ctx.mode !== 'node') return { path: ctx.execPath, version: process.versions.electron, source: 'self' };
  const override = ctx.env.VITRINE_ELECTRON?.trim();
  if (override) {
    return fs.existsSync(override)
      ? { path: path.resolve(override), source: 'VITRINE_ELECTRON' }
      : { error: `VITRINE_ELECTRON points to ${override}, which does not exist` };
  }
  let pkgDir: string;
  try {
    pkgDir = path.dirname(require.resolve('electron/package.json', { paths: [ctx.root] }));
  } catch {
    return { error: 'the electron package is not installed (run `npm install`)' };
  }
  let version: string | undefined;
  try {
    version = (JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) as { version?: string }).version;
  } catch {
    /* ignore */
  }
  let rel: string | undefined;
  try {
    rel = fs.readFileSync(path.join(pkgDir, 'path.txt'), 'utf8').trim();
  } catch {
    /* not downloaded yet */
  }
  const distRoot = ctx.env.ELECTRON_OVERRIDE_DIST_PATH?.trim() || path.join(pkgDir, 'dist');
  const bin = path.join(distRoot, rel || 'electron');
  if (rel && fs.existsSync(bin)) return { path: bin, ...(version ? { version } : {}), source: 'node_modules' };
  return {
    ...(version ? { version } : {}),
    error: `the Electron${version ? ` ${version}` : ''} binary has not been downloaded`,
  };
}

/** Resolve Electron for `run`: side-effect-free lookup first, then `require('electron')` (may download). */
export function resolveElectronForRun(ctx: Pick<CliContext, 'env' | 'root' | 'mode' | 'execPath'>): string {
  const found = findElectron(ctx);
  if (found.path) return found.path;
  if (ctx.env.VITRINE_ELECTRON?.trim()) throw new CliError(found.error ?? 'Electron not found');
  try {
    const p = require(require.resolve('electron', { paths: [ctx.root] })) as unknown;
    if (typeof p === 'string' && fs.existsSync(p)) return p;
  } catch (err) {
    throw new CliError(`Cannot find Electron: ${(err as Error).message}`);
  }
  throw new CliError(`Cannot find Electron: ${found.error ?? 'unknown error'}`);
}

/** Chromium switches for every app launch. */
export function electronFlags(env: Env): string[] {
  const extra = (env.VITRINE_ELECTRON_FLAGS ?? '').split(/\s+/).filter(Boolean);
  const flags: string[] = [];
  const userOzone = extra.some((f) => f.startsWith('--ozone-platform'));
  const mode = (env.VITRINE_OZONE ?? '').trim().toLowerCase();
  if (!userOzone) {
    if (mode === 'x11' || mode === 'wayland') flags.push(`--ozone-platform=${mode}`);
    else if (mode === 'auto') {
      /* Electron's default */
    } else if ((env.WAYLAND_DISPLAY ?? '').trim() !== '') flags.push('--ozone-platform=wayland');
  }
  return [...flags, ...extra];
}

/** Environment for the Electron child: everything (keeps niri's XDG_ACTIVATION_TOKEN) minus run-as-node. */
export function childEnv(env: Env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
  delete out.ELECTRON_RUN_AS_NODE;
  delete out.ELECTRON_NO_ATTACH_CONSOLE;
  return out;
}

export interface LaunchOptions {
  url?: string;
  devtools?: boolean;
  foreground?: boolean;
  /** Don't print "Started …" (for `focus`). */
  quiet?: boolean;
}

/** argv for one launch: [program, ...args]. */
export function launchArgv(ctx: Pick<CliContext, 'env' | 'root' | 'mode' | 'execPath'>, id: string, opts: LaunchOptions, electronPath?: string): string[] {
  const rest = ['run', id, ...(opts.url ? ['--url', opts.url] : []), ...(opts.devtools ? ['--devtools'] : [])];
  const flags = electronFlags(ctx.env);
  if (ctx.mode === 'packaged') {
    // An AppImage's execPath lives in a mount that disappears with this process.
    const self = ctx.env.APPIMAGE?.trim() || ctx.execPath;
    return [self, ...flags, ...rest];
  }
  if (ctx.mode === 'electron-dev') return [ctx.execPath, ...flags, mainScript(ctx.root), ...rest];
  return [electronPath ?? resolveElectronForRun(ctx), ...flags, mainScript(ctx.root), ...rest];
}

/** `stateDir()/logs`: both per-app logs live here. */
export function logDir(env: Env): string {
  return path.join(stateDir({ env }), 'logs');
}

/** The app's own log, written (and rotated at 1 MB) by the app's logger in src/main/log.ts. */
export function appLogFile(env: Env, id: string): string {
  return path.join(logDir(env), `${id}.log`);
}

/** Where a detached launch sends the Electron child's stdout and stderr. */
export function stdioLogFile(env: Env, id: string): string {
  return path.join(logDir(env), `${id}.stdio.log`);
}

export const STDIO_LOG_ROTATE_BYTES = 5 * 1024 * 1024;

/**
 * Open (append) the per-app stdio log, rotating it to `.1` past 5 MB. It is a separate file
 * from the app's own `<id>.log`, which the app rotates itself: two writers rotating one file
 * at different sizes would lose or interleave lines.
 */
export function openStdioLog(env: Env, id: string): { fd: number; file: string } {
  fs.mkdirSync(logDir(env), { recursive: true });
  const file = stdioLogFile(env, id);
  try {
    if (fs.statSync(file).size > STDIO_LOG_ROTATE_BYTES) fs.renameSync(file, `${file}.1`);
  } catch {
    /* no log yet */
  }
  return { fd: fs.openSync(file, 'a'), file };
}

/**
 * Start an app. Detached by default (resolves once the process has spawned); with
 * `foreground`, inherits stdio and resolves with the app's exit code.
 */
export async function launchApp(ctx: CliContext, id: string, opts: LaunchOptions = {}): Promise<number> {
  if (ctx.mode === 'node' && !fs.existsSync(mainScript(ctx.root))) {
    throw new CliError(`${mainScript(ctx.root)} is missing: run \`npm run build\` first.`);
  }
  const [program, ...args] = launchArgv(ctx, id, opts);
  const env = childEnv(ctx.env);

  if (opts.foreground) {
    const child = ctx.spawn(program!, args, { stdio: 'inherit', env, cwd: ctx.cwd });
    return await new Promise<number>((resolve, reject) => {
      child.once('error', (err) => reject(new CliError(`Could not start ${program}: ${err.message}`)));
      child.once('exit', (code, signal) => resolve(code ?? (signal ? 128 + (signalNumber(signal) ?? 1) : 1)));
    });
  }

  const log = openStdioLog(ctx.env, id);
  try {
    fs.writeSync(log.fd, `\n--- ${ctx.now().toISOString()} vitrine run ${id}: ${[program, ...args].join(' ')}\n`);
    const child = ctx.spawn(program!, args, { detached: true, stdio: ['ignore', log.fd, log.fd], env, cwd: ctx.env.HOME ?? ctx.cwd });
    await new Promise<void>((resolve, reject) => {
      child.once('error', (err) => reject(new CliError(`Could not start ${program}: ${err.message}`)));
      child.once('spawn', () => resolve());
    });
    child.unref();
    if (!opts.quiet) {
      ctx.stdout.write(`Started ${id} (pid ${child.pid}); log: ${appLogFile(ctx.env, id)} (Electron output: ${path.basename(log.file)})\n`);
    }
    return 0;
  } finally {
    fs.closeSync(log.fd);
  }
}

function signalNumber(signal: NodeJS.Signals): number | undefined {
  return (os.constants.signals as Record<string, number>)[signal];
}

export interface LauncherCommand {
  /** Program and leading args; append e.g. `['run', id]`. */
  argv: string[];
  kind: 'override' | 'appimage' | 'packaged' | 'electron-dev' | 'node';
  /** One line explaining the choice, for `install` output. */
  note: string;
}

/**
 * The command that .desktop `Exec=` lines and niri `spawn` binds use to run the CLI.
 *
 * Always absolute paths: desktop launchers and niri run with the session environment, which
 * often lacks the shell's PATH additions (nvm, volta, ~/.npm-global/bin), so a bare `vitrine`
 * (or `#!/usr/bin/env node`) can fail there even though it works in a terminal.
 *
 *   VITRINE_LAUNCHER set      → its words, verbatim (e.g. "vitrine" to rely on PATH)
 *   running from an AppImage  → [$APPIMAGE]
 *   packaged Electron build   → [<the Electron binary>]
 *   electron dist/main/main.js→ [<electron>, <root>/dist/main/main.js]
 *   plain Node                → [<node>, <root>/bin/vitrine.js]
 *
 * Re-run `vitrine install --all` (and `vitrine niri --write`) after moving the checkout or
 * switching Node versions; `vitrine doctor` flags launchers that no longer exist.
 */
export function launcherCommand(ctx: Pick<CliContext, 'env' | 'root' | 'mode' | 'execPath'>): LauncherCommand {
  const override = ctx.env.VITRINE_LAUNCHER?.trim();
  if (override) return { argv: override.split(/\s+/), kind: 'override', note: 'from VITRINE_LAUNCHER' };
  const appimage = ctx.env.APPIMAGE?.trim();
  if (ctx.mode !== 'node' && appimage) return { argv: [appimage], kind: 'appimage', note: 'the AppImage' };
  if (ctx.mode === 'packaged') return { argv: [ctx.execPath], kind: 'packaged', note: 'the packaged Vitrine binary' };
  if (ctx.mode === 'electron-dev') {
    return { argv: [ctx.execPath, mainScript(ctx.root)], kind: 'electron-dev', note: 'Electron with the development build' };
  }
  let bin = binScript(ctx.root);
  try {
    bin = fs.realpathSync(bin);
  } catch {
    /* keep as is */
  }
  return { argv: [ctx.execPath, bin], kind: 'node', note: `Node ${process.version} with ${bin}` };
}

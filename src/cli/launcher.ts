/**
 * Starting app windows, and the command line other programs use to start Vitrine.
 *
 * `vitrine run <id>` under plain Node spawns
 *   <electron> [--ozone-platform=wayland] <root>/dist/main/main.js run <id> [--url U] [--devtools]
 * detached, with stdout/stderr appended to `stateDir()/logs/<id>.stdio.log`, then watches it
 * for up to {@link LAUNCH_SETTLE_MS} (VITRINE_LAUNCH_WAIT_MS overrides): an Electron that dies
 * at once (a missing shared library, a refused Chromium sandbox, a GPU abort) is reported with
 * the tail of that log and its exit code instead of a false "Started"; one that exits 0 handed
 * over to an already-running instance. It returns as soon as the app's control socket appears.
 * `--foreground` inherits stdio and waits.
 *
 * Electron's binary is downloaded by `npm ci` (package.json postinstall, or
 * `npx install-electron --no`). If it is still missing, `run` downloads it only on a terminal;
 * from a keybind or a launcher it refuses with instructions instead of blocking silently on a
 * 100 MB download (and racing a second one on the next key press).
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
import { controlSocketPath } from '../core/control';
import type { Env } from '../core/paths';
import { stateDir } from '../core/paths';
import { CliError, type CliContext } from './context';
import { tildify } from './style';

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

export const ELECTRON_DOWNLOAD_HINT = 'npx install-electron --no';

/**
 * Resolve Electron for `run`: side-effect-free lookup first, then `require('electron')`,
 * which downloads a missing binary. With `download: false` (no terminal to show progress on)
 * a missing binary is an error with instructions instead.
 */
export function resolveElectronForRun(ctx: Pick<CliContext, 'env' | 'root' | 'mode' | 'execPath'>, opts: { download?: boolean } = {}): string {
  const found = findElectron(ctx);
  if (found.path) return found.path;
  if (ctx.env.VITRINE_ELECTRON?.trim()) throw new CliError(found.error ?? 'Electron not found');
  if (opts.download === false && found.version) {
    throw new CliError(
      `${found.error ?? 'Electron is missing'}. Run \`${ELECTRON_DOWNLOAD_HINT}\` in ${ctx.root} (about 100 MB) or \`vitrine run\` in a terminal, then try again.`,
    );
  }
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
  /** Don't print "Started …" (for `focus`). Failures still go to stderr. */
  quiet?: boolean;
  /** How long to watch a detached launch for an early exit, ms. Default {@link launchSettleMs}. */
  settleMs?: number;
}

/** How long a detached launch is watched for an early exit (or until its control socket appears). */
export const LAUNCH_SETTLE_MS = 1500;

export function launchSettleMs(env: Env, opts: Pick<LaunchOptions, 'settleMs'> = {}): number {
  if (opts.settleMs !== undefined) return Math.max(0, opts.settleMs);
  const raw = env.VITRINE_LAUNCH_WAIT_MS?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 60_000) : LAUNCH_SETTLE_MS;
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

/** The last `maxLines` lines a launch wrote to the stdio log (after its own `---` marker line). */
export function launchLogTail(file: string, marker: string, maxLines = 20): string[] {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const at = text.lastIndexOf(marker);
  const since = at >= 0 ? text.slice(at + marker.length) : text;
  const lines = since.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l !== '');
  return lines.slice(-maxLines);
}

function socketStamp(file: string): string | undefined {
  try {
    const st = fs.statSync(file);
    return `${st.dev}:${st.ino}:${st.ctimeMs}`;
  } catch {
    return undefined;
  }
}

type Settled = { kind: 'exit'; code: number | null; signal: NodeJS.Signals | null } | { kind: 'ready' } | { kind: 'running' };

/** Wait up to `ms` for the child to exit or for the app's control socket to (re)appear. */
function watchLaunch(child: import('node:child_process').ChildProcess, socket: string, ms: number): Promise<Settled> {
  if (ms <= 0) return Promise.resolve({ kind: 'running' });
  const before = socketStamp(socket);
  return new Promise<Settled>((resolve) => {
    let done = false;
    const finish = (s: Settled) => {
      if (done) return;
      done = true;
      clearInterval(poll);
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      resolve(s);
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => finish({ kind: 'exit', code, signal });
    child.once('exit', onExit);
    const poll = setInterval(() => {
      const now = socketStamp(socket);
      if (now !== undefined && now !== before) finish({ kind: 'ready' });
    }, 100);
    const timer = setTimeout(() => finish({ kind: 'running' }), ms);
  });
}

/**
 * Start an app. Detached by default: resolves 0 once the app is up (or still alive after the
 * settle time), or with its exit code when it died during start-up; with `foreground`,
 * inherits stdio and resolves with the app's exit code.
 */
export async function launchApp(ctx: CliContext, id: string, opts: LaunchOptions = {}): Promise<number> {
  if (ctx.mode === 'node' && !fs.existsSync(mainScript(ctx.root))) {
    throw new CliError(`${mainScript(ctx.root)} is missing: run \`npm run build\` first.`);
  }
  const interactive = ctx.stdout.isTTY === true || ctx.stderr.isTTY === true;
  const electron = ctx.mode === 'node' ? resolveElectronForRun(ctx, { download: opts.foreground === true || interactive }) : undefined;
  const [program, ...args] = launchArgv(ctx, id, opts, electron);
  const env = childEnv(ctx.env);

  if (opts.foreground) {
    const child = ctx.spawn(program!, args, { stdio: 'inherit', env, cwd: ctx.cwd });
    return await new Promise<number>((resolve, reject) => {
      child.once('error', (err) => reject(new CliError(`Could not start ${program}: ${err.message}`)));
      child.once('exit', (code, signal) => resolve(code ?? (signal ? 128 + (signalNumber(signal) ?? 1) : 1)));
    });
  }

  const log = openStdioLog(ctx.env, id);
  const marker = `--- ${ctx.now().toISOString()} vitrine run ${id}: ${[program, ...args].join(' ')}\n`;
  let child: import('node:child_process').ChildProcess;
  try {
    fs.writeSync(log.fd, `\n${marker}`);
    child = ctx.spawn(program!, args, { detached: true, stdio: ['ignore', log.fd, log.fd], env, cwd: ctx.env.HOME ?? ctx.cwd });
    await new Promise<void>((resolve, reject) => {
      child.once('error', (err) => reject(new CliError(`Could not start ${program}: ${err.message}`)));
      child.once('spawn', () => resolve());
    });
  } finally {
    fs.closeSync(log.fd);
  }

  const settled = await watchLaunch(child, controlSocketPath(id, ctx.env as NodeJS.ProcessEnv), launchSettleMs(ctx.env, opts));
  child.unref();
  if (settled.kind === 'exit') {
    if (settled.code === 0) {
      // Electron found the app's single-instance lock taken and handed its arguments over.
      if (!opts.quiet) ctx.stdout.write(`${id} is already running; brought it forward\n`);
      return 0;
    }
    const how = settled.signal ? `was killed by ${settled.signal}` : `exited with code ${settled.code ?? '?'}`;
    const tail = launchLogTail(log.file, marker);
    const home = ctx.env.HOME;
    ctx.stderr.write(
      `vitrine: ${id} ${how} during start-up.` +
        (tail.length > 0
          ? ` Last lines of ${tildify(log.file, home)}:\n${tail.map((l) => `    ${l}`).join('\n')}\n`
          : ` Nothing in ${tildify(log.file, home)}; see ${tildify(appLogFile(ctx.env, id), home)}.\n`) +
        'Run `vitrine doctor` to check Electron, its libraries and the sandbox.\n',
    );
    return settled.code ?? (settled.signal ? 128 + (signalNumber(settled.signal) ?? 1) : 1);
  }
  if (!opts.quiet) {
    ctx.stdout.write(`Started ${id} (pid ${child.pid}); log: ${appLogFile(ctx.env, id)} (Electron output: ${path.basename(log.file)})\n`);
  }
  return 0;
}

/** What asking a running app to focus itself over its control socket found. */
export type ControlFocus = 'focused' | 'busy' | 'not-running';

/**
 * Ask a running app to show and focus its window over its control socket: the fast path for
 * an app hidden in the tray, which niri has no window for. 'busy' means the app accepted the
 * connection but didn't answer in time: it is running (don't start a second Electron).
 */
export async function focusRunningApp(ctx: Pick<CliContext, 'env'>, id: string, timeoutMs = 1500): Promise<ControlFocus> {
  const socketPath = controlSocketPath(id, ctx.env as NodeJS.ProcessEnv);
  if (!fs.existsSync(socketPath)) return 'not-running';
  const { sendControl, ControlError } = await import('./control-client.js');
  try {
    const res = await sendControl(id, { cmd: 'focus' }, { env: ctx.env, socketPath, timeoutMs });
    return res.ok ? 'focused' : 'busy';
  } catch (e) {
    return e instanceof ControlError && e.code === 'timeout' ? 'busy' : 'not-running';
  }
}

/** A desktop notification through notify-send, when there is no terminal to report to. Never throws. */
export function notifyDesktop(ctx: Pick<CliContext, 'which' | 'spawn' | 'env'>, summary: string, body: string): void {
  const bin = ctx.which('notify-send');
  if (!bin) return;
  try {
    const child = ctx.spawn(bin, ['--app-name=Vitrine', '--urgency=critical', summary, body.slice(0, 600)], {
      detached: true,
      stdio: 'ignore',
      env: childEnv(ctx.env),
    });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    /* best effort */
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

/**
 * Everything a CLI command touches outside its own arguments: environment, output streams,
 * network, subprocesses, prompts. Commands take a CliContext instead of reaching for
 * `process`, so tests can run them against a temp VITRINE_HOME with no network.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ChildProcess, SpawnOptions } from 'node:child_process';

// child_process and readline are required lazily: `vitrine focus` (a keybind) never needs them.
function childProcess(): typeof import('node:child_process') {
  return require('node:child_process') as typeof import('node:child_process');
}
import type { Env } from '../core/paths';
import type { FetchLike } from '../core/manifest';

export interface Out {
  write(s: string): unknown;
  isTTY?: boolean;
  columns?: number;
}

export interface ExecResult {
  /** Exit code; null when the process was killed or could not start. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** Set when the program could not be started (ENOENT…) or timed out. */
  error?: string;
}

export type ExecFn = (cmd: string, args: readonly string[], opts?: { timeoutMs?: number }) => Promise<ExecResult>;
export type SpawnFn = (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess;

/**
 * How this CLI process runs:
 * - `node`: plain Node via bin/vitrine.js (development checkout or npm install);
 * - `packaged`: inside a packaged Electron build, where the Electron binary is the CLI;
 * - `electron-dev`: inside Electron started as `electron dist/main/main.js …`.
 */
export type RuntimeMode = 'node' | 'packaged' | 'electron-dev';

export interface CliContext {
  env: Env;
  stdout: Out;
  stderr: Out;
  /** Is stdin an interactive terminal (prompts allowed)? */
  stdinIsTTY: boolean;
  /** Ask a yes/no question on the terminal. */
  confirm(question: string, defaultYes?: boolean): Promise<boolean>;
  fetch: FetchLike;
  exec: ExecFn;
  spawn: SpawnFn;
  /** Absolute path of an executable on `env.PATH`, or undefined. */
  which(cmd: string): string | undefined;
  /** Repository / package root (contains bin/, dist/, assets/). */
  root: string;
  mode: RuntimeMode;
  /** process.execPath: node, or the Electron binary. */
  execPath: string;
  cwd: string;
  /** Current time, injectable for deterministic tests. */
  now(): Date;
}

/** Package root: src/cli or dist/cli → two levels up. */
export function packageRoot(): string {
  return path.resolve(__dirname, '..', '..');
}

export function runtimeMode(): RuntimeMode {
  if (!process.versions.electron) return 'node';
  return (process as NodeJS.Process & { defaultApp?: boolean }).defaultApp ? 'electron-dev' : 'packaged';
}

/** Look a program up on PATH (or accept an absolute/relative path that is executable). */
export function whichIn(cmd: string, env: Env): string | undefined {
  const isExec = (p: string) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (cmd.includes('/')) return isExec(cmd) ? path.resolve(cmd) : undefined;
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, cmd);
    if (isExec(p)) return p;
  }
  return undefined;
}

function defaultExec(env: Env): ExecFn {
  return (cmd, args, opts = {}) =>
    new Promise((resolve) => {
      childProcess().execFile(
        cmd,
        [...args],
        { timeout: opts.timeoutMs ?? 10_000, env: env as NodeJS.ProcessEnv, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
        (err, stdout, stderr) => {
          const e = err as (NodeJS.ErrnoException & { code?: string | number; killed?: boolean }) | null;
          if (e && typeof e.code === 'string') {
            resolve({ code: null, stdout: stdout ?? '', stderr: stderr ?? '', error: e.code });
            return;
          }
          if (e?.killed) {
            resolve({ code: null, stdout: stdout ?? '', stderr: stderr ?? '', error: 'timeout' });
            return;
          }
          resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: stdout ?? '', stderr: stderr ?? '' });
        },
      );
    });
}

async function defaultConfirm(question: string, defaultYes = true): Promise<boolean> {
  if (!process.stdin.isTTY) return defaultYes;
  const readline = require('node:readline/promises') as typeof import('node:readline/promises');
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (await rl.question(`${question} ${defaultYes ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase();
    if (answer === '') return defaultYes;
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

export function defaultContext(): CliContext {
  const env = process.env;
  return {
    env,
    stdout: process.stdout,
    stderr: process.stderr,
    stdinIsTTY: Boolean(process.stdin.isTTY),
    confirm: defaultConfirm,
    fetch: (url, init) => globalThis.fetch(url, init),
    exec: defaultExec(env),
    spawn: (cmd, args, opts) => childProcess().spawn(cmd, [...args], opts),
    which: (cmd) => whichIn(cmd, env),
    root: packageRoot(),
    mode: runtimeMode(),
    execPath: process.execPath,
    cwd: process.cwd(),
    now: () => new Date(),
  };
}

/** A context with every field filled from `defaultContext()` unless overridden. */
export function makeContext(overrides: Partial<CliContext> = {}): CliContext {
  const base = defaultContext();
  const ctx = { ...base, ...overrides };
  if (overrides.env && !overrides.which) ctx.which = (cmd) => whichIn(cmd, overrides.env!);
  if (overrides.env && !overrides.exec) ctx.exec = defaultExec(overrides.env);
  return ctx;
}

/** The package version from package.json (rootDir is src/, so it can't be imported). */
export function packageVersion(root: string): string {
  try {
    return (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Thrown for bad command-line usage; exits with code 2 and a pointer to --help. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/** Thrown for expected failures (unknown app, missing build…); printed without a stack trace. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
    this.name = 'CliError';
  }
}

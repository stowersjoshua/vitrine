/**
 * A tiny file logger: `stateDir()/logs/<id>.log`, rotated to `<id>.log.1` at 1 MB.
 * `VITRINE_DEBUG=1` adds debug lines and mirrors everything to stderr.
 *
 * No PII: callers log URLs through redactUrl() (no query strings) and titles only by length.
 * Logging never throws; if the file can't be written it falls back to stderr once.
 *
 * Node built-ins only (no electron), so it is usable before `app` is ready and in tests.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { errorMessage } from './util';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(message: string, err?: unknown): void;
  info(message: string, err?: unknown): void;
  warn(message: string, err?: unknown): void;
  error(message: string, err?: unknown): void;
  /** Log a warning once per key (for repeated failures like a missing watcher dir). */
  once(key: string, level: LogLevel, message: string, err?: unknown): void;
  readonly file: string | undefined;
  readonly debugEnabled: boolean;
}

export interface LoggerOptions {
  /** Directory for the log file; undefined logs to stderr only. */
  dir?: string;
  /** File name without extension, e.g. the app id. */
  name: string;
  /** Rotate when the file would exceed this size. Default 1 MiB. */
  maxBytes?: number;
  /** Mirror to stderr. Default: VITRINE_DEBUG=1. */
  stderr?: boolean;
  /** Emit debug lines. Default: VITRINE_DEBUG=1. */
  debug?: boolean;
  /** Clock, for tests. */
  now?: () => Date;
}

const LEVEL_TAG: Record<LogLevel, string> = { debug: 'DEBUG', info: 'INFO ', warn: 'WARN ', error: 'ERROR' };

export function isDebugEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.VITRINE_DEBUG;
  return v !== undefined && v !== '' && v !== '0' && v.toLowerCase() !== 'false';
}

export function createLogger(opts: LoggerOptions): Logger {
  const debugEnabled = opts.debug ?? isDebugEnv();
  const mirror = opts.stderr ?? debugEnabled;
  const maxBytes = opts.maxBytes ?? 1024 * 1024;
  const now = opts.now ?? (() => new Date());
  const seen = new Set<string>();
  let file: string | undefined;
  let size = 0;
  let fileBroken = false;

  if (opts.dir) {
    try {
      fs.mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
      file = path.join(opts.dir, `${opts.name}.log`);
      try {
        size = fs.statSync(file).size;
      } catch {
        size = 0;
      }
    } catch (err) {
      file = undefined;
      process.stderr.write(`vitrine: cannot create log directory ${opts.dir}: ${errorMessage(err)}\n`);
    }
  }

  const writeFile = (line: string): void => {
    if (!file || fileBroken) return;
    try {
      const bytes = Buffer.byteLength(line);
      if (size + bytes > maxBytes && size > 0) {
        try {
          fs.renameSync(file, `${file}.1`);
        } catch {
          /* best effort: if rotation fails, truncate instead */
          fs.truncateSync(file, 0);
        }
        size = 0;
      }
      fs.appendFileSync(file, line, { mode: 0o600 });
      size += bytes;
    } catch (err) {
      fileBroken = true;
      process.stderr.write(`vitrine: logging to ${file} failed (${errorMessage(err)}); using stderr\n`);
    }
  };

  const write = (level: LogLevel, message: string, err?: unknown): void => {
    if (level === 'debug' && !debugEnabled) return;
    let text = message;
    if (err !== undefined) {
      text += `: ${errorMessage(err)}`;
      if (debugEnabled && err instanceof Error && err.stack) text += `\n${err.stack}`;
    }
    const line = `${now().toISOString()} ${LEVEL_TAG[level]} [${opts.name}] ${text.replace(/\n(?!\s{4}at )/g, '\n  ')}\n`;
    writeFile(line);
    if (mirror || fileBroken || !file) {
      try {
        process.stderr.write(line);
      } catch {
        /* stderr closed (detached launch): nothing else to do */
      }
    }
  };

  return {
    debug: (m, e) => write('debug', m, e),
    info: (m, e) => write('info', m, e),
    warn: (m, e) => write('warn', m, e),
    error: (m, e) => write('error', m, e),
    once(key, level, m, e) {
      if (seen.has(key)) return;
      seen.add(key);
      write(level, m, e);
    },
    get file() {
      return file;
    },
    debugEnabled,
  };
}

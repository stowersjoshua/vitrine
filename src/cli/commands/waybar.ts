/**
 * `vitrine waybar [--watch [--interval S]] [--apps a,b] [--format F] [--format-idle F]`:
 * unread counts for a Waybar custom module (`"return-type": "json"`).
 *
 * Every poll asks each configured app's control socket for `status`, in parallel, with a
 * short timeout, and prints one JSON line (see core/waybar.ts). `--watch` keeps polling and
 * prints only when the line changes, for Waybar's streaming mode (a custom module without
 * `interval`). The config is re-read on every poll, so new icons and apps show up without
 * restarting Waybar.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { loadConfig, resolveApp } from '../../core/config';
import { buildWaybar, serializeWaybar, waybarEntry, watchLoop } from '../../core/waybar';
import { probeStatuses } from '../control-client';
import { CliError, UsageError, type CliContext } from '../context';
import { parseAppList } from './focus';

/** Each app gets this long to answer `status`. */
export const STATUS_TIMEOUT_MS = 300;
export const DEFAULT_INTERVAL_S = 5;
const MIN_INTERVAL_S = 0.5;

export interface WaybarOptions {
  apps?: string[];
  format?: string;
  formatIdle?: string;
}

/** One poll: the JSON line for the current state (no newline). */
export async function waybarLine(ctx: Pick<CliContext, 'env'>, opts: WaybarOptions = {}): Promise<string> {
  const { config } = loadConfig({ env: ctx.env });
  const apps = opts.apps ? opts.apps.filter((id) => Object.hasOwn(config.apps, id)).map((id) => config.apps[id]!) : Object.values(config.apps);
  const statuses = await probeStatuses(
    apps.map((a) => a.id),
    ctx.env,
    STATUS_TIMEOUT_MS,
  );
  const entries = apps.map((app) => waybarEntry(app, statuses.get(app.id), config.waybar.icons));
  return serializeWaybar(
    buildWaybar(entries, {
      format: opts.format ?? config.waybar.format,
      formatIdle: opts.formatIdle ?? config.waybar.formatIdle,
    }),
  );
}

/** Abortable sleep: resolves early (without throwing) when `signal` aborts. */
async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, signal ? { signal } : undefined);
  } catch {
    /* aborted */
  }
}

export interface WaybarDeps {
  /** Stops --watch (tests; Waybar itself just closes the pipe). */
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Has the process that started us gone away? Default: our parent pid changed (reparented). */
  orphaned?: () => boolean;
}

export async function runWaybar(args: string[], ctx: CliContext, deps: WaybarDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      watch: { type: 'boolean' },
      interval: { type: 'string' },
      apps: { type: 'string' },
      format: { type: 'string' },
      'format-idle': { type: 'string' },
    },
  });
  if (positionals.length > 0) throw new UsageError('waybar takes no arguments (use --apps a,b to pick apps)');
  let intervalS = DEFAULT_INTERVAL_S;
  if (values.interval !== undefined) {
    if (!values.watch) throw new UsageError('--interval only goes with --watch');
    intervalS = Number(values.interval);
    if (!Number.isFinite(intervalS) || intervalS < MIN_INTERVAL_S) {
      throw new UsageError(`--interval ${JSON.stringify(values.interval)} must be a number of seconds, at least ${MIN_INTERVAL_S}`);
    }
  }
  const opts: WaybarOptions = {};
  if (values.apps !== undefined) {
    opts.apps = parseAppList(values.apps);
    const { config } = loadConfig({ env: ctx.env });
    for (const id of opts.apps) {
      try {
        resolveApp(config, id);
      } catch (e) {
        throw new CliError((e as Error).message);
      }
    }
  }
  if (values.format !== undefined) opts.format = values.format;
  if (values['format-idle'] !== undefined) opts.formatIdle = values['format-idle'];

  if (!values.watch) {
    ctx.stdout.write(`${await waybarLine(ctx, opts)}\n`);
    return 0;
  }

  // Waybar going away closes the pipe: stop quietly instead of dying on EPIPE. Output is
  // written only on a change, so a closed pipe can go unnoticed for long; also stop when
  // Waybar itself is gone (we get reparented, so our parent pid changes).
  const stop = new AbortController();
  deps.signal?.addEventListener('abort', () => stop.abort(), { once: true });
  const stream = ctx.stdout as { on?: (event: 'error', fn: () => void) => unknown };
  stream.on?.('error', () => stop.abort());
  const parent = process.ppid;
  const orphaned = deps.orphaned ?? (() => process.ppid !== parent);
  const pause = deps.sleep ?? sleep;
  await watchLoop({
    produce: () => waybarLine(ctx, opts),
    emit: (line) => {
      try {
        ctx.stdout.write(`${line}\n`);
      } catch {
        stop.abort();
      }
    },
    sleep: async (ms, signal) => {
      await pause(ms, signal);
      if (orphaned()) stop.abort();
    },
    intervalMs: Math.round(intervalS * 1000),
    signal: stop.signal,
  });
  return 0;
}

export function run(args: string[], ctx: CliContext): Promise<number> {
  return runWaybar(args, ctx);
}

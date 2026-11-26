/**
 * `vitrine focus <id>`: what niri keybinds run, so it stays light. It loads only the niri
 * IPC client and the app-id convention; config, TOML and Electron lookup are loaded only
 * when the app has to be launched.
 *
 * 1. niri IPC: focus a mapped window with app-id `vitrine-<id>` (a compositor action, so it
 *    works regardless of xdg-activation policy).
 * 2. Otherwise (no niri, not running, or hidden in the tray): `run <id>`. A running app's
 *    single-instance lock forwards that to the existing process, which shows its window.
 *
 * `vitrine focus --unread [--apps a,b]` (a Waybar on-click) asks the running apps for their
 * unread counts and focuses the one with the most; with nothing unread it does nothing.
 */
import { parseArgs } from 'node:util';
import { focusApp, niriSocketPath } from '../../core/niri-ipc';
import { wmClass } from '../../core/desktop';
import { UsageError, type CliContext } from '../context';

/** Same as APP_ID_RE in core/config.ts (not imported: that module pulls in the TOML parser). */
const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** How long each running app gets to report its unread count for --unread. */
const UNREAD_TIMEOUT_MS = 300;

/** The ids of a comma-separated `--apps` value, in order, without duplicates. */
export function parseAppList(value: string, flag = '--apps'): string[] {
  const ids = [...new Set(value.split(',').map((s) => s.trim()).filter(Boolean))];
  if (ids.length === 0) throw new UsageError(`${flag} needs at least one app id`);
  for (const id of ids) if (!ID_RE.test(id)) throw new UsageError(`"${id}" is not a valid app id`);
  return ids;
}

function debug(ctx: CliContext, message: string): void {
  if (ctx.env.VITRINE_DEBUG) ctx.stderr.write(`vitrine focus: ${message}\n`);
}

/**
 * Focus app `id`: through niri IPC when it has a window; else, with `control`, through its
 * control socket (a running app hidden in the tray); else by running it.
 */
export async function focusOrLaunch(ctx: CliContext, id: string, opts: { control?: boolean } = {}): Promise<number> {
  if (niriSocketPath(ctx.env)) {
    try {
      if (await focusApp({ appId: wmClass(id) }, { env: ctx.env, timeoutMs: 1000 })) return 0;
    } catch (e) {
      debug(ctx, `niri IPC failed (${(e as Error).message}); launching`);
    }
  }
  if (opts.control) {
    const { sendControl } = await import('../control-client.js');
    try {
      if ((await sendControl(id, { cmd: 'focus' }, { env: ctx.env, timeoutMs: 2000 })).ok) return 0;
    } catch (e) {
      debug(ctx, `control socket of ${id}: ${(e as Error).message}`);
    }
  }
  const { startApp } = await import('./run.js');
  return startApp(ctx, id, { quiet: true });
}

/** Focus the running app with the most unread (among `only`, if given). Nothing unread: do nothing. */
export async function focusUnread(ctx: CliContext, only?: readonly string[]): Promise<number> {
  const { controlSocketIds, probeStatuses } = await import('../control-client.js');
  const { mostUnread } = await import('../../core/waybar.js');
  const ids = only ?? controlSocketIds(ctx.env);
  const statuses = await probeStatuses(ids, ctx.env, UNREAD_TIMEOUT_MS);
  const id = mostUnread(ids.flatMap((i) => (statuses.has(i) ? [{ id: i, unread: statuses.get(i)!.unread }] : [])));
  if (id === undefined) {
    debug(ctx, `nothing unread in ${statuses.size} running app(s)`);
    return 0;
  }
  debug(ctx, `focusing ${id} (${statuses.get(id)!.unread} unread)`);
  return focusOrLaunch(ctx, id, { control: true });
}

export async function run(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { unread: { type: 'boolean' }, apps: { type: 'string' } },
  });
  if (values.unread) {
    if (positionals.length > 0) throw new UsageError('--unread picks the app itself; leave out the app id');
    return focusUnread(ctx, values.apps === undefined ? undefined : parseAppList(values.apps));
  }
  if (values.apps !== undefined) throw new UsageError('--apps only goes with --unread');
  if (positionals.length !== 1) throw new UsageError(positionals.length === 0 ? 'missing app id (or --unread)' : 'focus takes one app id');
  const id = positionals[0]!;
  if (!ID_RE.test(id)) throw new UsageError(`"${id}" is not a valid app id`);
  return focusOrLaunch(ctx, id);
}

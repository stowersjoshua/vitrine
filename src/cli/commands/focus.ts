/**
 * `vitrine focus <id>`: what niri keybinds run, so it stays light. It loads only the niri
 * IPC client and the app-id convention; config, TOML and Electron lookup are loaded only
 * when the app has to be launched.
 *
 * 1. niri IPC: focus a mapped window with app-id `vitrine-<id>` (a compositor action, so it
 *    works regardless of xdg-activation policy).
 * 2. Otherwise (no niri, not running, or hidden in the tray): `run <id>`. A running app's
 *    single-instance lock forwards that to the existing process, which shows its window.
 */
import { parseArgs } from 'node:util';
import { focusApp, niriSocketPath } from '../../core/niri-ipc';
import { wmClass } from '../../core/desktop';
import { UsageError, type CliContext } from '../context';

/** Same as APP_ID_RE in core/config.ts (not imported: that module pulls in the TOML parser). */
const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

export async function run(args: string[], ctx: CliContext): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  if (positionals.length !== 1) throw new UsageError(positionals.length === 0 ? 'missing app id' : 'focus takes one app id');
  const id = positionals[0]!;
  if (!ID_RE.test(id)) throw new UsageError(`"${id}" is not a valid app id`);

  if (niriSocketPath(ctx.env)) {
    try {
      if (await focusApp({ appId: wmClass(id) }, { env: ctx.env, timeoutMs: 1000 })) return 0;
    } catch (e) {
      if (ctx.env.VITRINE_DEBUG) ctx.stderr.write(`vitrine focus: niri IPC failed (${(e as Error).message}); launching\n`);
    }
  }
  const { startApp } = await import('./run.js');
  return startApp(ctx, id, { quiet: true });
}

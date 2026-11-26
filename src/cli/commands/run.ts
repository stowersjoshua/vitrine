/**
 * `vitrine run <id> [--url U] [--devtools] [--foreground]`
 *
 * An app that is already running (even hidden in the tray) is focused over its control socket
 * instead of starting a second Electron that would only hand over to it. Otherwise the app is
 * launched (src/cli/launcher.ts), after two one-line hints on stderr when they apply: config
 * warnings (the affected settings silently use their defaults otherwise) and, under niri, a
 * rules file that niri doesn't include yet (the window would look broken: a solid border slab
 * behind it, no blur, square corners).
 */
import * as fs from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig, resolveApp } from '../../core/config';
import { rulesIncluded } from '../../core/niri';
import { niriSocketPath } from '../../core/niri-ipc';
import type { VitrineConfig } from '../../core/types';
import { CliError, UsageError, type CliContext } from '../context';
import { readFileOr } from '../fsutil';
import { focusRunningApp, launchApp, type LaunchOptions } from '../launcher';
import { makeStyle } from '../style';

export interface StartOptions extends LaunchOptions {
  /** The caller already asked the control socket (focus.ts). */
  skipControl?: boolean;
}

/** One stderr line when the config has problems (the details are in `vitrine config`). */
export function reportConfigWarnings(ctx: Pick<CliContext, 'stderr' | 'env'>, warnings: readonly string[]): void {
  if (warnings.length === 0) return;
  const e = makeStyle(ctx.stderr, ctx.env);
  ctx.stderr.write(
    `${e.warn} ${warnings.length} config warning${warnings.length === 1 ? '' : 's'} (the affected settings use their defaults); run \`vitrine config\` for details\n`,
  );
}

/** Under niri, a hint when the generated rules file isn't written or included yet. */
export function niriRulesHint(ctx: Pick<CliContext, 'env'>, config: Pick<VitrineConfig, 'niri'>): string | undefined {
  if (!niriSocketPath(ctx.env)) return undefined;
  const rulesFile = config.niri.rulesFile;
  if (fs.existsSync(rulesFile) && rulesIncluded(rulesFile, readFileOr, { env: ctx.env }).found) return undefined;
  return (
    "niri doesn't load Vitrine's window rules yet, so the window will look wrong (a solid border behind it, no blur, " +
    'square corners). Run `vitrine niri --write` and add the include line it prints to your niri config.'
  );
}

/** Check the id against the config (friendly "did you mean" error), then focus or start the app. */
export async function startApp(ctx: CliContext, id: string, opts: StartOptions = {}): Promise<number> {
  const { config, warnings } = loadConfig({ env: ctx.env });
  let app;
  try {
    app = resolveApp(config, id);
  } catch (e) {
    throw new CliError((e as Error).message);
  }
  if (opts.url !== undefined) {
    try {
      new URL(opts.url);
    } catch {
      throw new UsageError(`--url ${JSON.stringify(opts.url)} is not an absolute URL`);
    }
  }
  if (!opts.quiet) reportConfigWarnings(ctx, warnings);

  // Already running (possibly hidden in the tray): focus it, no second Electron.
  if (!opts.skipControl && opts.url === undefined && !opts.devtools && !opts.foreground) {
    if ((await focusRunningApp(ctx, app.id)) !== 'not-running') {
      if (!opts.quiet) ctx.stdout.write(`${app.id} is already running; focused it\n`);
      return 0;
    }
  }
  if (!opts.quiet) {
    const hint = niriRulesHint(ctx, config);
    if (hint) ctx.stderr.write(`${makeStyle(ctx.stderr, ctx.env).warn} ${hint}\n`);
  }
  const { skipControl: _skip, ...launch } = opts;
  return launchApp(ctx, app.id, launch);
}

export async function run(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      devtools: { type: 'boolean' },
      foreground: { type: 'boolean', short: 'f' },
    },
  });
  if (positionals.length !== 1) throw new UsageError(positionals.length === 0 ? 'missing app id' : 'run takes one app id');
  return startApp(ctx, positionals[0]!, {
    ...(values.url !== undefined ? { url: values.url } : {}),
    devtools: values.devtools === true,
    foreground: values.foreground === true,
  });
}

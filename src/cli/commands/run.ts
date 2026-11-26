/** `vitrine run <id> [--url U] [--devtools] [--foreground]` */
import { parseArgs } from 'node:util';
import { loadConfig, resolveApp } from '../../core/config';
import { CliError, UsageError, type CliContext } from '../context';
import { launchApp, type LaunchOptions } from '../launcher';

/** Check the id against the config (friendly "did you mean" error) and start the app. */
export async function startApp(ctx: CliContext, id: string, opts: LaunchOptions = {}): Promise<number> {
  const { config } = loadConfig({ env: ctx.env });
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
  return launchApp(ctx, app.id, opts);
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

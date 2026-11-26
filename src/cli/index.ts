/**
 * `vitrine` command-line entry. Runs under plain Node (bin/vitrine.js) and, in packaged
 * builds, inside the Electron main process (main.ts calls main() for every command except
 * `run`; if it passes `run` anyway, main() returns {@link RUN_IN_PROCESS}).
 *
 * Command modules are loaded lazily so `vitrine focus` (bound to keys) only pays for what
 * it uses: no TOML parser, presets or theme engine on its fast path.
 */
import { envFlag } from '../core/env';
import { CliError, UsageError, defaultContext, packageVersion, type CliContext } from './context';
import { ALIASES, COMMANDS, commandHelp, findCommand, globalHelp } from './help';
import { RUN_IN_PROCESS } from './launcher';
import { makeStyle } from './style';

export { RUN_IN_PROCESS };
export type { CliContext } from './context';

/** Every command module exports `run(args, ctx)`. */
export interface CommandModule {
  run(args: string[], ctx: CliContext): Promise<number>;
}

const LOADERS: Record<string, () => Promise<CommandModule>> = {
  run: () => import('./commands/run.js'),
  focus: () => import('./commands/focus.js'),
  up: async () => ({ run: (await import('./commands/profile.js')).runUp }),
  down: async () => ({ run: (await import('./commands/profile.js')).runDown }),
  list: () => import('./commands/list.js'),
  add: () => import('./commands/add.js'),
  install: async () => ({ run: (await import('./commands/install.js')).runInstall }),
  uninstall: async () => ({ run: (await import('./commands/install.js')).runUninstall }),
  niri: () => import('./commands/niri.js'),
  waybar: () => import('./commands/waybar.js'),
  theme: () => import('./commands/theme.js'),
  doctor: () => import('./commands/doctor.js'),
  inspect: async () => ({ run: (await import('./commands/inspect.js')).runInspect }),
  ctl: async () => ({ run: (await import('./commands/inspect.js')).runCtl }),
  config: () => import('./commands/config.js'),
  version: () => import('./commands/version.js'),
};

function closest(input: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestD = Infinity;
  for (const c of candidates) {
    const a = input;
    const b = c;
    const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let diag = prev[0]!;
      prev[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const tmp = prev[j]!;
        prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
        diag = tmp;
      }
    }
    const d = prev[b.length]!;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  if (best !== undefined && bestD <= (input.length >= 4 ? 2 : 1)) return best;
  return input.length >= 2 ? candidates.find((c) => c.startsWith(input)) : undefined;
}

/** Does the argument list ask for help (before any `--`)? */
function wantsHelp(args: readonly string[]): boolean {
  for (const a of args) {
    if (a === '--') return false;
    if (a === '-h' || a === '--help') return true;
  }
  return false;
}

/** Run the CLI with an explicit context (tests inject env, output and fetch). Never exits the process. */
export async function runCli(argv: readonly string[], ctx: CliContext = defaultContext()): Promise<number> {
  const [first, ...rest] = argv;
  const out = makeStyle(ctx.stdout, ctx.env);
  const err = makeStyle(ctx.stderr, ctx.env);

  if (first === undefined || first === '-h' || first === '--help') {
    ctx.stdout.write(globalHelp(packageVersion(ctx.root), out));
    return 0;
  }
  if (first === 'help') {
    const topic = rest[0];
    const c = topic ? findCommand(topic) : undefined;
    if (topic && !c) {
      ctx.stderr.write(`vitrine: no help for "${topic}"\n`);
      return 2;
    }
    ctx.stdout.write(c ? commandHelp(c, out) : globalHelp(packageVersion(ctx.root), out));
    return 0;
  }

  const name = ALIASES[first] ?? first;
  const help = findCommand(name);
  const load = LOADERS[name];
  if (!help || !load) {
    const guess = first.startsWith('-') ? undefined : closest(first, COMMANDS.map((c) => c.name));
    ctx.stderr.write(
      `vitrine: unknown ${first.startsWith('-') ? 'option' : 'command'} "${first}".${guess ? ` Did you mean "${guess}"?` : ''}\n` +
        `Run ${err.cyan('vitrine --help')} for the list of commands.\n`,
    );
    return 2;
  }
  if (wantsHelp(rest)) {
    ctx.stdout.write(commandHelp(help, out));
    return 0;
  }
  if (name === 'run' && ctx.mode !== 'node') {
    // Inside Electron, main.ts starts the window itself.
    return RUN_IN_PROCESS;
  }

  try {
    const mod = await load();
    return await mod.run(rest, ctx);
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (e instanceof UsageError || (typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS'))) {
      ctx.stderr.write(
        `vitrine ${name}: ${(e as Error).message}\n${err.bold('Usage:')} ${help.usage.map((u) => `vitrine ${u}`).join('\n       ')}\n` +
          `Run ${err.cyan(`vitrine ${name} --help`)} for details.\n`,
      );
      return 2;
    }
    if (e instanceof CliError) {
      ctx.stderr.write(`${err.fail} ${e.message}\n`);
      return e.exitCode;
    }
    const debug = envFlag('VITRINE_DEBUG', ctx.env);
    ctx.stderr.write(`vitrine ${name}: ${debug && e instanceof Error ? e.stack : (e as Error)?.message ?? String(e)}\n`);
    return 1;
  }
}

/**
 * Entry point. `argv` excludes node and the script (`process.argv.slice(2)`). Resolves with
 * the exit code; never calls process.exit. Inside Electron, `run` resolves with
 * RUN_IN_PROCESS (-1): the caller must start the app itself.
 */
export function main(argv: string[]): Promise<number> {
  return runCli(argv);
}

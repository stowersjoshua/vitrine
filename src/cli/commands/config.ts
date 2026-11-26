/** `vitrine config [--path] [--init [--force]] [--edit]` */
import * as fs from 'node:fs';
import { parseArgs } from 'node:util';
import { defaultConfigToml, loadConfig } from '../../core/config';
import { configFile } from '../../core/paths';
import { CliError, UsageError, type CliContext } from '../context';
import { writeFileAtomic } from '../fsutil';
import { makeStyle, tildify } from '../style';

function printWarnings(ctx: CliContext): number {
  const s = makeStyle(ctx.stdout, ctx.env);
  const { config, warnings } = loadConfig({ env: ctx.env });
  if (warnings.length === 0) {
    ctx.stdout.write(`${s.ok} config OK: ${Object.keys(config.apps).length} apps\n`);
    return 0;
  }
  ctx.stdout.write(`${s.warn} ${warnings.length} problem(s); the affected values fall back to defaults:\n`);
  for (const w of warnings) ctx.stdout.write(`  - ${w}\n`);
  return 1;
}

/** Run the user's editor on a file; `$VISUAL`/`$EDITOR` may contain arguments ("code -w"). */
async function edit(ctx: CliContext, file: string): Promise<number> {
  const editor = ctx.env.VISUAL?.trim() || ctx.env.EDITOR?.trim() || (ctx.which('nano') ? 'nano' : 'vi');
  const child = ctx.spawn('/bin/sh', ['-c', `${editor} "$1"`, 'sh', file], { stdio: 'inherit', env: ctx.env as NodeJS.ProcessEnv });
  return await new Promise<number>((resolve, reject) => {
    child.once('error', (e) => reject(new CliError(`could not start ${editor}: ${e.message}`)));
    child.once('exit', (code) => resolve(code ?? 1));
  });
}

export async function run(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { path: { type: 'boolean' }, init: { type: 'boolean' }, edit: { type: 'boolean' }, force: { type: 'boolean' } },
  });
  if (positionals.length > 0) throw new UsageError('config takes no arguments');
  if (values.force && !values.init) throw new UsageError('--force only applies to --init');
  const file = configFile({ env: ctx.env });
  const s = makeStyle(ctx.stdout, ctx.env);
  const home = ctx.env.HOME;

  if (values.path) {
    ctx.stdout.write(`${file}\n`);
    if (!values.init && !values.edit) return 0;
  }
  if (values.init) {
    if (fs.existsSync(file) && !values.force) {
      ctx.stdout.write(`${tildify(file, home)} already exists; not overwriting (use --force).\n`);
    } else {
      writeFileAtomic(file, defaultConfigToml(), 0o644);
      ctx.stdout.write(`${s.ok} wrote ${tildify(file, home)}\n`);
    }
    if (!values.edit) return 0;
  }
  if (values.edit) {
    if (!fs.existsSync(file)) {
      writeFileAtomic(file, defaultConfigToml(), 0o644);
      ctx.stdout.write(`Created ${tildify(file, home)} from the starter config.\n`);
    }
    const code = await edit(ctx, file);
    if (code !== 0) ctx.stdout.write(`${s.warn} the editor exited with status ${code}\n`);
    return printWarnings(ctx);
  }
  // No flags: where it is and whether it is healthy.
  ctx.stdout.write(`${s.bold('Config')} ${tildify(file, home)}${fs.existsSync(file) ? '' : s.dim(' (not created yet: `vitrine config --init`)')}\n`);
  return printWarnings(ctx);
}

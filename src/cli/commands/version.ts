/** `vitrine version` */
import { parseArgs } from 'node:util';
import { UsageError, packageVersion, type CliContext } from '../context';
import { findElectron } from '../launcher';

export async function run(args: string[], ctx: CliContext): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  if (positionals.length > 0) throw new UsageError('version takes no arguments');
  const lines = [`vitrine ${packageVersion(ctx.root)}`];
  if (process.versions.electron) {
    lines.push(`electron ${process.versions.electron}`, `chrome ${process.versions.chrome}`);
  } else {
    const e = findElectron(ctx);
    if (e.version) lines.push(`electron ${e.version}${e.path ? '' : ' (binary not downloaded)'}`);
  }
  lines.push(`node ${process.versions.node}`);
  ctx.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

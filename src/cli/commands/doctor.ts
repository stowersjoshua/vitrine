/** `vitrine doctor [--json]` */
import * as fs from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig } from '../../core/config';
import { createSystemProbe, runDoctor, type CheckResult, type PaletteProbe } from '../../core/doctor';
import { configFile } from '../../core/paths';
import type { ThemeSettings } from '../../core/types';
import { UsageError, type CliContext } from '../context';
import { findElectron, mainScript } from '../launcher';
import { makeStyle, padEnd, type Style } from '../style';
import { generateFor } from './niri';

async function paletteProbe(ctx: CliContext, theme: ThemeSettings): Promise<PaletteProbe> {
  try {
    const { loadPalette } = await import('../../core/palette/index.js');
    // A longer portal budget than the app's 0.8 s: doctor is where a slow portal should show up.
    const { palette, warnings } = await loadPalette(theme, { env: ctx.env, ...(ctx.env.HOME ? { home: ctx.env.HOME } : {}), portalBudgetMs: 5000 });
    return { source: palette.source, warnings };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export function formatChecks(checks: readonly CheckResult[], s: Style): string {
  const w = Math.max(...checks.map((c) => c.title.length));
  const lines: string[] = [];
  for (const c of checks) {
    const mark = c.level === 'ok' ? s.ok : c.level === 'warn' ? s.warn : s.fail;
    const [first, ...more] = c.detail.split('\n');
    lines.push(`  ${mark} ${padEnd(s.bold(c.title), w)}  ${first}`);
    for (const m of more) lines.push(`    ${' '.repeat(w)}  ${s.dim(m)}`);
    if (c.fix) lines.push(`    ${' '.repeat(w)}  ${s.cyan('→')} ${c.fix}`);
  }
  return lines.join('\n');
}

export async function run(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  if (positionals.length > 0) throw new UsageError('doctor takes no arguments');
  const env = ctx.env;
  const { config, warnings } = loadConfig({ env });
  const probe = createSystemProbe({
    env,
    exec: ctx.exec,
    which: ctx.which,
    electron: () => {
      const e = findElectron(ctx);
      return { ...e, ...(ctx.mode === 'node' ? { built: fs.existsSync(mainScript(ctx.root)) } : {}) };
    },
    palette: (theme) => paletteProbe(ctx, theme),
    niriRules: (cfg, version) => generateFor(ctx, cfg, version).text,
    ...(ctx.mode === 'node' ? { nodeVersion: process.version } : {}),
  });
  const checks = await runDoctor(probe, { config, configWarnings: warnings, configFile: configFile({ env }) });
  const failed = checks.some((c) => c.level === 'fail');
  if (values.json) {
    ctx.stdout.write(`${JSON.stringify({ ok: !failed, checks }, null, 2)}\n`);
    return failed ? 1 : 0;
  }
  const s = makeStyle(ctx.stdout, ctx.env);
  const counts = { ok: 0, warn: 0, fail: 0 };
  for (const c of checks) counts[c.level]++;
  ctx.stdout.write(`${s.bold('Vitrine doctor')}\n\n${formatChecks(checks, s)}\n\n`);
  ctx.stdout.write(
    `${counts.ok} ok, ${counts.warn} warning${counts.warn === 1 ? '' : 's'}, ${counts.fail} problem${counts.fail === 1 ? '' : 's'}\n`,
  );
  return failed ? 1 : 0;
}

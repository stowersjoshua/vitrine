/** `vitrine list [--json]`: configured apps, install state, running state. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../../core/config';
import { desktopFileAppId, desktopFileName } from '../../core/desktop';
import { applicationsDir } from '../../core/paths';
import { getPreset } from '../../presets';
import { UsageError, type CliContext } from '../context';
import { runningState, type RunningState } from '../running';
import { makeStyle, safeText, table, truncate } from '../style';

export type { RunningState };

export interface ListEntry {
  id: string;
  name: string;
  adapters: string[];
  url: string;
  host: string;
  preset: boolean;
  installed: boolean;
  running: RunningState;
  windows: number;
}

function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.host || u.href;
  } catch {
    return url;
  }
}

export async function listEntries(ctx: CliContext): Promise<{ entries: ListEntry[]; warnings: string[] }> {
  const { config, warnings } = loadConfig({ env: ctx.env });
  const apps = Object.values(config.apps);
  const running = await runningState(ctx, apps.map((a) => a.id));
  const appsDir = applicationsDir({ env: ctx.env });
  const entries = apps.map((app): ListEntry => {
    let installed = false;
    try {
      installed = desktopFileAppId(fs.readFileSync(path.join(appsDir, desktopFileName(app.id)), 'utf8')) === app.id;
    } catch {
      /* not installed */
    }
    const r = running.get(app.id) ?? { state: 'no' as const, windows: 0 };
    return {
      id: app.id,
      name: app.name,
      adapters: app.adapters,
      url: app.url,
      host: hostOf(app.url),
      preset: getPreset(app.id) !== undefined,
      installed,
      running: r.state,
      windows: r.windows,
    };
  });
  return { entries, warnings };
}

export async function run(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  if (positionals.length > 0) throw new UsageError('list takes no arguments');
  const { entries, warnings } = await listEntries(ctx);
  if (values.json) {
    ctx.stdout.write(`${JSON.stringify(entries, null, 2)}\n`);
    return 0;
  }
  const s = makeStyle(ctx.stdout, ctx.env);
  const rows: string[][] = [[s.dim('ID'), s.dim('NAME'), s.dim('ADAPTERS'), s.dim('HOST'), s.dim('INSTALLED'), s.dim('RUNNING')]];
  for (const e of entries) {
    rows.push([
      s.bold(e.id),
      truncate(safeText(e.name), 28),
      s.dim(e.adapters.length > 0 ? e.adapters.join(',') : 'none'),
      truncate(safeText(e.host), 34),
      e.installed ? s.green('✓') : s.dim('–'),
      e.running === 'window'
        ? s.green(e.windows > 1 ? `● ${e.windows} windows` : '● window')
        : e.running === 'hidden'
          ? s.yellow('◌ in tray')
          : s.dim('–'),
    ]);
  }
  ctx.stdout.write(`${table(rows)}\n`);
  const notInstalled = entries.filter((e) => !e.installed).length;
  if (notInstalled === entries.length && entries.length > 0) {
    ctx.stdout.write(s.dim(`\nNo launchers installed yet: \`vitrine install <id>\` adds one (with icon).\n`));
  }
  if (warnings.length > 0) {
    ctx.stderr.write(`\n${makeStyle(ctx.stderr, ctx.env).warn} ${warnings.length} config warning(s); run \`vitrine doctor\` for details.\n`);
  }
  return 0;
}

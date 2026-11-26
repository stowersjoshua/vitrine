/** `vitrine inspect <id>` and `vitrine ctl <id> <cmd> [json-args]` */
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import type { InspectReport, InspectToken } from '../../core/control';
import { stateDir } from '../../core/paths';
import { CONTROL_COMMANDS, ControlError, isControlCommand, sendControl } from '../control-client';
import { CliError, UsageError, type CliContext } from '../context';
import { writeFileAtomic } from '../fsutil';
import { makeStyle, safeText, table, tildify, truncate } from '../style';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

/**
 * Group key for a custom property:
 *   --colorNeutralBackground1 → --colorNeutral*   (Fluent camelCase: prefix + first word)
 *   --md-sys-color-primary    → --md-sys-color-*  (kebab: first three segments)
 *   --gm3-sys-color-on-surface→ --gm3-sys-color-*
 */
export function tokenGroup(name: string): string {
  const bare = name.replace(/^--/, '');
  if (bare.includes('-')) {
    const parts = bare.split('-').filter(Boolean);
    return `--${parts.slice(0, Math.min(3, Math.max(1, parts.length - 1))).join('-')}-*`;
  }
  const words = bare.match(/^[a-z]+|[A-Z][a-z]*|\d+/g) ?? [bare];
  return `--${words.slice(0, Math.min(2, Math.max(1, words.length - 1))).join('')}*`;
}

export function groupTokens(tokens: readonly InspectToken[]): Array<{ group: string; tokens: InspectToken[] }> {
  const groups = new Map<string, InspectToken[]>();
  const seen = new Set<string>();
  for (const t of tokens) {
    if (seen.has(t.name)) continue;
    seen.add(t.name);
    const g = tokenGroup(t.name);
    groups.set(g, [...(groups.get(g) ?? []), t]);
  }
  return [...groups.entries()].map(([group, toks]) => ({ group, tokens: toks })).sort((a, b) => b.tokens.length - a.tokens.length || a.group.localeCompare(b.group));
}

function notRunning(e: unknown): never {
  if (e instanceof ControlError) throw new CliError(e.message);
  throw e;
}

export function formatInspect(report: InspectReport, file: string, ctx: CliContext): string {
  const s = makeStyle(ctx.stdout, ctx.env);
  const home = ctx.env.HOME;
  const lines: string[] = [];
  // Every string in a report comes from the page (or whatever answers on the socket).
  lines.push(`${s.bold(safeText(report.app))}  ${s.dim(safeText(report.url, { max: 300 }))}`);
  lines.push(s.dim(`${Number(report.frames)} frame(s), ${report.tokens.length} colour tokens, ${report.surfaces.length} opaque surfaces, ${safeText(report.takenAt, { max: 40 })}`));
  const surfaces = [...report.surfaces].sort((a, b) => b.areaPct - a.areaPct).slice(0, 12);
  if (surfaces.length > 0) {
    lines.push('', s.bold('Largest opaque surfaces'));
    lines.push(
      table(
        surfaces.map((x) => [
          `${(Number.isFinite(x.areaPct) ? x.areaPct : 0).toFixed(1).padStart(5)}%`,
          truncate(safeText(x.selector), 48),
          safeText(x.background, { max: 60 }),
          x.token ? s.cyan(safeText(x.token, { max: 80 })) : s.dim('(no token)'),
        ]),
        '  ',
      ),
    );
  }
  const groups = groupTokens(report.tokens);
  if (groups.length > 0) {
    lines.push('', s.bold('Colour tokens by prefix'));
    const rows = groups.slice(0, 20).map(({ group, tokens }) => [
      s.cyan(safeText(group, { max: 60 })),
      String(tokens.length),
      s.dim(truncate(safeText(tokens.slice(0, 3).map((t) => `${String(t.name).replace(/^--/, '')}=${String(t.value)}`).join(', '), { max: 200 }), 90)),
    ]);
    lines.push(table(rows, '  '));
    if (groups.length > 20) lines.push(s.dim(`  … ${groups.length - 20} more groups`));
  }
  lines.push('', `Full report: ${tildify(file, home)}`);
  return `${lines.join('\n')}\n`;
}

export async function runInspect(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  if (positionals.length !== 1) throw new UsageError('give one app id');
  const id = positionals[0]!;
  if (!ID_RE.test(id)) throw new UsageError(`"${id}" is not a valid app id`);
  const res = await sendControl<InspectReport>(id, { cmd: 'inspect' }, { env: ctx.env, timeoutMs: 15_000 }).catch(notRunning);
  if (!res.ok) throw new CliError(`${id}: ${safeText(res.error, { max: 500 })}`);
  const report = res.result;
  if (!report || !Array.isArray(report.tokens) || !Array.isArray(report.surfaces)) throw new CliError(`${id} returned an empty inspect report`);
  // Drop malformed entries rather than crash on them (the reply is not trusted).
  report.tokens = report.tokens.filter((t) => !!t && typeof t.name === 'string' && typeof t.value === 'string' && typeof t.scope === 'string');
  report.surfaces = report.surfaces.filter((x) => !!x && typeof x.selector === 'string' && typeof x.background === 'string' && typeof x.areaPct === 'number');
  let file = report.file;
  if (!file) {
    const stamp = ctx.now().toISOString().replace(/[:.]/g, '-');
    file = path.join(stateDir({ env: ctx.env }), 'inspect', `${id}-${stamp}.json`);
    writeFileAtomic(file, `${JSON.stringify(report, null, 2)}\n`);
  }
  if (values.json) {
    ctx.stdout.write(`${JSON.stringify({ ...report, file }, null, 2)}\n`);
    return 0;
  }
  ctx.stdout.write(formatInspect(report, file, ctx));
  return 0;
}

export async function runCtl(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  if (positionals.length < 2 || positionals.length > 3) throw new UsageError('give an app id, a command, and optional JSON arguments');
  const [id, cmd, json] = positionals as [string, string, string | undefined];
  if (!ID_RE.test(id)) throw new UsageError(`"${id}" is not a valid app id`);
  if (!isControlCommand(cmd)) throw new UsageError(`unknown control command "${cmd}"; one of: ${CONTROL_COMMANDS.join(', ')}`);
  let cmdArgs: Record<string, unknown> | undefined;
  if (json !== undefined) {
    try {
      cmdArgs = JSON.parse(json) as Record<string, unknown>;
    } catch (e) {
      throw new UsageError(`arguments must be JSON (${(e as Error).message})`);
    }
    if (cmdArgs === null || typeof cmdArgs !== 'object' || Array.isArray(cmdArgs)) throw new UsageError('arguments must be a JSON object, e.g. \'{"opacity":0.7}\'');
  }
  // The app's working directory is not ours: send screenshot paths absolute.
  if (cmd === 'screenshot' && typeof cmdArgs?.path === 'string' && cmdArgs.path !== '' && !cmdArgs.path.startsWith('~') && !path.isAbsolute(cmdArgs.path)) {
    cmdArgs = { ...cmdArgs, path: path.resolve(ctx.cwd, cmdArgs.path) };
  }
  const res = await sendControl(id, { cmd, ...(cmdArgs ? { args: cmdArgs } : {}) }, { env: ctx.env, timeoutMs: 15_000 }).catch(notRunning);
  if (values.json) {
    ctx.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    return res.ok ? 0 : 1;
  }
  const s = makeStyle(ctx.stdout, ctx.env);
  if (!res.ok) {
    ctx.stderr.write(`${makeStyle(ctx.stderr, ctx.env).fail} ${id} ${cmd}: ${safeText(res.error, { max: 500 })}\n`);
    return 1;
  }
  // The reply comes from whatever answers on the socket: print it terminal-safe.
  if (res.result === undefined || res.result === null) ctx.stdout.write(`${s.ok} ${id} ${cmd}\n`);
  else ctx.stdout.write(`${safeText(typeof res.result === 'string' ? res.result : JSON.stringify(res.result, null, 2), { multiline: true })}\n`);
  return 0;
}

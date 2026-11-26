/** `vitrine add <url> [--id] [--name] [--adapter] [--yes] [--dry-run]` */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { appToToml, defaultConfigToml, isValidAppId, loadConfig } from '../../core/config';
import { discoverApp, type Discovery } from '../../core/manifest';
import { configFile } from '../../core/paths';
import type { AdapterId } from '../../core/types';
import { CliError, UsageError, type CliContext } from '../context';
import { writeFileAtomic } from '../fsutil';
import { makeStyle, safeText, table, tildify } from '../style';

const ADAPTERS: readonly AdapterId[] = ['fluent', 'material', 'generic', 'none'];

/** Does the config text already define `[apps.<id>]` (also catches `enabled = false` tables)? */
export function configDefinesApp(text: string, id: string): boolean {
  const esc = id.replace(/[-]/g, '\\-');
  return new RegExp(`^\\s*\\[\\s*apps\\s*\\.\\s*(?:"${esc}"|'${esc}'|${esc})\\s*[\\].]`, 'm').test(text);
}

function adapterNote(d: Discovery): string {
  if (d.adapterReason === 'override') return 'chosen with --adapter';
  if (d.adapterReason === 'sniffed') return d.draft.adapters?.[0] === 'fluent' ? 'Fluent 2 tokens found' : 'Material 3 tokens found';
  return 'no Fluent or Material tokens found';
}

export async function run(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      id: { type: 'string' },
      name: { type: 'string' },
      adapter: { type: 'string' },
      yes: { type: 'boolean', short: 'y' },
      'dry-run': { type: 'boolean', short: 'n' },
    },
  });
  if (positionals.length !== 1) throw new UsageError(positionals.length === 0 ? 'missing URL' : 'add takes one URL');
  if (values.id !== undefined && !isValidAppId(values.id)) {
    throw new UsageError(`--id "${values.id}" is invalid: use lower-case letters, digits and dashes (at most 41)`);
  }
  if (values.adapter !== undefined && !ADAPTERS.includes(values.adapter as AdapterId)) {
    throw new UsageError(`--adapter must be one of ${ADAPTERS.join(', ')}`);
  }
  const s = makeStyle(ctx.stdout, ctx.env);
  const e = makeStyle(ctx.stderr, ctx.env);
  const home = ctx.env.HOME;

  ctx.stderr.write(e.dim(`Fetching ${positionals[0]} …\n`));
  let d: Discovery;
  try {
    d = await discoverApp(positionals[0]!, {
      fetch: ctx.fetch,
      timeoutMs: 10_000,
      overrides: {
        ...(values.id !== undefined ? { id: values.id } : {}),
        ...(values.name !== undefined ? { name: values.name } : {}),
        ...(values.adapter !== undefined ? { adapter: values.adapter as AdapterId } : {}),
      },
    });
  } catch (err) {
    throw new UsageError(safeText((err as Error).message, { max: 300 }));
  }
  const { draft } = d;

  const file = configFile({ env: ctx.env });
  const existingText = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  const { config } = loadConfig({ env: ctx.env });
  if (Object.hasOwn(config.apps, draft.id) || (existingText !== undefined && configDefinesApp(existingText, draft.id))) {
    throw new CliError(`An app with id "${draft.id}" already exists. Pick another with --id <id>.`);
  }
  if (!isValidAppId(draft.id)) throw new CliError(`Could not derive a valid id from "${draft.id}"; pass --id <id>.`);

  const icon = d.icons[0];
  const iconDesc = icon
    ? `${icon.src.startsWith('data:') ? '(inline data: URL)' : safeText(icon.src, { max: 200 })}${icon.sizes[0] ? ` ${s.dim(`${icon.sizes[0].width}×${icon.sizes[0].height}`)}` : icon.anySize ? s.dim(' any size') : ''}`
    : s.dim('none found (the Vitrine icon will be used)');
  const rows: string[][] = [
    [s.dim('Name'), s.bold(safeText(draft.name))],
    [s.dim('Id'), safeText(draft.id)],
    [s.dim('Start URL'), safeText(draft.url)],
    [s.dim('Domains'), safeText((draft.domains ?? []).join(', ')) || s.dim('(start URL host)')],
    [s.dim('Adapter'), `${draft.adapters?.[0] ?? 'generic'} ${s.dim(`(${adapterNote(d)})`)}`],
    [s.dim('Icon'), iconDesc],
  ];
  if (draft.themeColor) rows.push([s.dim('Theme colour'), `${s.enabled ? `${s.swatch('  ', draft.themeColor)} ` : ''}${safeText(draft.themeColor)}`]);
  if (draft.description) rows.push([s.dim('Description'), safeText(draft.description)]);
  if (d.manifest) rows.push([s.dim('Manifest'), s.dim(safeText(d.manifest.url))]);
  ctx.stdout.write(`\n${table(rows, '  ')}\n`);
  for (const w of d.warnings) ctx.stderr.write(`${e.warn} ${safeText(w, { max: 400 })}\n`);

  const toml = appToToml(draft);
  // The preview is exactly what will be appended; only its display is made terminal-safe.
  ctx.stdout.write(`\n${s.dim(safeText(toml.trimEnd(), { multiline: true }).split('\n').map((l) => `  ${l}`).join('\n'))}\n\n`);

  if (values['dry-run']) {
    ctx.stdout.write(s.dim('Dry run: nothing written.\n'));
    return 0;
  }
  if (!values.yes && ctx.stdinIsTTY) {
    const ok = await ctx.confirm(`Append to ${tildify(file, home)}?`, true);
    if (!ok) {
      ctx.stdout.write('Nothing written.\n');
      return 1;
    }
  }

  let text = existingText;
  if (text === undefined) {
    text = defaultConfigToml();
    ctx.stdout.write(`Created ${tildify(file, home)} from the starter config.\n`);
  }
  const sep = text === '' ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  writeFileAtomic(file, `${text}${sep}${toml}`);

  const after = loadConfig({ env: ctx.env });
  const mine = after.warnings.filter((w) => w.startsWith(`apps.${draft.id}`) || w.includes(file));
  for (const w of mine) ctx.stderr.write(`${e.warn} ${safeText(w, { max: 400 })}\n`);
  if (!Object.hasOwn(after.config.apps, draft.id)) {
    throw new CliError(`Wrote [apps.${draft.id}] to ${file}, but the config rejected it (see the warnings above).`);
  }
  const next = table(
    [
      [s.cyan(`vitrine install ${draft.id}`), s.dim('# launcher + icon')],
      [s.cyan('vitrine niri --write'), s.dim('# window rules')],
      [s.cyan(`vitrine run ${draft.id}`), ''],
    ],
    '  ',
  );
  ctx.stdout.write(`${s.ok} Added ${s.bold(draft.id)} to ${tildify(file, home)}\n\nNext:\n${next}\n`);
  return 0;
}

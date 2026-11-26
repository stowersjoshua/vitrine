/**
 * `vitrine install [<id>...] [--all]` and `vitrine uninstall <id>... [--purge]`.
 *
 * install writes `applicationsDir()/vitrine-<id>.desktop` (Exec = launcherCommand() + run <id>)
 * and the app icon, fetched from the site at install time (third-party logos are never
 * bundled):
 *   1. `icon` from the config: a URL, a file, or a bundled brand name ("lab");
 *   2. the site's manifest icons, then its <link rel=icon / apple-touch-icon>;
 *   3. Vitrine's own icon, with a warning.
 * Square PNGs of a standard size go to `iconsDir()/<n>x<n>/apps/vitrine-<id>.png`, SVGs to
 * `scalable/apps/`, and anything else to `dataDir()/icons/` with an absolute Icon= path.
 * Re-running is idempotent: files are rewritten in place and stale sizes removed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { isValidAppId, loadConfig, resolveApp } from '../../core/config';
import { desktopEntry, desktopFileAppId, desktopFileName, wmClass } from '../../core/desktop';
import { discoverIcons, downloadIcon, sniffImage, type DownloadedIcon, type ImageInfo } from '../../core/manifest';
import { appDataDir, applicationsDir, dataDir, iconsDir, type Env } from '../../core/paths';
import type { AppSpec } from '../../core/types';
import { probeStatus } from '../control-client';
import { CliError, UsageError, type CliContext } from '../context';
import { readFileOr, writeFileAtomic } from '../fsutil';
import { launcherCommand } from '../launcher';
import { makeStyle, tildify } from '../style';

/** hicolor sizes present in every hicolor-icon-theme index.theme. */
export const HICOLOR_SIZES: readonly number[] = [16, 22, 24, 32, 36, 48, 64, 72, 96, 128, 192, 256, 512];

export interface IconBytes {
  bytes: Uint8Array;
  info: ImageInfo;
  /** Where it came from, for the report. */
  from: string;
}

export interface PlacedIcon {
  /** Value for Icon=: the theme name, or an absolute path for odd sizes. */
  iconValue: string;
  file: string;
  description: string;
}

function brandAsset(root: string, name: string): string | undefined {
  if (!/^[a-z0-9-]+$/.test(name)) return undefined;
  for (const p of [path.join(root, 'assets', 'brand', 'png', `${name}-256.png`), path.join(root, 'assets', 'brand', `${name}.svg`)]) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

function readIconFile(file: string): IconBytes | undefined {
  try {
    const bytes = new Uint8Array(fs.readFileSync(file));
    const info = sniffImage(bytes);
    return info ? { bytes, info, from: file } : undefined;
  } catch {
    return undefined;
  }
}

function fromDownload(d: DownloadedIcon): IconBytes {
  return { bytes: d.bytes, info: d.info, from: d.url };
}

/** Find icon bytes for an app (see the module comment for the order). */
export async function resolveIcon(
  ctx: CliContext,
  app: AppSpec,
  opts: { offline?: boolean } = {},
): Promise<{ icon?: IconBytes; warnings: string[]; fallback: boolean }> {
  const warnings: string[] = [];
  const net = { fetch: ctx.fetch, timeoutMs: 10_000 };
  const configured = app.icon?.trim();
  if (configured) {
    if (/^(https?|data):/i.test(configured)) {
      if (!opts.offline || configured.startsWith('data:')) {
        const { icon, errors } = await downloadIcon([configured], net);
        if (icon) return { icon: fromDownload(icon), warnings, fallback: false };
        warnings.push(`configured icon ${configured} failed: ${errors.join('; ')}`);
      }
    } else if (path.isAbsolute(configured)) {
      const icon = readIconFile(configured);
      if (icon) return { icon, warnings, fallback: false };
      warnings.push(`configured icon ${configured} is missing or not a PNG/SVG`);
    } else {
      const asset = brandAsset(ctx.root, configured);
      const icon = asset ? readIconFile(asset) : undefined;
      if (icon) return { icon, warnings, fallback: false };
      warnings.push(`configured icon "${configured}" is not a URL, an absolute path or a bundled icon name`);
    }
  }
  if (!opts.offline && /^https?:/i.test(app.url)) {
    const candidates = await discoverIcons(app.url, net);
    if (candidates.length > 0) {
      const { icon, errors } = await downloadIcon(candidates, net);
      if (icon) return { icon: fromDownload(icon), warnings, fallback: false };
      warnings.push(`no icon could be downloaded (${errors.join('; ')})`);
    } else {
      warnings.push(`no PNG or SVG icon found at ${app.url}`);
    }
  }
  const own = brandAsset(ctx.root, 'icon');
  const icon = own ? readIconFile(own) : undefined;
  if (icon) warnings.push('using the Vitrine icon; set `icon = "<url or path>"` for this app to choose one');
  return { ...(icon ? { icon } : {}), warnings, fallback: true };
}

/** Every icon file vitrine may have written for an app. */
export function existingIconFiles(env: Env, id: string): string[] {
  const out: string[] = [];
  const base = iconsDir({ env });
  const name = wmClass(id);
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(base);
  } catch {
    /* no icon theme dir yet */
  }
  for (const d of dirs) {
    for (const ext of ['png', 'svg']) {
      const p = path.join(base, d, 'apps', `${name}.${ext}`);
      if (fs.existsSync(p)) out.push(p);
    }
  }
  for (const ext of ['png', 'svg']) {
    const p = path.join(dataDir({ env }), 'icons', `${name}.${ext}`);
    if (fs.existsSync(p)) out.push(p);
  }
  return out;
}

/** Write icon bytes to the right place, removing other sizes. */
export function placeIcon(env: Env, id: string, icon: IconBytes): PlacedIcon {
  const name = wmClass(id);
  let file: string;
  let iconValue = name;
  let description: string;
  if (icon.info.kind === 'svg') {
    file = path.join(iconsDir({ env }), 'scalable', 'apps', `${name}.svg`);
    description = 'SVG';
  } else {
    const { width = 0, height = 0 } = icon.info;
    description = `${width}×${height} PNG`;
    if (width === height && HICOLOR_SIZES.includes(width)) {
      file = path.join(iconsDir({ env }), `${width}x${width}`, 'apps', `${name}.png`);
    } else {
      file = path.join(dataDir({ env }), 'icons', `${name}.png`);
      iconValue = file;
    }
  }
  for (const old of existingIconFiles(env, id)) if (old !== file) fs.rmSync(old, { force: true });
  writeFileAtomic(file, icon.bytes, 0o644);
  return { iconValue, file, description };
}

export interface InstallResult {
  id: string;
  desktopFile: string;
  status: 'written' | 'unchanged';
  icon?: PlacedIcon & { from: string; fallback: boolean };
  warnings: string[];
}

export async function installApp(ctx: CliContext, app: AppSpec, opts: { offline?: boolean; force?: boolean } = {}): Promise<InstallResult> {
  const env = ctx.env;
  const desktopFile = path.join(applicationsDir({ env }), desktopFileName(app.id));
  const existing = readFileOr(desktopFile);
  if (existing !== undefined && desktopFileAppId(existing) !== app.id && !opts.force) {
    throw new CliError(`${desktopFile} exists and was not written by Vitrine; use --force to overwrite it.`);
  }
  const warnings: string[] = [];
  const { icon, warnings: iconWarnings, fallback } = await resolveIcon(ctx, app, opts);
  warnings.push(...iconWarnings);
  let placed: InstallResult['icon'];
  if (icon) placed = { ...placeIcon(env, app.id, icon), from: icon.from, fallback };
  else warnings.push('no icon installed');

  const launcher = launcherCommand(ctx);
  const program = launcher.argv[0]!;
  const text = desktopEntry({
    app,
    exec: [...launcher.argv, 'run', app.id],
    icon: placed?.iconValue ?? wmClass(app.id),
    ...(path.isAbsolute(program) ? { tryExec: program } : {}),
  });
  const status = existing === text ? 'unchanged' : 'written';
  if (status === 'written') writeFileAtomic(desktopFile, text, 0o644);
  return { id: app.id, desktopFile, status, ...(placed ? { icon: placed } : {}), warnings };
}

/** Refresh launcher caches; failures are ignored (the tools are optional). */
export async function refreshDesktopCaches(ctx: CliContext): Promise<void> {
  const tool = ctx.which('update-desktop-database');
  if (tool) await ctx.exec(tool, ['-q', applicationsDir({ env: ctx.env })], { timeoutMs: 10_000 });
  try {
    const now = new Date();
    fs.utimesSync(iconsDir({ env: ctx.env }), now, now); // nudges icon caches that watch the mtime
  } catch {
    /* no icons dir */
  }
}

export async function runInstall(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { all: { type: 'boolean' }, offline: { type: 'boolean' }, force: { type: 'boolean' } },
  });
  if (values.all && positionals.length > 0) throw new UsageError('give app ids or --all, not both');
  if (!values.all && positionals.length === 0) throw new UsageError('which apps? Give one or more ids, or --all');
  const { config } = loadConfig({ env: ctx.env });
  let apps: AppSpec[];
  try {
    apps = values.all ? Object.values(config.apps) : [...new Set(positionals)].map((id) => resolveApp(config, id));
  } catch (e) {
    throw new CliError((e as Error).message);
  }
  const s = makeStyle(ctx.stdout, ctx.env);
  const home = ctx.env.HOME;
  const launcher = launcherCommand(ctx);
  ctx.stdout.write(s.dim(`Exec: ${launcher.argv.join(' ')} run <id>  (${launcher.note})\n`));
  let failed = 0;
  for (const app of apps) {
    try {
      const r = await installApp(ctx, app, { offline: values.offline === true, force: values.force === true });
      const mark = r.warnings.length > 0 && r.icon?.fallback ? s.warn : s.ok;
      ctx.stdout.write(`${mark} ${s.bold(app.id)}  ${tildify(r.desktopFile, home)}${r.status === 'unchanged' ? s.dim(' (unchanged)') : ''}\n`);
      if (r.icon) {
        const from = r.icon.from.startsWith(ctx.root) ? path.relative(ctx.root, r.icon.from) : r.icon.from;
        ctx.stdout.write(s.dim(`    icon ${r.icon.description} from ${from}\n         → ${tildify(r.icon.file, home)}\n`));
      }
      for (const w of r.warnings) ctx.stdout.write(`    ${s.warn} ${w}\n`);
    } catch (e) {
      failed++;
      ctx.stdout.write(`${s.fail} ${s.bold(app.id)}  ${(e as Error).message}\n`);
    }
  }
  await refreshDesktopCaches(ctx);
  if (failed === 0 && apps.length > 0) {
    ctx.stdout.write(s.dim(`\nRun \`vitrine niri --write\` to add niri window rules for new apps.\n`));
  }
  return failed > 0 ? 1 : 0;
}

export interface UninstallResult {
  id: string;
  removed: string[];
  skipped: string[];
}

/** Remove an app's launcher (only if Vitrine wrote it) and icons. */
export function uninstallApp(env: Env, id: string): UninstallResult {
  const removed: string[] = [];
  const skipped: string[] = [];
  const desktopFile = path.join(applicationsDir({ env }), desktopFileName(id));
  const text = readFileOr(desktopFile);
  if (text !== undefined) {
    if (desktopFileAppId(text) === id) {
      fs.rmSync(desktopFile, { force: true });
      removed.push(desktopFile);
    } else {
      skipped.push(`${desktopFile} (not written by Vitrine)`);
    }
  }
  for (const f of existingIconFiles(env, id)) {
    fs.rmSync(f, { force: true });
    removed.push(f);
  }
  return { id, removed, skipped };
}

export async function runUninstall(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { purge: { type: 'boolean' }, yes: { type: 'boolean', short: 'y' } },
  });
  if (positionals.length === 0) throw new UsageError('which app? Give one or more ids');
  for (const id of positionals) if (!isValidAppId(id)) throw new UsageError(`"${id}" is not a valid app id`);
  const s = makeStyle(ctx.stdout, ctx.env);
  const home = ctx.env.HOME;
  let status = 0;
  for (const id of new Set(positionals)) {
    const r = uninstallApp(ctx.env, id);
    for (const f of r.removed) ctx.stdout.write(`${s.ok} removed ${tildify(f, home)}\n`);
    for (const f of r.skipped) ctx.stdout.write(`${s.warn} kept ${tildify(f, home)}\n`);
    if (r.removed.length === 0 && r.skipped.length === 0) ctx.stdout.write(s.dim(`${id}: no launcher or icons installed\n`));

    if (values.purge) {
      const dir = appDataDir(id, { env: ctx.env });
      if (!fs.existsSync(dir)) {
        ctx.stdout.write(s.dim(`${id}: no profile at ${tildify(dir, home)}\n`));
        continue;
      }
      if (await probeStatus(id, ctx.env, 500)) {
        ctx.stdout.write(`${s.fail} ${id} is running; quit it first (\`vitrine ctl ${id} quit\`)\n`);
        status = 1;
        continue;
      }
      let ok = values.yes === true;
      if (!ok) {
        if (!ctx.stdinIsTTY) {
          ctx.stdout.write(`${s.fail} not deleting ${tildify(dir, home)} without confirmation; add --yes\n`);
          status = 1;
          continue;
        }
        ok = await ctx.confirm(`Delete ${tildify(dir, home)} (sign-ins, cookies, cache for ${id})?`, false);
      }
      if (ok) {
        fs.rmSync(dir, { recursive: true, force: true });
        ctx.stdout.write(`${s.ok} removed ${tildify(dir, home)}\n`);
      } else {
        ctx.stdout.write(s.dim(`kept ${tildify(dir, home)}\n`));
      }
    }
  }
  await refreshDesktopCaches(ctx);
  return status;
}

/**
 * `vitrine install [<id>...] [--all]` and `vitrine uninstall <id>... [--purge]`.
 *
 * install writes `applicationsDir()/vitrine-<id>.desktop` (Exec = launcherCommand() + run <id>)
 * and the app icon, fetched from the site at install time (third-party logos are never
 * bundled):
 *   1. `icon` from the config: a URL (PNG, SVG or ICO), a file, or a bundled brand name ("lab");
 *   2. the site's manifest icons, then its <link rel=icon / apple-touch-icon>;
 *   3. the site's public favicon.ico (its <link rel=icon> .ico, then `favicon.ico` next to
 *      the start URL and at the origin), converted to PNG. Responses that are a sign-in
 *      page or HTML instead of an image are rejected;
 *   4. Vitrine's own icon, with a warning that says why (e.g. the page redirected to sign-in).
 * Square PNGs of a standard size go to `iconsDir()/<n>x<n>/apps/vitrine-<id>.png`, SVGs to
 * `scalable/apps/`, and anything else to `dataDir()/icons/` with an absolute Icon= path.
 * Electron can't load SVG, so when the best icon is an SVG a PNG is installed next to it
 * when the site has one (the tray, window and notifications use that; src/main/icons.ts).
 * Re-running is idempotent: files are rewritten in place and stale sizes removed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { isValidAppId, loadConfig, resolveApp } from '../../core/config';
import { desktopEntry, desktopFileAppId, desktopFileName, wmClass } from '../../core/desktop';
import { isIco, largestIcoPng } from '../../core/ico';
import { isAuthHost } from '../../core/links';
import {
  discoverIcons,
  downloadIcon,
  fetchResource,
  parseHtmlHead,
  sniffImage,
  type DownloadedIcon,
  type FetchOptions,
  type IconCandidate,
  type ImageInfo,
} from '../../core/manifest';
import { appDataDir, applicationsDir, dataDir, iconsDir, type Env } from '../../core/paths';
import type { AppSpec } from '../../core/types';
import { probeStatus } from '../control-client';
import { CliError, UsageError, type CliContext } from '../context';
import { readFileOr, writeFileAtomic } from '../fsutil';
import { launcherCommand } from '../launcher';
import { makeStyle, tildify } from '../style';
import { reportConfigWarnings } from './run';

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
  /** The PNG installed next to an SVG icon, for Electron (tray, window, notifications). */
  raster?: { file: string; description: string };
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
    if (info) return { bytes, info, from: file };
    const ico = isIco(bytes) ? largestIcoPng(bytes) : undefined;
    return ico ? { bytes: ico.png, info: { kind: 'png', width: ico.width, height: ico.height }, from: `${file} (ICO)` } : undefined;
  } catch {
    return undefined;
  }
}

function fromDownload(d: DownloadedIcon): IconBytes {
  return { bytes: d.bytes, info: d.info, from: d.url };
}

function hostOf(url: string | undefined): string | undefined {
  try {
    return url ? new URL(url).hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** The response landed on an identity provider's page instead of the app's (a sign-in redirect). */
function signInHost(requested: string, final: string, app: Pick<AppSpec, 'authDomains'>): string | undefined {
  const host = hostOf(final);
  return host && host !== hostOf(requested) && isAuthHost(host, app) ? host : undefined;
}

/**
 * Fetch one icon URL without credentials: PNG and SVG as they are, an ICO converted to PNG.
 * Sign-in redirects and HTML responses (a login or error page served with status 200) are
 * rejected with a message that says so.
 */
export async function fetchIconUrl(
  src: string,
  app: Pick<AppSpec, 'authDomains'>,
  net: FetchOptions,
  opts: { allowSvg?: boolean } = {},
): Promise<{ icon?: IconBytes; error?: string }> {
  let res;
  try {
    res = await fetchResource(src, { ...net, maxBytes: 2 * 1024 * 1024, accept: 'image/png,image/svg+xml,image/x-icon,image/*;q=0.8' });
  } catch (err) {
    return { error: `${src}: ${(err as Error).message}` };
  }
  const idp = signInHost(src, res.url, app);
  if (idp) return { error: `${src}: redirected to sign-in (${idp})` };
  const info = sniffImage(res.body);
  if (info && (info.kind === 'png' || opts.allowSvg !== false)) return { icon: { bytes: res.body, info, from: res.url } };
  if (isIco(res.body)) {
    const img = largestIcoPng(res.body);
    if (img) return { icon: { bytes: img.png, info: { kind: 'png', width: img.width, height: img.height }, from: `${res.url} (ICO)` } };
    return { error: `${src}: an ICO with no usable image` };
  }
  if (/html|xml/.test(res.contentType) && !info) return { error: `${src}: got a web page (${res.contentType.split(';')[0]}), not an image` };
  return { error: `${src}: not a PNG, SVG or ICO image` };
}

interface PageDiagnosis {
  /** Final URL after redirects, when the page could be fetched. */
  finalUrl?: string;
  /** The identity provider the page redirected to. */
  signIn?: string;
  /** Set when the page was not HTML. */
  contentType?: string;
  error?: string;
  /** The page's .ico icon links. */
  icoLinks: string[];
}

/** Why the page gave no icon, plus its .ico links (one unauthenticated GET). */
async function diagnosePage(app: AppSpec, net: FetchOptions): Promise<PageDiagnosis> {
  try {
    const page = await fetchResource(app.url, { ...net, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' });
    const idp = signInHost(app.url, page.url, app);
    if (idp) return { finalUrl: page.url, signIn: idp, icoLinks: [] };
    if (page.contentType !== '' && !/html|xml/.test(page.contentType)) return { finalUrl: page.url, contentType: page.contentType.split(';')[0]!, icoLinks: [] };
    const head = parseHtmlHead(new TextDecoder('utf-8', { fatal: false }).decode(page.body), page.url);
    const icoLinks = head.icons.filter((c) => c.type === 'image/x-icon' || c.type === 'image/vnd.microsoft.icon').map((c) => c.src);
    return { finalUrl: page.url, icoLinks };
  } catch (err) {
    return { error: (err as Error).message, icoLinks: [] };
  }
}

/** The public favicon locations to try for an app, best first. */
export function faviconUrls(appUrl: string, finalUrl: string | undefined, icoLinks: readonly string[]): string[] {
  const out: string[] = [];
  const add = (u: string | undefined) => {
    if (u && /^https?:/i.test(u) && !out.includes(u)) out.push(u);
  };
  for (const l of icoLinks) add(l);
  for (const base of [finalUrl, appUrl]) {
    if (!base) continue;
    try {
      add(new URL('favicon.ico', base).href); // next to the start page: /mail/favicon.ico
      add(new URL('/favicon.ico', base).href);
    } catch {
      /* not a URL */
    }
  }
  return out.slice(0, 5);
}

function isPngCandidate(c: IconCandidate): boolean {
  return c.type === 'image/png' || (c.type === undefined && /\.png(\?|$)/i.test(c.src));
}

export interface ResolvedIcon {
  icon?: IconBytes;
  /** A PNG for Electron when `icon` is an SVG. */
  raster?: IconBytes;
  warnings: string[];
  fallback: boolean;
}

const SVG_ONLY_WARNING =
  'only an SVG icon was found: launchers use it, but the tray, window and notifications show the Vitrine icon ' +
  '(Electron cannot load SVG); set `icon = "<PNG URL or path>"` for this app to choose a PNG';

/** Find icon bytes for an app (see the module comment for the order). */
export async function resolveIcon(ctx: CliContext, app: AppSpec, opts: { offline?: boolean } = {}): Promise<ResolvedIcon> {
  const warnings: string[] = [];
  const net: FetchOptions = { fetch: ctx.fetch, timeoutMs: 10_000 };
  const configured = app.icon?.trim();
  if (configured) {
    let icon: IconBytes | undefined;
    if (/^data:/i.test(configured)) {
      const r = await downloadIcon([configured], net);
      if (r.icon) icon = fromDownload(r.icon);
      else warnings.push(`configured icon ${configured.slice(0, 40)}… failed: ${r.errors.join('; ')}`);
    } else if (/^https?:/i.test(configured)) {
      if (!opts.offline) {
        const r = await fetchIconUrl(configured, app, net);
        if (r.icon) icon = r.icon;
        else warnings.push(`configured icon failed: ${r.error}`);
      }
    } else if (path.isAbsolute(configured)) {
      icon = readIconFile(configured);
      if (!icon) warnings.push(`configured icon ${configured} is missing or not a PNG, SVG or ICO`);
    } else {
      const asset = brandAsset(ctx.root, configured);
      icon = asset ? readIconFile(asset) : undefined;
      if (!icon) warnings.push(`configured icon "${configured}" is not a URL, an absolute path or a bundled icon name`);
    }
    if (icon) {
      if (icon.info.kind === 'svg') warnings.push(SVG_ONLY_WARNING);
      return { icon, warnings, fallback: false };
    }
  }

  let why: string | undefined;
  if (!opts.offline && /^https?:/i.test(app.url)) {
    const candidates = await discoverIcons(app.url, net);
    const errors: string[] = [];
    let picked: IconBytes | undefined;
    if (candidates.length > 0) {
      const r = await downloadIcon(candidates, net);
      errors.push(...r.errors);
      if (r.icon) picked = fromDownload(r.icon);
    }
    if (picked?.info.kind === 'png') return { icon: picked, warnings, fallback: false };

    // An SVG (Electron needs a PNG next to it) or nothing: look for a raster icon.
    let raster: IconBytes | undefined;
    if (picked) {
      const pngs = candidates.filter((c) => isPngCandidate(c) && c.src !== picked!.from);
      if (pngs.length > 0) {
        const r = await downloadIcon(pngs, { ...net, limit: 3 });
        if (r.icon?.info.kind === 'png') raster = fromDownload(r.icon);
      }
    }
    let diag: PageDiagnosis | undefined;
    if (!raster) {
      diag = await diagnosePage(app, net);
      const favErrors: string[] = [];
      for (const url of faviconUrls(app.url, diag.signIn ? undefined : diag.finalUrl, diag.icoLinks)) {
        const r = await fetchIconUrl(url, app, net, { allowSvg: false });
        if (r.icon) {
          raster = r.icon;
          break;
        }
        if (r.error) favErrors.push(r.error);
      }
      errors.push(...favErrors);
    }
    if (picked) {
      if (!raster) warnings.push(SVG_ONLY_WARNING);
      return { icon: picked, ...(raster ? { raster } : {}), warnings, fallback: false };
    }
    if (raster) return { icon: raster, warnings, fallback: false };

    if (diag?.signIn) why = `${app.url} redirects to sign-in (${diag.signIn}) and no public favicon was found`;
    else if (diag?.error) why = `could not fetch ${app.url}: ${diag.error}`;
    else if (diag?.contentType) why = `${app.url} is ${diag.contentType}, not a web page`;
    else if (candidates.length > 0) why = `no icon could be downloaded (${errors.slice(0, 4).join('; ')})`;
    else why = `no PNG, SVG or ICO icon found at ${app.url}`;
  }
  const own = brandAsset(ctx.root, 'icon');
  const icon = own ? readIconFile(own) : undefined;
  if (icon) warnings.push(`${why ? `${why}; ` : ''}using the Vitrine icon; set \`icon = "<url or path>"\` for this app to choose one`);
  else if (why) warnings.push(why);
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

/** Where an icon goes: [file, Icon= value, description]. */
export function iconTarget(env: Env, id: string, info: ImageInfo): { file: string; iconValue: string; description: string } {
  const name = wmClass(id);
  if (info.kind === 'svg') return { file: path.join(iconsDir({ env }), 'scalable', 'apps', `${name}.svg`), iconValue: name, description: 'SVG' };
  const { width = 0, height = 0 } = info;
  const description = `${width}×${height} PNG`;
  if (width === height && HICOLOR_SIZES.includes(width)) {
    return { file: path.join(iconsDir({ env }), `${width}x${width}`, 'apps', `${name}.png`), iconValue: name, description };
  }
  const file = path.join(dataDir({ env }), 'icons', `${name}.png`);
  return { file, iconValue: file, description };
}

/** Write icon bytes (and a PNG companion for an SVG) to the right places, removing other sizes. */
export function placeIcon(env: Env, id: string, icon: IconBytes, raster?: IconBytes): PlacedIcon {
  const main = iconTarget(env, id, icon.info);
  const extra = raster && icon.info.kind === 'svg' && raster.info.kind === 'png' ? iconTarget(env, id, raster.info) : undefined;
  // An odd-size PNG next to an SVG keeps the theme name for Icon=: the SVG serves launchers.
  for (const old of existingIconFiles(env, id)) if (old !== main.file && old !== extra?.file) fs.rmSync(old, { force: true });
  writeFileAtomic(main.file, icon.bytes, 0o644);
  if (extra) writeFileAtomic(extra.file, raster!.bytes, 0o644);
  return {
    iconValue: main.iconValue,
    file: main.file,
    description: main.description,
    ...(extra ? { raster: { file: extra.file, description: extra.description } } : {}),
  };
}

export interface InstallResult {
  id: string;
  desktopFile: string;
  status: 'written' | 'unchanged';
  icon?: PlacedIcon & { from: string; fallback: boolean; rasterFrom?: string };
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
  const { icon, raster, warnings: iconWarnings, fallback } = await resolveIcon(ctx, app, opts);
  warnings.push(...iconWarnings);
  let placed: InstallResult['icon'];
  if (icon) placed = { ...placeIcon(env, app.id, icon, raster), from: icon.from, fallback, ...(raster ? { rasterFrom: raster.from } : {}) };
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
  const { config, warnings: configWarnings } = loadConfig({ env: ctx.env });
  let apps: AppSpec[];
  try {
    apps = values.all ? Object.values(config.apps) : [...new Set(positionals)].map((id) => resolveApp(config, id));
  } catch (e) {
    throw new CliError((e as Error).message);
  }
  reportConfigWarnings(ctx, configWarnings);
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
        const rel = (f: string) => (f.startsWith(ctx.root) ? path.relative(ctx.root, f) : f);
        ctx.stdout.write(s.dim(`    icon ${r.icon.description} from ${rel(r.icon.from)}\n         → ${tildify(r.icon.file, home)}\n`));
        if (r.icon.raster && r.icon.rasterFrom) {
          ctx.stdout.write(
            s.dim(`    + ${r.icon.raster.description} from ${rel(r.icon.rasterFrom)} (for the tray and window)\n         → ${tildify(r.icon.raster.file, home)}\n`),
          );
        }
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

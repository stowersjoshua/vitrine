/**
 * Where an app's icon lives on disk, for the window, tray and notifications.
 *
 * Electron's nativeImage loads PNG and JPEG only (no SVG on Linux), so this looks for PNGs:
 *
 *  1. Every PNG `vitrine install` can write (placeIcon in src/cli/commands/install.ts):
 *     iconsDir()/<N>x<N>/apps/vitrine-<id>.png for any N (also `<N>x<N>@<scale>` and a bare
 *     `<N>/apps/`), and dataDir()/icons/vitrine-<id>.png for odd sizes (size read from the
 *     PNG header). The smallest one at least as large as the size wanted wins, else the
 *     largest.
 *  2. `app.icon` when it is a local PNG/JPEG path (`~` expanded).
 *  3. A bundled brand icon when `app.icon` names one (the Theme Lab uses `icon = "lab"`).
 *  4. Vitrine's own icon. An app whose only installed icon is an SVG
 *     (scalable/apps/vitrine-<id>.svg) ends up here too; {@link svgOnlyIcon} reports it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppSpec } from '../core/types';
import { wmClass } from '../core/desktop';
import { dataDir, expandHome, iconsDir, type PathOptions } from '../core/paths';
import { assetPath } from './protocol';

/** Size wanted for window and notification icons. */
export const WINDOW_ICON_SIZE = 256;
/** Size wanted for the tray (drawn at 44 px; a little larger scales down cleanly). */
export const TRAY_ICON_SIZE = 64;

export interface IconFile {
  path: string;
  /** Side in pixels (hicolor directory size × scale, or the PNG header's). */
  size: number;
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** The side of a square PNG from its IHDR (0 when it isn't a readable, square PNG). */
export function pngSide(file: string): number {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(24);
    if (fs.readSync(fd, b, 0, 24, 0) < 24) return 0;
    if (b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a || b.toString('latin1', 12, 16) !== 'IHDR') return 0;
    const w = b.readUInt32BE(16);
    const h = b.readUInt32BE(20);
    return w === h ? w : 0;
  } catch {
    return 0;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** hicolor size directory → pixel size: "192x192" → 192, "48x48@2" → 96, "64" → 64; else 0. */
export function hicolorDirSize(dir: string): number {
  const m = /^(\d{1,4})(?:x(\d{1,4}))?(?:@(\d))?$/.exec(dir);
  if (!m) return 0;
  const w = Number(m[1]);
  if (m[2] !== undefined && Number(m[2]) !== w) return 0;
  return w * (m[3] !== undefined ? Number(m[3]) : 1);
}

/** Every installed PNG icon of an app, in no particular order. */
export function installedAppIcons(id: string, o?: PathOptions): IconFile[] {
  const name = `${wmClass(id)}.png`;
  const base = iconsDir(o);
  const out: IconFile[] = [];
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(base);
  } catch {
    /* no icon theme dir yet */
  }
  for (const d of dirs) {
    const size = hicolorDirSize(d);
    if (size === 0) continue;
    const p = path.join(base, d, 'apps', name);
    if (isFile(p)) out.push({ path: p, size });
  }
  const odd = path.join(dataDir(o), 'icons', name);
  const side = pngSide(odd);
  if (side > 0) out.push({ path: odd, size: side });
  return out;
}

/** The smallest icon at least `want` pixels wide, else the largest. */
export function pickIconFile(files: readonly IconFile[], want: number): IconFile | undefined {
  let best: IconFile | undefined;
  for (const f of files) {
    if (!best) best = f;
    else if (best.size < want) best = f.size > best.size ? f : best;
    else if (f.size >= want && f.size < best.size) best = f;
  }
  return best;
}

/** The SVG `vitrine install` wrote, when it is the app's only installed icon (Electron can't load it). */
export function svgOnlyIcon(spec: Pick<AppSpec, 'id'>, o?: PathOptions): string | undefined {
  const svg = path.join(iconsDir(o), 'scalable', 'apps', `${wmClass(spec.id)}.svg`);
  return isFile(svg) && installedAppIcons(spec.id, o).length === 0 ? svg : undefined;
}

export interface FindIconOptions extends PathOptions {
  /** Pixel size wanted. Default {@link WINDOW_ICON_SIZE}. */
  size?: number;
}

/** The best app-specific icon Electron can load, or undefined when the app has none installed or configured. */
export function findAppIcon(spec: Pick<AppSpec, 'id' | 'icon'>, opts: FindIconOptions = {}): string | undefined {
  const installed = pickIconFile(installedAppIcons(spec.id, opts), opts.size ?? WINDOW_ICON_SIZE);
  if (installed) return installed.path;
  const icon = spec.icon?.trim();
  if (icon) {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(icon) || icon.startsWith('file:')) {
      try {
        const local = icon.startsWith('file:') ? decodeURIComponent(new URL(icon).pathname) : path.resolve(expandHome(icon, opts));
        if (/\.(png|jpe?g)$/i.test(local) && isFile(local)) return local;
      } catch {
        /* malformed file: URL */
      }
    }
    if (/^[a-z0-9-]+$/.test(icon)) {
      for (const s of [256, 128]) {
        const p = assetPath('brand', `png/${icon}-${s}.png`);
        if (isFile(p)) return p;
      }
    }
  }
  return undefined;
}

/** Icon for windows and notifications: the app's, else Vitrine's. */
export function windowIconPath(spec: Pick<AppSpec, 'id' | 'icon'>): string {
  return findAppIcon(spec, { size: WINDOW_ICON_SIZE }) ?? assetPath('brand', 'png/icon-256.png');
}

/** Icon for the tray: the app's, else Vitrine's tray glyph. */
export function trayIconPath(spec: Pick<AppSpec, 'id' | 'icon'>): string {
  return findAppIcon(spec, { size: TRAY_ICON_SIZE }) ?? assetPath('brand', 'png/tray-44.png');
}

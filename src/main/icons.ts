/**
 * Where an app's icon lives on disk, for the window, tray and notifications.
 *
 *  1. The icon `vitrine install` put in the hicolor theme: iconsDir()/<N>x<N>/apps/vitrine-<id>.png
 *     (also accepts a bare `<N>/apps/` directory), largest first.
 *  2. `app.icon` when it is a local PNG/JPEG path (`~` expanded).
 *  3. A bundled brand icon when `app.icon` names one (the Theme Lab uses `icon = "lab"`).
 *  4. Vitrine's own icon.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppSpec } from '../core/types';
import { wmClass } from '../core/desktop';
import { expandHome, iconsDir } from '../core/paths';
import { assetPath } from './protocol';

const SIZES = [256, 128, 64, 48, 32] as const;

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** The best app-specific icon, or undefined when the app has none installed or configured. */
export function findAppIcon(spec: Pick<AppSpec, 'id' | 'icon'>): string | undefined {
  const name = `${wmClass(spec.id)}.png`;
  const base = iconsDir();
  for (const s of SIZES) {
    for (const dir of [`${s}x${s}`, String(s)]) {
      const p = path.join(base, dir, 'apps', name);
      if (isFile(p)) return p;
    }
  }
  const icon = spec.icon?.trim();
  if (icon) {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(icon) || icon.startsWith('file:')) {
      try {
        const local = icon.startsWith('file:') ? decodeURIComponent(new URL(icon).pathname) : path.resolve(expandHome(icon));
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
  return findAppIcon(spec) ?? assetPath('brand', 'png/icon-256.png');
}

/** Icon for the tray: the app's, else Vitrine's tray glyph. */
export function trayIconPath(spec: Pick<AppSpec, 'id' | 'icon'>): string {
  return findAppIcon(spec) ?? assetPath('brand', 'png/tray-44.png');
}

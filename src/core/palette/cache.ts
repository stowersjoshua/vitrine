/**
 * The last palette a running app resolved, cached at `cacheDir()/last-palette.json`, so the
 * next start can theme its very first paint at once while the real source (a slow portal, say)
 * is still being read. The entry is keyed by the theme settings that choose the palette; a
 * cache written for other settings, or anything unreadable or incomplete, is ignored.
 *
 * Shared by every app process: writes are atomic (temp file + rename) and best effort.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { cacheDir, type PathOptions } from '../paths';
import type { Palette, ThemeSettings } from '../types';
import { isCompletePalette } from './roles';

const VERSION = 1;

export function paletteCacheFile(o?: PathOptions): string {
  return path.join(cacheDir(o), 'last-palette.json');
}

/** The settings that decide which palette loads (not opacity, radius, fonts or watch). */
export function paletteCacheKey(settings: Pick<ThemeSettings, 'source' | 'file' | 'scheme' | 'fallback'>): string {
  return JSON.stringify([settings.source, settings.file ?? null, settings.scheme, settings.fallback]);
}

/** The cached palette for these settings, or undefined. Never throws. */
export function readCachedPalette(settings: ThemeSettings, o?: PathOptions): Palette | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(paletteCacheFile(o), 'utf8')) as { version?: unknown; key?: unknown; palette?: unknown };
    if (raw.version !== VERSION || raw.key !== paletteCacheKey(settings)) return undefined;
    const p = raw.palette as Palette | undefined;
    return p && typeof p === 'object' && isCompletePalette(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

/** Remember `palette` for these settings. Returns false when nothing was written. Never throws. */
export function writeCachedPalette(settings: ThemeSettings, palette: Palette, o?: PathOptions): boolean {
  const file = paletteCacheFile(o);
  const text = `${JSON.stringify({ version: VERSION, key: paletteCacheKey(settings), palette })}\n`;
  try {
    if (fs.readFileSync(file, 'utf8') === text) return false;
  } catch {
    /* no cache yet */
  }
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    return false;
  }
}

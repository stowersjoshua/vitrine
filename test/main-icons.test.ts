/**
 * The window/tray/notification icon lookup (src/main/icons.ts) must find every PNG that
 * `vitrine install` can write (placeIcon in src/cli/commands/install.ts).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ protocol: {} }));

import { HICOLOR_SIZES, placeIcon, type IconBytes } from '../src/cli/commands/install';
import { findAppIcon, hicolorDirSize, installedAppIcons, pickIconFile, svgOnlyIcon, trayIconPath, windowIconPath } from '../src/main/icons';

function png(w: number, h = w): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
}

const pngIcon = (w: number, h = w): IconBytes => ({ bytes: png(w, h), info: { kind: 'png', width: w, height: h }, from: 'test' });
const svgIcon: IconBytes = { bytes: new TextEncoder().encode('<svg/>'), info: { kind: 'svg' }, from: 'test' };

let tmp: string;
let env: Record<string, string>;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-icons-'));
  env = { HOME: tmp, VITRINE_HOME: path.join(tmp, 'vh') };
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('findAppIcon', () => {
  it('finds the PNG placeIcon writes for every hicolor size and for odd sizes', () => {
    for (const size of [...HICOLOR_SIZES, 180, 300]) {
      const placed = placeIcon(env, 'excalidraw', pngIcon(size));
      expect(findAppIcon({ id: 'excalidraw' }, { env }), `${size}px`).toBe(placed.file);
      expect(installedAppIcons('excalidraw', { env }), `${size}px`).toEqual([{ path: placed.file, size }]);
    }
  });

  it('finds the 192 px icon a typical PWA manifest installs (the first-run case)', () => {
    placeIcon(env, 'google-messages', pngIcon(192));
    expect(findAppIcon({ id: 'google-messages' }, { env })).toBe(path.join(tmp, 'vh/icons/hicolor/192x192/apps/vitrine-google-messages.png'));
  });

  it('finds the PNG installed next to an SVG, and reports an SVG-only install', () => {
    const both = placeIcon(env, 'notion', svgIcon, pngIcon(180));
    expect(both.raster?.file).toBe(path.join(tmp, 'vh/data/icons/vitrine-notion.png'));
    expect(fs.existsSync(both.file)).toBe(true);
    expect(findAppIcon({ id: 'notion' }, { env })).toBe(both.raster!.file);
    expect(svgOnlyIcon({ id: 'notion' }, { env })).toBeUndefined();

    placeIcon(env, 'notion', svgIcon); // re-install: SVG only, the stale PNG goes
    expect(findAppIcon({ id: 'notion' }, { env })).toBeUndefined();
    expect(svgOnlyIcon({ id: 'notion' }, { env })).toBe(path.join(tmp, 'vh/icons/hicolor/scalable/apps/vitrine-notion.svg'));
  });

  it('picks the smallest icon at least as large as wanted, else the largest', () => {
    const files = [16, 48, 192, 512].map((size) => ({ path: `p${size}`, size }));
    expect(pickIconFile(files, 256)?.size).toBe(512);
    expect(pickIconFile(files, 44)?.size).toBe(48);
    expect(pickIconFile(files, 1024)?.size).toBe(512);
    expect(pickIconFile([], 64)).toBeUndefined();
    for (const size of [16, 48, 192, 512]) {
      const dir = path.join(tmp, 'vh/icons/hicolor', `${size}x${size}`, 'apps');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'vitrine-x.png'), png(size));
    }
    expect(findAppIcon({ id: 'x' }, { env, size: 64 })).toMatch(/192x192/);
    expect(findAppIcon({ id: 'x' }, { env })).toMatch(/512x512/);
  });

  it('reads hicolor directory names', () => {
    expect(hicolorDirSize('192x192')).toBe(192);
    expect(hicolorDirSize('48x48@2')).toBe(96);
    expect(hicolorDirSize('64')).toBe(64);
    expect(hicolorDirSize('48x32')).toBe(0);
    expect(hicolorDirSize('scalable')).toBe(0);
    expect(hicolorDirSize('symbolic')).toBe(0);
  });

  it('falls back to a configured local PNG, then to Vitrine icons', () => {
    const own = path.join(tmp, 'logo.png');
    fs.writeFileSync(own, png(64));
    expect(findAppIcon({ id: 'y', icon: own }, { env })).toBe(own);
    expect(findAppIcon({ id: 'y', icon: path.join(tmp, 'logo.svg') }, { env })).toBeUndefined();
    const prev = process.env.VITRINE_HOME;
    process.env.VITRINE_HOME = env.VITRINE_HOME;
    try {
      expect(windowIconPath({ id: 'nothing-installed' })).toMatch(/assets[/\\]brand[/\\]png[/\\]icon-256\.png$/);
      expect(trayIconPath({ id: 'nothing-installed' })).toMatch(/tray-44\.png$/);
    } finally {
      if (prev === undefined) delete process.env.VITRINE_HOME;
      else process.env.VITRINE_HOME = prev;
    }
  });
});

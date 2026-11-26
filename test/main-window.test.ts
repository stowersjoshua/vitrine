/**
 * Main-process pieces of the first-run fixes that don't need a real Electron:
 * the console-message log line (security review I1), hide-on-close only with a tray host
 * (first-run #7), the StatusNotifier host query, and themed first paint (first-run #6).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  listeners: new Map<string, (...a: unknown[]) => unknown>(),
}));

vi.mock('electron', () => {
  const noop = () => undefined;
  return {
    app: { getVersion: () => '0.0.0', on: noop },
    BrowserWindow: class {},
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu: noop },
    MenuItem: class {},
    Tray: class {},
    Notification: class {},
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    nativeTheme: { themeSource: 'system' },
    ipcMain: {
      handle: (ch: string, fn: (...a: unknown[]) => unknown) => ipc.handlers.set(ch, fn),
      on: (ch: string, fn: (...a: unknown[]) => unknown) => ipc.listeners.set(ch, fn),
      removeHandler: noop,
    },
    protocol: { registerSchemesAsPrivileged: noop },
    session: {},
    shell: { openExternal: async () => undefined },
    clipboard: { writeText: noop },
    dialog: {},
    webContents: { fromId: () => null },
    desktopCapturer: { getSources: async () => [] },
    systemPreferences: {},
  };
});

import { consoleLogLine, isVitrinePage, shouldHideOnClose } from '../src/main/window';
import { parseNameHasOwner, statusNotifierHostPresent } from '../src/main/tray';
import { CSS_CHANNELS, CSS_PAINT_GRACE_MS, Theming } from '../src/main/theming';
import { parseConfig, resolveApp } from '../src/core/config';
import { BUILTIN_PALETTES } from '../src/core/palette';
import { writeCachedPalette } from '../src/core/palette/cache';
import type { AppContext } from '../src/main/context';

describe('console messages in the log (security review I1)', () => {
  it('logs errors only from frames that really are vitrine:// pages', () => {
    const err = { level: 'error', message: 'boom', sourceId: 'vitrine://lab/app.js', lineNumber: 3 };
    expect(consoleLogLine(err, 'vitrine://lab/index.html')).toBe('page error (vitrine://lab/app.js:3): boom');
    // A remote page can claim any sourceId with //# sourceURL=vitrine://x: the frame URL decides.
    expect(consoleLogLine(err, 'https://evil.example/')).toBeUndefined();
    expect(consoleLogLine(err, undefined)).toBeUndefined();
    expect(consoleLogLine({ ...err, level: 'warning' }, 'vitrine://lab/')).toBeUndefined();
    expect(isVitrinePage('VITRINE://app/about.html')).toBe(true);
  });

  it('cannot forge log lines: newlines and control characters are escaped, text is clipped', () => {
    const line = consoleLogLine(
      { level: 'error', message: `x\n2026-11-26T00:00:00.000Z ERROR [outlook] forged\u001b[2K${'y'.repeat(400)}`, sourceId: 'vitrine://lab/a.js\r\nZ' },
      'vitrine://lab/',
    )!;
    expect(line).not.toMatch(/[\n\r\u001b]/);
    expect(line).toContain('x\\n2026-11-26');
    expect(line).toContain('\\u001b[2K');
    expect(line.length).toBeLessThan(500);
  });
});

describe('keep-alive close (first-run #7)', () => {
  const ctx = (over: { keepAlive?: boolean; hasTray?: boolean; quitting?: boolean }) => ({
    quitting: over.quitting ?? false,
    hasTray: over.hasTray ?? false,
    spec: { keepAlive: over.keepAlive ?? true },
  });
  it('hides only with keep-alive and a tray host', () => {
    expect(shouldHideOnClose(ctx({ hasTray: true }))).toBe(true);
    expect(shouldHideOnClose(ctx({ hasTray: false }))).toBe(false); // no bar tray: close quits
    expect(shouldHideOnClose(ctx({ hasTray: true, keepAlive: false }))).toBe(false);
    expect(shouldHideOnClose(ctx({ hasTray: true, quitting: true }))).toBe(false);
  });

  it('asks D-Bus whether a StatusNotifier host exists, through whichever tool is installed', async () => {
    expect(parseNameHasOwner('b true\n')).toBe(true);
    expect(parseNameHasOwner('(false,)\n')).toBe(false);
    expect(parseNameHasOwner('method return time=1\n   boolean true\n')).toBe(true);
    expect(parseNameHasOwner('')).toBeUndefined();
    const enoent = () => Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    const tried: string[] = [];
    const viaGdbus = async (cmd: string) => {
      tried.push(cmd);
      return cmd === 'gdbus' ? { stdout: '(false,)\n', code: 0 } : enoent();
    };
    expect(await statusNotifierHostPresent(viaGdbus)).toBe(false);
    expect(tried).toEqual(['busctl', 'gdbus']);
    expect(await statusNotifierHostPresent(async () => ({ stdout: 'b true\n', code: 0 }))).toBe(true);
    expect(await statusNotifierHostPresent(enoent)).toBeUndefined();
  });
});

describe('themed first paint (first-run #6)', () => {
  let tmp: string;
  const prev = process.env.VITRINE_HOME;
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-theming-'));
    process.env.VITRINE_HOME = tmp;
  });
  afterAll(() => {
    if (prev === undefined) delete process.env.VITRINE_HOME;
    else process.env.VITRINE_HOME = prev;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function fakeCtx(theme: string) {
    const { config } = parseConfig(`[theme]\n${theme}\n`, { env: { VITRINE_HOME: tmp }, path: path.join(tmp, 'config', 'config.toml') });
    const wc = { id: 1 };
    const win = { isDestroyed: () => false, webContents: wc };
    const log = { debug() {}, info() {}, warn() {}, error() {}, once() {}, file: undefined, debugEnabled: false };
    const ctx = Object.assign(new EventEmitter(), {
      id: 'lab',
      spec: resolveApp(config, 'lab'),
      config,
      log,
      aboutWin: null,
      liveWindow: () => win,
      changed: () => undefined,
    }) as unknown as AppContext;
    return { ctx, wc };
  }

  const event = (wc: object) => ({ sender: wc, senderFrame: { parent: null } });

  it('serves the cached palette\'s CSS at once while a hanging source loads, then signals the window', async () => {
    // source = "file" pointing at a FIFO nobody writes: reading it hangs, like a stuck portal.
    const fifo = path.join(tmp, 'palette.fifo');
    try {
      execFileSync('mkfifo', [fifo]);
    } catch {
      return; // no mkfifo here
    }
    const theme = `source = "file"\nfile = "${fifo}"\nfallback = "vitrine-dusk"`;
    const { ctx, wc } = fakeCtx(theme);
    const dawn = BUILTIN_PALETTES['vitrine-dawn']!;
    writeCachedPalette(ctx.config.theme, dawn, { env: { VITRINE_HOME: tmp } });
    const theming = new Theming(ctx);
    try {
      expect(theming.paletteSource).toBe(`${dawn.source} (still loading)`);
      theming.install();
      const handler = ipc.handlers.get(CSS_CHANNELS.get)!;
      const t0 = Date.now();
      const payload = (await handler(event(wc))) as { css: string; version: number };
      expect(Date.now() - t0).toBeLessThan(1000); // FIRST_CSS_WAIT_MS, not the source's hang
      expect(payload.version).toBeGreaterThan(0);
      expect(payload.css.toLowerCase()).toContain(dawn.surface.toLowerCase());
      const how = await Promise.race([theming.firstCss, new Promise((r) => setTimeout(() => r('timeout'), CSS_PAINT_GRACE_MS + 500))]);
      expect(how).toBe('served');
    } finally {
      theming.dispose();
      fs.closeSync(fs.openSync(fifo, 'w')); // EOF for the blocked reader
    }
  });

  it('without a cache, the stand-in is the built-in fallback (never empty CSS)', async () => {
    const { ctx, wc } = fakeCtx('source = "builtin"\nfallback = "vitrine-dusk"');
    fs.rmSync(path.join(tmp, 'cache'), { recursive: true, force: true });
    const theming = new Theming(ctx);
    theming.install();
    const payload = (await ipc.handlers.get(CSS_CHANNELS.get)!(event(wc))) as { css: string };
    expect(payload.css.toLowerCase()).toContain(BUILTIN_PALETTES['vitrine-dusk']!.surface.toLowerCase());
    await theming.ready;
    // A good load is cached for the next start.
    expect(fs.existsSync(path.join(tmp, 'cache', 'last-palette.json'))).toBe(true);
    theming.dispose();
  });

  it('resolves firstCss on the preload\'s ack', async () => {
    const { ctx, wc } = fakeCtx('source = "builtin"');
    const theming = new Theming(ctx);
    theming.install();
    ipc.listeners.get(CSS_CHANNELS.applied)!(event(wc));
    expect(await theming.firstCss).toBe('applied');
    // Another sender (a frame of some other webContents) is ignored.
    const other = new Theming(ctx);
    other.install();
    ipc.listeners.get(CSS_CHANNELS.applied)!(event({ id: 2 }));
    const r = await Promise.race([other.firstCss, new Promise((res) => setTimeout(() => res('pending'), 50))]);
    expect(r).toBe('pending');
    theming.dispose();
    other.dispose();
  });
});

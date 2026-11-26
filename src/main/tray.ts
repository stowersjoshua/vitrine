/**
 * StatusNotifierItem tray icon (Waybar's tray module on niri) with the unread count drawn
 * into the icon itself: `app.setBadgeCount` only reaches LauncherEntry docks (KDE,
 * Dash-to-Dock), never Waybar (research §13). It is still called, since it's harmless.
 *
 * A click focuses through niri IPC (a tray click's xdg-activation token is stale on niri,
 * research §7). Menus are rebuilt and re-set on every state change (research §14: after
 * mutating items, call setContextMenu again).
 *
 * `new Tray()` succeeds on Linux even when nothing shows tray icons (no Waybar `tray` module,
 * so no org.kde.StatusNotifierWatcher on the session bus). {@link TrayController.watchHost}
 * asks the bus whether a host is there, at start-up and every {@link HOST_POLL_MS} after (a bar
 * started after the app, as at login, is picked up), and main.ts keeps `ctx.hasTray` in step:
 * keep-alive windows hide on close only while it is true (window.ts).
 *
 * Electron can't load SVG: an app whose only installed icon is an SVG gets Vitrine's tray
 * glyph, and the log says so once.
 */
import { execFile } from 'node:child_process';
import { Menu, nativeImage, Tray, type NativeImage } from 'electron';
import { drawBadge, DEFAULT_BADGE_COLOR } from '../core/badge';
import type { AppContext, ContextEvent } from './context';
import { assetPath } from './protocol';
import { svgOnlyIcon, trayIconPath } from './icons';

const SIZE = 44;

/** How often the StatusNotifier host check is repeated, ms. */
export const HOST_POLL_MS = 30_000;

const WATCHER = 'org.kde.StatusNotifierWatcher';

type Exec = (cmd: string, args: string[]) => Promise<{ stdout: string; code: number }>;

function defaultExec(cmd: string, args: string[]): Promise<{ stdout: string; code: number }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 1500, encoding: 'utf8', windowsHide: true }, (err, stdout) => {
      if (err && typeof (err as NodeJS.ErrnoException).code === 'string') reject(err);
      else resolve({ stdout: String(stdout ?? ''), code: err ? 1 : 0 });
    });
  });
}

/** `NameHasOwner` answers from busctl ("b true"), gdbus ("(true,)") or dbus-send ("boolean true"). */
export function parseNameHasOwner(stdout: string): boolean | undefined {
  if (/\btrue\b/.test(stdout)) return true;
  if (/\bfalse\b/.test(stdout)) return false;
  return undefined;
}

/**
 * Is a StatusNotifier host (the watcher) on the session bus? Asked through busctl, gdbus or
 * dbus-send, whichever exists; undefined when none could answer. Never throws.
 */
export async function statusNotifierHostPresent(exec: Exec = defaultExec): Promise<boolean | undefined> {
  const calls: [string, string[]][] = [
    ['busctl', ['--user', 'call', 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner', 's', WATCHER]],
    ['gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.NameHasOwner', WATCHER]],
    ['dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus.NameHasOwner', `string:${WATCHER}`]],
  ];
  for (const [cmd, args] of calls) {
    try {
      const r = await exec(cmd, args);
      if (r.code !== 0) continue;
      const v = parseNameHasOwner(r.stdout);
      if (v !== undefined) return v;
    } catch {
      /* tool missing: try the next */
    }
  }
  return undefined;
}

export interface TrayActions {
  focus(): void;
  reload(): void;
  openInBrowser(): void;
  about(): void;
  quit(): void;
}

export class TrayController {
  private tray: Tray | null = null;
  private base: NativeImage | null = null;
  private shownCount: number | null | undefined = undefined;
  private hostTimer: NodeJS.Timeout | undefined;
  private readonly onChanged = (what: ContextEvent) => this.update(what);

  constructor(
    private readonly ctx: AppContext,
    private readonly actions: TrayActions,
  ) {}

  /** Create the tray icon. Returns false (and logs) when it can't. */
  create(): boolean {
    try {
      this.base = this.loadBase();
      this.tray = new Tray(this.base);
      this.tray.on('click', () => {
        this.ctx.lastActivation = Date.now();
        this.actions.focus();
      });
      this.ctx.on('changed', this.onChanged);
      this.update('spec'); // image, menu and tooltip
      this.ctx.log.info('tray icon created');
      return true;
    } catch (err) {
      this.ctx.log.warn('tray unavailable (no StatusNotifierItem host?)', err);
      this.destroy();
      return false;
    }
  }

  /**
   * Report whether a StatusNotifier host is there, now and every {@link HOST_POLL_MS}. Unknown
   * (no busctl, gdbus or dbus-send) counts as absent: closing then quits, which is safe.
   */
  watchHost(onChange: (present: boolean) => void, exec?: Exec): void {
    const check = async () => {
      const present = await statusNotifierHostPresent(exec);
      if (present === undefined) this.ctx.log.once('tray-host-unknown', 'info', 'tray: cannot ask D-Bus for a StatusNotifier host (no busctl, gdbus or dbus-send); closing will quit');
      if (this.tray && !this.tray.isDestroyed()) onChange(present === true);
    };
    void check();
    if (this.hostTimer) clearInterval(this.hostTimer);
    this.hostTimer = setInterval(() => void check(), HOST_POLL_MS);
    this.hostTimer.unref?.();
  }

  private loadBase(): NativeImage {
    const svg = svgOnlyIcon(this.ctx.spec);
    if (svg) this.ctx.log.once('tray-svg', 'info', `tray: ${svg} is an SVG, which Electron can't load; using Vitrine's icon (set \`icon\` to a PNG and re-run \`vitrine install\`)`);
    let img = nativeImage.createFromPath(trayIconPath(this.ctx.spec));
    if (img.isEmpty()) img = nativeImage.createFromPath(assetPath('brand', 'png/tray-44.png'));
    if (img.isEmpty()) throw new Error('no tray icon image could be loaded');
    const { width, height } = img.getSize();
    return width === SIZE && height === SIZE ? img : img.resize({ width: SIZE, height: SIZE, quality: 'best' });
  }

  /** The base icon with the unread badge, or the base icon when nothing is unread. */
  private imageFor(count: number | null): NativeImage {
    const base = this.base!;
    if (count === null || count === 0) return base;
    try {
      const bitmap = base.toBitmap();
      if (bitmap.length !== SIZE * SIZE * 4) return base;
      // toBitmap()/createFromBitmap() on Linux: BGRA, premultiplied (Skia N32).
      const out = drawBadge(new Uint8Array(bitmap.buffer, bitmap.byteOffset, bitmap.length), SIZE, SIZE, count, {
        color: this.ctx.spec.themeColor ?? DEFAULT_BADGE_COLOR,
        bgra: true,
        premultiplied: true,
      });
      return nativeImage.createFromBitmap(Buffer.from(out.buffer, out.byteOffset, out.byteLength), { width: SIZE, height: SIZE });
    } catch (err) {
      this.ctx.log.once('tray-badge', 'warn', 'tray: could not draw the unread badge', err);
      return base;
    }
  }

  private tooltip(): string {
    const name = this.ctx.spec.name;
    const n = this.ctx.unread;
    if (n === null) return name;
    if (n < 0) return `${name} — unread messages`;
    return `${name} — ${n} unread`;
  }

  private menu(): Menu {
    const ctx = this.ctx;
    return Menu.buildFromTemplate([
      { label: `Show ${ctx.spec.name}`, click: () => this.actions.focus() },
      { label: 'Reload', click: () => this.actions.reload() },
      { type: 'separator' },
      {
        label: 'Glass',
        type: 'checkbox',
        checked: ctx.theming?.glass ?? true,
        enabled: ctx.theming !== null,
        click: () => ctx.theming?.toggleGlass(),
      },
      { label: 'Do not disturb', type: 'checkbox', checked: ctx.dnd, click: (item) => ctx.setDnd(item.checked) },
      { type: 'separator' },
      { label: 'Open in browser', click: () => this.actions.openInBrowser() },
      { label: 'About Vitrine', click: () => this.actions.about() },
      { type: 'separator' },
      { label: 'Quit', click: () => this.actions.quit() },
    ]);
  }

  update(what: ContextEvent): void {
    const tray = this.tray;
    if (!tray || tray.isDestroyed()) return;
    try {
      if (what === 'spec') this.shownCount = undefined; // name, icon or badge colour may have changed
      if (what === 'unread' || what === 'spec') {
        const count = this.ctx.unread;
        if (count !== this.shownCount) {
          this.shownCount = count;
          tray.setImage(this.imageFor(count));
        }
      }
      if (what !== 'unread') tray.setContextMenu(this.menu());
      tray.setToolTip(this.tooltip());
    } catch (err) {
      this.ctx.log.warn('tray update failed', err);
    }
  }

  destroy(): void {
    this.ctx.off('changed', this.onChanged);
    if (this.hostTimer) clearInterval(this.hostTimer);
    this.hostTimer = undefined;
    try {
      if (this.tray && !this.tray.isDestroyed()) this.tray.destroy();
    } catch {
      /* ignore */
    }
    this.tray = null;
  }
}

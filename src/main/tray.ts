/**
 * StatusNotifierItem tray icon (Waybar's tray module on niri) with the unread count drawn
 * into the icon itself: `app.setBadgeCount` only reaches LauncherEntry docks (KDE,
 * Dash-to-Dock), never Waybar (research §13). It is still called, since it's harmless.
 *
 * A click focuses through niri IPC (a tray click's xdg-activation token is stale on niri,
 * research §7). Menus are rebuilt and re-set on every state change (research §14: after
 * mutating items, call setContextMenu again).
 */
import { Menu, nativeImage, Tray, type NativeImage } from 'electron';
import { drawBadge, DEFAULT_BADGE_COLOR } from '../core/badge';
import type { AppContext, ContextEvent } from './context';
import { assetPath } from './protocol';
import { trayIconPath } from './icons';

const SIZE = 44;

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

  private loadBase(): NativeImage {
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
    try {
      if (this.tray && !this.tray.isDestroyed()) this.tray.destroy();
    } catch {
      /* ignore */
    }
    this.tray = null;
  }
}

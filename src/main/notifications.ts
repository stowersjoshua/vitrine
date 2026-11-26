/**
 * Web notifications, routed through the main process.
 *
 * Why not let Chromium show them (research §13):
 *  - Electron drops service-worker notifications (`registration.showNotification` is a stub).
 *  - Clicking a web notification never raises the window, and on niri `win.focus()` from a
 *    notification click is ignored anyway (stale activation serial, §7).
 *
 * So the preload replaces `window.Notification` in the page's main world with a shim that
 * calls `__vitrine.notify()` (contextBridge), which arrives here as `vitrine:notify`. We show
 * an Electron Notification (app name via app.setName, app icon or the page's icon), and on
 * click focus the window through niri IPC and send the click back to the page so its
 * `onclick` runs (that is how Teams and Outlook jump to the right chat or message).
 *
 * IPC:
 *   vitrine:notify             renderer → main   NotifyPayload (validated)
 *   vitrine:notify-close       renderer → main   id
 *   vitrine:notify-event       main → renderer   { id, type: 'show' | 'click' | 'close' | 'error' }
 *   vitrine:notify-permission  renderer → main   (sync) 'granted' | 'denied'
 *   vitrine:focus              renderer → main   honoured only shortly after a notification click
 */
import { ipcMain, nativeImage, Notification, type IpcMainEvent, type NativeImage, type WebContents } from 'electron';
import type { AppContext } from './context';
import { windowIconPath } from './icons';
import { errorMessage, NOTIFY_LIMITS, validateNotifyPayload, withTimeout, type NotifyPayload } from './util';

export const NOTIFY_CHANNELS = Object.freeze({
  notify: 'vitrine:notify',
  close: 'vitrine:notify-close',
  event: 'vitrine:notify-event',
  permission: 'vitrine:notify-permission',
  focus: 'vitrine:focus',
});

type NotifyEventType = 'show' | 'click' | 'close' | 'error';

interface Live {
  key: string;
  id: string;
  wc: WebContents;
  tag?: string;
  n: Notification;
  createdAt: number;
}

const MAX_LIVE = 50;
/** `vitrine:focus` is honoured this long after a notification click or tray activation. */
const ACTIVATION_WINDOW_MS = 10_000;

export function notificationsAllowed(ctx: AppContext): boolean {
  return ctx.spec.permissions.includes('notifications');
}

/** Is this IPC from our main window's top-level document? */
function fromMainFrame(ctx: AppContext, e: IpcMainEvent): boolean {
  const win = ctx.liveWindow();
  if (!win || e.sender !== win.webContents) return false;
  try {
    const frame = e.senderFrame;
    return frame !== null && !frame.detached && frame.frameTreeNodeId === e.sender.mainFrame.frameTreeNodeId;
  } catch {
    return false;
  }
}

function fromOurWindows(ctx: AppContext, e: IpcMainEvent): boolean {
  const wins = [ctx.liveWindow(), ctx.aboutWin && !ctx.aboutWin.isDestroyed() ? ctx.aboutWin : null];
  return wins.some((w) => w !== null && e.sender === w.webContents);
}

export interface NotificationDeps {
  /** Raise the main window (focus.ts via main.ts). */
  focus(): Promise<void>;
}

export interface SystemNotification {
  title: string;
  body?: string;
  onClick?: () => void;
  silent?: boolean;
}

export class Notifications {
  private readonly live = new Map<string, Live>();
  private readonly system = new Set<Notification>();
  private appIconCache: NativeImage | null = null;
  private supported: boolean | null = null;

  constructor(
    private readonly ctx: AppContext,
    private readonly deps: NotificationDeps,
  ) {}

  install(): void {
    ipcMain.on(NOTIFY_CHANNELS.notify, (e, raw) => {
      if (!fromMainFrame(this.ctx, e)) return;
      const p = validateNotifyPayload(raw);
      if (!p) {
        this.ctx.log.debug('notify: dropped a malformed payload');
        return;
      }
      void this.showWeb(e.sender, p).catch((err) => this.ctx.log.warn('notify: failed', err));
    });
    ipcMain.on(NOTIFY_CHANNELS.close, (e, id) => {
      if (!fromMainFrame(this.ctx, e) || typeof id !== 'string') return;
      const entry = this.live.get(this.key(e.sender, id));
      if (entry) {
        try {
          entry.n.close();
        } catch {
          /* already gone */
        }
        this.forget(entry, true);
      }
    });
    ipcMain.on(NOTIFY_CHANNELS.permission, (e) => {
      e.returnValue = fromOurWindows(this.ctx, e) && notificationsAllowed(this.ctx) ? 'granted' : 'denied';
    });
    ipcMain.on(NOTIFY_CHANNELS.focus, (e) => {
      if (!fromMainFrame(this.ctx, e)) return;
      if (Date.now() - this.ctx.lastActivation > ACTIVATION_WINDOW_MS) {
        this.ctx.log.debug('notify: ignored a page focus request outside a user activation');
        return;
      }
      void this.deps.focus();
    });
  }

  private isSupported(): boolean {
    if (this.supported === null) {
      try {
        this.supported = Notification.isSupported();
      } catch {
        this.supported = false;
      }
      if (!this.supported) {
        this.ctx.log.warn('notifications are not supported here (is libnotify installed and a notification daemon running?)');
      }
    }
    return this.supported;
  }

  private key(wc: WebContents, id: string): string {
    return `${wc.id}:${id}`;
  }

  private send(entry: Pick<Live, 'wc' | 'id'>, type: NotifyEventType): void {
    try {
      if (!entry.wc.isDestroyed()) entry.wc.mainFrame.send(NOTIFY_CHANNELS.event, { id: entry.id, type });
    } catch {
      /* the page navigated away or the frame is gone */
    }
  }

  private forget(entry: Live, notifyPage: boolean): void {
    if (this.live.get(entry.key) !== entry) return;
    this.live.delete(entry.key);
    if (notifyPage) this.send(entry, 'close');
  }

  appIcon(): NativeImage | undefined {
    if (!this.appIconCache) {
      try {
        const img = nativeImage.createFromPath(windowIconPath(this.ctx.spec));
        this.appIconCache = img.isEmpty() ? null : img;
      } catch {
        this.appIconCache = null;
      }
    }
    return this.appIconCache ?? undefined;
  }

  /** The page's icon (data: or http(s), fetched with the app's cookies), else the app icon. */
  private async resolveIcon(icon: string | undefined): Promise<NativeImage | undefined> {
    if (icon) {
      try {
        let img: NativeImage | null = null;
        if (icon.startsWith('data:')) {
          img = nativeImage.createFromDataURL(icon);
        } else {
          const res = await withTimeout(this.ctx.session.fetch(icon, { signal: AbortSignal.timeout(2500) }), 3000, 'icon fetch timed out');
          const len = Number(res.headers.get('content-length') ?? '0');
          if (res.ok && len <= NOTIFY_LIMITS.iconDataUrl) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length <= NOTIFY_LIMITS.iconDataUrl) img = nativeImage.createFromBuffer(buf);
          }
        }
        if (img && !img.isEmpty()) {
          const { width, height } = img.getSize();
          return width > 256 || height > 256 ? img.resize(width >= height ? { width: 256 } : { height: 256 }) : img;
        }
      } catch (err) {
        this.ctx.log.debug(`notify: page icon unavailable (${errorMessage(err)})`);
      }
    }
    return this.appIcon();
  }

  private async showWeb(wc: WebContents, p: NotifyPayload): Promise<void> {
    const ctx = this.ctx;
    const entryRef = { wc, id: p.id };
    if (p.source === 'sw') ctx.notificationCounts.serviceWorker++;
    else ctx.notificationCounts.window++;

    if (!notificationsAllowed(ctx)) {
      this.send(entryRef, 'error');
      return;
    }
    if (ctx.dnd) {
      ctx.notificationCounts.suppressed++;
      this.send(entryRef, 'close');
      return;
    }
    if (!this.isSupported()) {
      this.send(entryRef, 'error');
      return;
    }

    // Same tag from the same page replaces the previous notification (Notifications API).
    if (p.tag !== undefined) {
      for (const e of this.live.values()) {
        if (e.wc === wc && e.tag === p.tag) {
          try {
            e.n.close();
          } catch {
            /* ignore */
          }
          this.forget(e, false);
        }
      }
    }

    const icon = await this.resolveIcon(p.icon);
    if (wc.isDestroyed()) return;
    const n = new Notification({
      title: p.title || ctx.spec.name,
      body: p.body,
      silent: p.silent,
      timeoutType: p.requireInteraction ? 'never' : 'default',
      ...(icon ? { icon } : {}),
    });
    const entry: Live = { key: this.key(wc, p.id), id: p.id, wc, n, createdAt: Date.now(), ...(p.tag !== undefined ? { tag: p.tag } : {}) };
    this.live.set(entry.key, entry);
    while (this.live.size > MAX_LIVE) {
      const oldest = this.live.values().next().value as Live | undefined;
      if (!oldest) break;
      this.live.delete(oldest.key); // drop our reference only; the popup (if still up) stays
    }

    n.on('click', () => {
      ctx.lastActivation = Date.now();
      ctx.log.debug('notify: clicked');
      void this.deps.focus().finally(() => this.send(entry, 'click'));
    });
    n.on('close', () => this.forget(entry, true));
    n.on('failed', (_e, error) => {
      ctx.log.warn(`notify: failed to show (${error})`);
      this.send(entry, 'error');
      this.forget(entry, false);
    });
    n.show();
    this.send(entry, 'show');
    ctx.log.debug(`notify: shown (${p.source}, title ${p.title.length} chars)`);
  }

  /** A notification from Vitrine itself (downloads, inspect). Ignores do-not-disturb. */
  notify(opts: SystemNotification): void {
    if (!this.isSupported()) {
      this.ctx.log.info(`(notification) ${opts.title}`);
      return;
    }
    try {
      const icon = this.appIcon();
      const n = new Notification({ title: opts.title, body: opts.body ?? '', silent: opts.silent ?? true, ...(icon ? { icon } : {}) });
      this.system.add(n);
      const drop = () => this.system.delete(n);
      n.on('click', () => {
        drop();
        try {
          opts.onClick?.();
        } catch (err) {
          this.ctx.log.warn('notification click handler failed', err);
        }
      });
      n.on('close', drop);
      setTimeout(drop, 10 * 60_000).unref();
      n.show();
    } catch (err) {
      this.ctx.log.warn('could not show a notification', err);
    }
  }

  /** Drop our references on quit. Visible notifications stay in the daemon's history. */
  dispose(): void {
    this.live.clear();
    this.system.clear();
  }
}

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
 *   vitrine:bridge-policy      renderer → main   (sync) { domains, badge } the preload matches its own location against
 *                                                (badge: the app's unread-count element, if it has one)
 *   vitrine:badge              renderer → main   the text of that element (top frame of an app page only)
 *   vitrine:focus              renderer → main   honoured only shortly after a notification click
 *
 * The bridge exists only on the app's own pages: the preload exposes `__vitrine` only when
 * the top-level document is on one of the app's domains (or is a vitrine: page), and main
 * drops bridge messages from any other top-level origin, whatever the preload did. A page an
 * identity provider redirected to can't raise notifications under the app's name.
 *
 * Abuse limits: at most NOTIFY_LIMITS.rateMax notifications per rateWindowMs per app; the
 * rest are coalesced into one "+N more". Titles and bodies are cleaned and clipped. Icons are
 * size-checked from their header before they are decoded (NOTIFY_LIMITS.iconPixels), read
 * with a hard byte cap, and fetched only from public https hosts or the app's own domains.
 */
import { ipcMain, nativeImage, Notification, type IpcMainEvent, type NativeImage, type WebContents } from 'electron';
import { isAppOrigin } from '../core/links';
import { parseBadge } from '../core/title';
import type { AppContext } from './context';
import { windowIconPath } from './icons';
import {
  CoalescingThrottle,
  decodeDataImage,
  errorMessage,
  iconSizeOk,
  iconUrlAllowed,
  logSafe,
  NOTIFY_LIMITS,
  readCapped,
  validateNotifyPayload,
  withTimeout,
  type NotifyPayload,
} from './util';

export const NOTIFY_CHANNELS = Object.freeze({
  notify: 'vitrine:notify',
  close: 'vitrine:notify-close',
  event: 'vitrine:notify-event',
  permission: 'vitrine:notify-permission',
  bridgePolicy: 'vitrine:bridge-policy',
  badge: 'vitrine:badge',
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

/** May a top-level document with this origin and URL use the bridge? The app's own origins and vitrine: pages. */
export function bridgeOriginAllowed(ctx: Pick<AppContext, 'spec'>, origin: string | undefined, url: string): boolean {
  if (url.toLowerCase().startsWith('vitrine:')) return true;
  return isAppOrigin(origin, ctx.spec);
}

/** Is this IPC from our main window's top-level document, on one of the app's own origins? */
function fromMainFrame(ctx: AppContext, e: IpcMainEvent): boolean {
  const win = ctx.liveWindow();
  if (!win || e.sender !== win.webContents) return false;
  try {
    const frame = e.senderFrame;
    return (
      frame !== null &&
      !frame.detached &&
      frame.frameTreeNodeId === e.sender.mainFrame.frameTreeNodeId &&
      bridgeOriginAllowed(ctx, frame.origin, frame.url)
    );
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

interface Pending {
  wc: WebContents;
  p: NotifyPayload;
}

export class Notifications {
  private readonly live = new Map<string, Live>();
  private readonly system = new Set<Notification>();
  private appIconCache: NativeImage | null = null;
  private supported: boolean | null = null;
  private readonly throttle = new CoalescingThrottle<Pending>(NOTIFY_LIMITS.rateMax, NOTIFY_LIMITS.rateWindowMs);
  private releaseTimer: NodeJS.Timeout | undefined;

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
    // The preload asks once per top-level document which domains get the bridge, and matches
    // its own (just-committed) location against them. Main re-checks every message anyway.
    ipcMain.on(NOTIFY_CHANNELS.bridgePolicy, (e) => {
      let domains: string[] = [];
      let badge: { selector: string; attribute?: string } | null = null;
      try {
        if (fromOurWindows(this.ctx, e) && e.senderFrame && e.senderFrame.parent === null) {
          domains = [...this.ctx.spec.domains];
          const { badgeSelector, badgeAttribute } = this.ctx.spec;
          if (badgeSelector) badge = badgeAttribute ? { selector: badgeSelector, attribute: badgeAttribute } : { selector: badgeSelector };
        }
      } catch {
        /* frame gone */
      }
      e.returnValue = { domains, badge };
    });
    ipcMain.on(NOTIFY_CHANNELS.badge, (e, text: unknown) => {
      // Only the app's own main frame, and only for apps that have a badge element.
      if (!this.ctx.spec.badgeSelector || !fromMainFrame(this.ctx, e)) return;
      if (text === null) this.ctx.setElementUnread(undefined);
      else if (typeof text === 'string' && text.length <= 256) this.ctx.setElementUnread(parseBadge(text, this.ctx.spec.badgePattern));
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

  /** The page's icon bytes: a data: URL, or a fetch (with the app's cookies) with a hard byte cap. */
  private async iconBytes(icon: string): Promise<Buffer | null> {
    if (icon.startsWith('data:')) return decodeDataImage(icon, NOTIFY_LIMITS.iconBytes);
    if (!iconUrlAllowed(icon, this.ctx.spec.domains)) {
      this.ctx.log.debug('notify: page icon on a local or non-https host ignored');
      return null;
    }
    const signal = AbortSignal.timeout(2500);
    const res = await withTimeout(this.ctx.session.fetch(icon, { signal }), 3000, 'icon fetch timed out');
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    return withTimeout(readCapped(res, NOTIFY_LIMITS.iconBytes), 3000, 'icon download timed out');
  }

  /**
   * The page's icon (data: or http(s)), else the app icon. The image's header is checked
   * before anything is decoded: over NOTIFY_LIMITS.iconPixels per side, or an unknown
   * format, and the app icon is used instead (a small "decompression bomb" would otherwise
   * make the main process allocate gigabytes).
   */
  private async resolveIcon(icon: string | undefined): Promise<NativeImage | undefined> {
    if (icon) {
      try {
        const buf = await this.iconBytes(icon);
        if (buf && iconSizeOk(buf)) {
          const img = nativeImage.createFromBuffer(buf);
          if (!img.isEmpty()) {
            const { width, height } = img.getSize();
            return width > 256 || height > 256 ? img.resize(width >= height ? { width: 256 } : { height: 256 }) : img;
          }
        } else if (buf) {
          this.ctx.log.debug('notify: page icon too large or not an image; using the app icon');
        }
      } catch (err) {
        this.ctx.log.debug(`notify: page icon unavailable (${logSafe(errorMessage(err), 120)})`);
      }
    }
    return this.appIcon();
  }

  /** Show the held-back notification once the rate limit allows (one timer at a time). */
  private scheduleRelease(ms: number): void {
    if (this.releaseTimer) return;
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = undefined;
      const r = this.throttle.release();
      if (!r) return;
      if ('retryInMs' in r) {
        this.scheduleRelease(r.retryInMs);
        return;
      }
      const { wc, p } = r.item;
      if (wc.isDestroyed()) return;
      const more = r.count - 1;
      const body = more > 0 ? `${p.body}${p.body ? '\n' : ''}(+${more} more)`.slice(0, NOTIFY_LIMITS.body + 20) : p.body;
      void this.display(wc, { ...p, body }).catch((err) => this.ctx.log.warn('notify: failed', err));
    }, Math.max(1, ms));
    this.releaseTimer.unref?.();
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

    // Rate limit: past the limit, hold the newest back (the one it replaces closes now).
    const admit = this.throttle.offer({ wc, p });
    if (!admit.show) {
      ctx.notificationCounts.throttled++;
      if (admit.dropped) this.send({ wc: admit.dropped.wc, id: admit.dropped.p.id }, 'close');
      if (ctx.notificationCounts.throttled === 1 || ctx.notificationCounts.throttled % 50 === 0) {
        ctx.log.info(`notify: rate limit reached (${NOTIFY_LIMITS.rateMax} per ${NOTIFY_LIMITS.rateWindowMs / 1000} s); coalescing`);
      }
      this.scheduleRelease(admit.retryInMs);
      return;
    }
    await this.display(wc, p);
  }

  private async display(wc: WebContents, p: NotifyPayload): Promise<void> {
    const ctx = this.ctx;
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
      ctx.log.warn(`notify: failed to show (${logSafe(error, 200)})`);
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
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
    this.live.clear();
    this.system.clear();
  }
}

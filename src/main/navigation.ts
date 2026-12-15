/**
 * Where links go: window.open, in-page navigations and server redirects, using
 * core/links.ts decideLink() (via navpolicy.ts, which adds Vitrine's own pages and federated
 * sign-in).
 *
 *   window.open → 'popup'     an in-app child window: opaque, framed, same session, normal
 *                             web preferences and no Vitrine preload (SSO/OAuth, pop-outs)
 *               → 'internal'  load in the main window
 *               → 'external'  default browser, only through isSafeExternal()
 *               → 'block'     deny
 *   navigate / redirect (main frame) → keep, open externally, or block
 *
 * Child popups get the same treatment recursively. A popup is closed after its link is handed
 * to the browser when it was never more than a way there: opened blank (the
 * `w = open(''); w.location = url` pattern), or a hand-off page that sent itself on before the
 * user touched it, like Teams' "Verifying link" page (navpolicy.ts closeAfterHandoff()). An about:blank or blob:
 * popup takes its opener's origin, so it is closed at once unless the opener frame is on one
 * of the app's origins (a third-party iframe can't promote itself to a top-level window).
 * Popups show the host of the page they are on in their title, since they have no URL bar.
 *
 * External launches ({@link openExternal}) are the one path to xdg-open, for main frames,
 * popups, sub-frames (via the session's permission handler) and Vitrine's own pages alike:
 * isSafeExternal(), then a user gesture for anything but http(s), then a shared rate limit.
 */
import { BrowserWindow, ipcMain, shell, type BrowserWindowConstructorOptions, type WebContents } from 'electron';
import { isSafeExternal } from '../core/links';
import type { AppContext } from './context';
import { windowIconPath } from './icons';
import { ACTIVATING_INPUT, ActivationTracker, AuthFlowTracker, closeAfterHandoff, decideNavigation, launchNeedsGesture, popupOpenerAllowed } from './navpolicy';
import { logSafe, rateLimiter, redactUrl } from './util';

export type WindowRole = 'main' | 'popup' | 'aux';

export interface NavigationHooks {
  /** Load a URL in the main window (and show it). */
  loadInMain(url: string): void;
  /** Set up a child window created by window.open (navigation, shortcuts, menus). */
  onPopup(child: BrowserWindow): void;
}

/** At most 6 external opens per 10 s, so a redirect loop can't spawn a hundred browser tabs. */
const externalBudget = rateLimiter(6, 10_000);
/** Browser tabs opened without any recent user input: at most 2 a minute. */
const quietBudget = rateLimiter(2, 60_000);

/** Recent user input per web contents (keyed by id), from `input-event`. */
const activations = new ActivationTracker<number>();
/** Popups we created and kept (for the permission handler: popups get less than the main window). */
const popups = new WeakSet<WebContents>();

/** Has the user clicked, typed or tapped in this web contents recently? */
export function hasRecentActivation(wc: WebContents | null | undefined): boolean {
  return !!wc && activations.recent(wc.id);
}

/** Is this one of the popups created (and kept) by window.open in our windows? */
export function isPopup(wc: WebContents | null | undefined): boolean {
  return !!wc && popups.has(wc);
}

/** Start tracking user input in a web contents (each window, once). */
export function trackActivation(wc: WebContents): void {
  wc.on('input-event', (_event, input) => {
    if (ACTIVATING_INPUT.has(input.type)) activations.note(wc.id);
  });
  const id = wc.id;
  wc.once('destroyed', () => activations.forget(id));
}

export interface ExternalOpenOptions {
  /**
   * The web contents whose page asked (a link, redirect, window.open, frame). Its user
   * activation is what a non-web scheme needs. Omitted for Vitrine's own UI (shortcuts,
   * context menu, tray), where the user's click is the gesture.
   */
  wc?: WebContents | null;
}

/**
 * Hand a URL to the default browser / handler, if it is safe to:
 *  1. isSafeExternal(): http(s) with a host, or an allow-listed scheme (mailto:, msteams:…);
 *  2. anything but http(s) launches another application, so it needs a user gesture in the
 *     asking window within the last few seconds, and uses it up (one click, one launch);
 *  3. a shared budget of 6 per 10 s, and 2 a minute for http(s) opens without a gesture.
 */
export function openExternal(ctx: AppContext, url: string, why: string, opts: ExternalOpenOptions = {}): boolean {
  if (!isSafeExternal(url)) {
    ctx.log.warn(`not opening ${redactUrl(url)} externally (${why}): scheme not allowed`);
    return false;
  }
  if (opts.wc !== undefined) {
    // A page asked. Launching another application needs a click or key press first.
    const wc = opts.wc;
    if (launchNeedsGesture(url)) {
      if (!wc || !activations.consume(wc.id)) {
        ctx.log.warn(`not opening ${redactUrl(url)} externally (${why}): no recent click or key press in the window`);
        return false;
      }
    } else if (!hasRecentActivation(wc) && !quietBudget()) {
      ctx.log.warn(`not opening ${redactUrl(url)} externally (${why}): too many links opened without a click`);
      return false;
    }
  }
  if (!externalBudget()) {
    ctx.log.warn(`not opening ${redactUrl(url)} externally (${why}): too many external links at once`);
    return false;
  }
  ctx.log.info(`opening externally (${why}): ${redactUrl(url)}`);
  shell.openExternal(url).catch((err: unknown) => ctx.log.warn('shell.openExternal failed', err));
  return true;
}

export const BRIDGE_CHANNELS = Object.freeze({ openExternal: 'vitrine:open-external' });

/**
 * `__vitrine.openExternal(url)`, for Vitrine's own pages only (the offline page's "Open in
 * browser"). The preload exposes it only when `location.protocol === 'vitrine:'`; main checks
 * again that the message comes from the top-level document of one of our windows and that
 * the document is a vitrine: page, then applies isSafeExternal() and the rate limit. Remote
 * pages never get the method, and a forged message from one is dropped here.
 */
export function installExternalBridge(ctx: AppContext): void {
  ipcMain.on(BRIDGE_CHANNELS.openExternal, (e, url: unknown) => {
    if (typeof url !== 'string' || url.length > 8192) return;
    const ours = [ctx.liveWindow(), ctx.aboutWin].some((w) => w !== null && !w.isDestroyed() && w.webContents === e.sender);
    let vitrinePage = false;
    try {
      const frame = e.senderFrame;
      vitrinePage = frame !== null && !frame.detached && frame.parent === null && frame.url.toLowerCase().startsWith('vitrine:');
    } catch {
      /* frame gone */
    }
    if (!ours || !vitrinePage) {
      ctx.log.warn('bridge: refused openExternal from a page that is not one of Vitrine\'s own');
      return;
    }
    openExternal(ctx, url, 'vitrine page', { wc: e.sender });
  });
}

export function popupOptions(ctx: AppContext): BrowserWindowConstructorOptions {
  return {
    show: true,
    frame: true,
    transparent: false,
    autoHideMenuBar: true,
    icon: windowIconPath(ctx.spec),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      safeDialogs: true,
      spellcheck: ctx.spec.spellcheck.length > 0,
    },
  };
}

function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.host : '';
  } catch {
    return '';
  }
}

function originOf(frameOrigin: () => string | undefined): string | undefined {
  try {
    const o = frameOrigin();
    return o && o !== 'null' ? o : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A popup has no URL bar, so its title says where it is: `<host> — <page title>`. A sign-in
 * popup that an identity provider redirected somewhere else shows that somewhere else.
 */
function showOriginInTitle(wc: WebContents): void {
  const update = (title?: string): void => {
    try {
      const win = BrowserWindow.fromWebContents(wc);
      if (!win || win.isDestroyed()) return;
      const host = hostOf(wc.getURL());
      const page = logSafe(title ?? wc.getTitle(), 200);
      win.setTitle(host ? (page && page !== host ? `${host} — ${page}` : host) : page);
    } catch {
      /* window going away */
    }
  };
  // Electron's own listener sets the page title first; this one runs after it.
  wc.on('page-title-updated', (_event, title) => update(title));
  wc.on('did-navigate', () => update());
}

export function attachNavigation(ctx: AppContext, wc: WebContents, role: WindowRole, hooks: NavigationHooks): void {
  const auth = new AuthFlowTracker(() => ctx.spec);
  const currentUrl = (): string => {
    try {
      return wc.getURL();
    } catch {
      return '';
    }
  };
  const decide = (url: string, kind: 'navigate' | 'window-open') =>
    decideNavigation({ url, kind, app: ctx.spec, currentUrl: currentUrl(), inAuthFlow: auth.active });

  trackActivation(wc);
  const openedAt = Date.now();
  let touched = false;
  // A sign-in page the user is typing into doesn't time out (navpolicy.ts AuthFlowTracker).
  wc.on('input-event', (_event, input) => {
    if (!ACTIVATING_INPUT.has(input.type)) return;
    touched = true;
    auth.touch();
  });
  if (role === 'popup') showOriginInTitle(wc);

  wc.setWindowOpenHandler((details) => {
    let decision;
    try {
      decision = decide(details.url, 'window-open');
    } catch (err) {
      ctx.log.error('window.open policy failed; denying', err);
      return { action: 'deny' };
    }
    switch (decision) {
      case 'popup': {
        // about:blank / blob: popups inherit the opener's origin. The referrer (when the page
        // sends one) names the opener; did-create-window checks the opener frame itself.
        const referrer = details.referrer?.url ?? '';
        if (referrer !== '' && !popupOpenerAllowed(details.url, originOf(() => new URL(referrer).origin), ctx.spec)) {
          ctx.log.info(`window.open blocked: ${redactUrl(details.url)} from ${redactUrl(referrer)} (not one of the app's origins)`);
          return { action: 'deny' };
        }
        ctx.log.info(`popup allowed: ${redactUrl(details.url)}`);
        return { action: 'allow', overrideBrowserWindowOptions: popupOptions(ctx) };
      }
      case 'internal':
        hooks.loadInMain(details.url);
        return { action: 'deny' };
      case 'external':
        openExternal(ctx, details.url, 'window.open', { wc });
        return { action: 'deny' };
      default:
        ctx.log.info(`window.open blocked: ${redactUrl(details.url)}`);
        return { action: 'deny' };
    }
  });

  wc.on('did-create-window', (child, details) => {
    try {
      const opener = originOf(() => child.webContents.opener?.origin);
      if (!popupOpenerAllowed(details.url, opener, ctx.spec)) {
        ctx.log.warn(`popup closed: ${redactUrl(details.url)} opened by ${opener ? redactUrl(opener) : 'an unknown frame'}, not one of the app's origins`);
        child.destroy();
        return;
      }
      popups.add(child.webContents);
      hooks.onPopup(child);
    } catch (err) {
      ctx.log.error('popup setup failed', err);
    }
  });

  const guard = (event: { preventDefault(): void }, url: string, isMainFrame: boolean, phase: 'navigate' | 'redirect'): void => {
    if (!isMainFrame) return;
    let decision;
    try {
      decision = decide(url, 'navigate');
    } catch (err) {
      ctx.log.error('navigation policy failed; blocking', err);
      decision = 'block' as const;
    }
    if (decision === 'internal') {
      if (phase === 'redirect') auth.redirect(url);
      return;
    }
    event.preventDefault();
    if (decision === 'external') {
      openExternal(ctx, url, phase === 'redirect' ? 'redirect' : 'link', { wc });
      const handoff = (): boolean => closeAfterHandoff({ role, currentUrl: currentUrl(), touched, ageMs: Date.now() - openedAt });
      if (handoff()) {
        // The popup was only a way to the link (blank, or a page like "Verifying link"): don't
        // leave it behind once the browser has the link.
        setTimeout(() => {
          try {
            if (!wc.isDestroyed() && handoff()) wc.close();
          } catch {
            /* already closed */
          }
        }, 0);
      }
    } else {
      ctx.log.info(`navigation blocked: ${redactUrl(url)}`);
    }
  };

  wc.on('will-navigate', (details) => guard(details, details.url, details.isMainFrame, 'navigate'));
  wc.on('will-redirect', (details) => guard(details, details.url, details.isMainFrame, 'redirect'));
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) auth.start(details.url);
  });
  wc.on('did-navigate', (_event, url) => auth.commit(url));
  // A page can't attach <webview>s (webviewTag is off), but be explicit.
  wc.on('will-attach-webview', (event) => event.preventDefault());
}

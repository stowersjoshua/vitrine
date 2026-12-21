/**
 * Windows. The app window is frameless and transparent so niri owns the frame (corners,
 * border, blur); the page's own CSS (re-themed by theming.ts) decides how much shows through.
 *
 * Electron 45 on Wayland also needs (research §11, implications B):
 *  - hasShadow: false       no GTK CSD shadow / inflated resize margins (Electron ≥ 41), or the
 *                           visible content won't line up with niri's corner radius and blur;
 *  - roundedCorners: false  Electron ≥ 43 rounds frameless windows itself; niri rounds instead;
 *  - no WebContentsView     a transparent WebContentsView renders black on Wayland (#55099),
 *                           so the app loads into the BrowserWindow's own webContents.
 *
 * With theming off the window stays transparent; the page simply paints itself opaque.
 *
 * The main window is shown once it has painted (`ready-to-show`) *and* its main frame has the
 * theme CSS (`themeReady`, from theming.ts), so the first thing on screen is already glass
 * rather than the page's opaque white; after 1.5 s it is shown regardless.
 */
import * as path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { parseBadge, stripBadge } from '../core/title';
import type { AppContext } from './context';
import { attachErrorPage } from './errorpage';
import { attachOfflineRecovery } from './recover';
import { windowIconPath } from './icons';
import { attachNavigation, type WindowRole } from './navigation';
import { sanitizeLogText } from './log';
import { notificationsAllowed } from './notifications';
import { attachContextMenu, attachShortcuts } from './shortcuts';
import { errorPageUrl } from './util';

/** After `ready-to-show`, how long the main window waits for its theme CSS before showing anyway. */
export const THEME_SHOW_WAIT_MS = 1500;

/** Is this URL one of Vitrine's own pages (vitrine://)? */
export function isVitrinePage(url: string | undefined): boolean {
  return typeof url === 'string' && url.toLowerCase().startsWith('vitrine:');
}

/**
 * The log line for a console error from one of our own pages, or undefined for anything else.
 * Whether it is ours is decided by the frame's URL, which the page can't fake (a remote page
 * can set any `sourceId` with `//# sourceURL=vitrine://…`). Every page-controlled part is
 * stripped of newlines and control characters and clipped, so it can't forge log lines.
 */
export function consoleLogLine(details: { level?: string; message?: string; sourceId?: string; lineNumber?: number }, frameUrl: string | undefined): string | undefined {
  if (details.level !== 'error' || !isVitrinePage(frameUrl)) return undefined;
  const where = sanitizeLogText((details.sourceId || frameUrl || '').split(/[?#]/)[0] ?? '', 120);
  const line = Number.isFinite(details.lineNumber) ? details.lineNumber : 0;
  return `page error (${where}:${line}): ${sanitizeLogText(details.message ?? '', 300)}`;
}

/** dist/preload/preload.js, next to dist/main. */
export const PRELOAD_PATH = path.join(__dirname, '../preload/preload.js');

export interface WindowHooks {
  /** Load a URL in the main window. */
  loadInMain(url: string): void;
  /** Run the surface census (Ctrl+Alt+K). */
  inspect(): void;
  /** Capture the main window to the screenshots folder (Ctrl+Alt+S). */
  screenshot(): void;
}

/** Navigation policy, shortcuts, context menu and beforeunload handling for any of our windows. */
export function decorateWindow(ctx: AppContext, win: BrowserWindow, role: WindowRole, hooks: WindowHooks): void {
  const wc = win.webContents;
  attachNavigation(ctx, wc, role, {
    loadInMain: hooks.loadInMain,
    onPopup: (child) => {
      ctx.log.debug('popup window created');
      decorateWindow(ctx, child, 'popup', hooks);
    },
  });
  attachShortcuts(ctx, win, role, { inspect: hooks.inspect, screenshot: hooks.screenshot });
  attachContextMenu(ctx, win);
  // "Leave site?" prompts: always allow leaving (closing, reloading, navigating away).
  wc.on('will-prevent-unload', (event) => event.preventDefault());
  // A broken preload means no theme and no notification bridge: make it loud.
  wc.on('preload-error', (_event, preloadPath, error) => ctx.log.error(`preload ${path.basename(preloadPath)} failed`, error));
  // Script errors in Vitrine's own pages (lab, offline, About) go to the log. Remote pages'
  // consoles stay out of it: they are noisy and may contain personal data.
  wc.on('console-message', (details) => {
    try {
      if (details.level !== 'error') return;
      const line = consoleLogLine(details, details.frame?.url);
      if (line) ctx.log.warn(line);
    } catch {
      /* frame gone */
    }
  });
}

export interface MainWindowOptions {
  /** Resolves when the main frame has its first theme CSS (Theming.firstCss). */
  themeReady?: Promise<unknown>;
}

export function createMainWindow(ctx: AppContext, hooks: WindowHooks, opts: MainWindowOptions = {}): BrowserWindow {
  const spec = ctx.spec;
  const win = new BrowserWindow({
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    roundedCorners: false,
    show: false,
    autoHideMenuBar: true,
    title: spec.name,
    icon: windowIconPath(spec),
    width: 1200,
    height: 800,
    webPreferences: {
      preload: PRELOAD_PATH,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: true,
      webviewTag: false,
      safeDialogs: true,
      navigateOnDragDrop: false,
      partition: `persist:${ctx.id}`,
      spellcheck: spec.spellcheck.length > 0,
      zoomFactor: spec.zoom,
      additionalArguments: [`--vitrine-notifications=${notificationsAllowed(ctx) ? 'granted' : 'denied'}`],
    },
  });
  const wc = win.webContents;

  let shown = false;
  const timers: NodeJS.Timeout[] = [];
  const show = (why: string) => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    for (const t of timers) clearTimeout(t);
    ctx.log.debug(`window shown (${why})`);
    win.show();
  };
  // Show once painted and themed (see the header), whichever comes last.
  let painted = false;
  let themed = opts.themeReady === undefined;
  win.once('ready-to-show', () => {
    painted = true;
    if (themed) show('ready-to-show, theme CSS in place');
    else timers.push(setTimeout(() => show(`theme CSS not confirmed ${THEME_SHOW_WAIT_MS} ms after ready-to-show`), THEME_SHOW_WAIT_MS));
  });
  opts.themeReady?.then(
    (how) => {
      themed = true;
      ctx.log.debug(`theme CSS reached the main frame (${String(how)})`);
      if (painted) show('theme CSS in place after ready-to-show');
    },
    () => {
      themed = true;
      if (painted) show('theme wait failed');
    },
  );
  timers.push(setTimeout(() => show('3 s fallback'), 3000));
  win.once('closed', () => {
    for (const t of timers) clearTimeout(t);
  });

  // Title: the page title without its unread decoration; the decoration feeds the badge.
  win.on('page-title-updated', (event, title) => {
    event.preventDefault();
    try {
      win.setTitle(stripBadge(title) || ctx.spec.name);
      ctx.setTitleUnread(parseBadge(title, ctx.spec.badgePattern));
    } catch (err) {
      ctx.log.warn('title update failed', err);
    }
  });

  // Keep-alive apps hide instead of closing, but only while a tray icon is really showing
  // (ctx.hasTray: our Tray exists *and* a StatusNotifier host is on the bus, see tray.ts).
  // Without one, a hidden window would have no visible way back, so close quits instead.
  win.on('close', (event) => {
    if (!shouldHideOnClose(ctx)) return;
    event.preventDefault();
    win.hide();
    ctx.log.info('window hidden (keep-alive)');
  });

  decorateWindow(ctx, win, 'main', hooks);
  attachErrorPage(ctx, wc);
  attachOfflineRecovery(ctx, wc);

  // Renderer crashes: reload, but not in a loop.
  const crashes: number[] = [];
  wc.on('render-process-gone', (_event, details) => {
    ctx.log.error(`renderer gone: ${details.reason} (exit code ${details.exitCode})`);
    if (details.reason === 'clean-exit' || ctx.quitting) return;
    const now = Date.now();
    while (crashes.length > 0 && now - crashes[0]! > 60_000) crashes.shift();
    crashes.push(now);
    setTimeout(() => {
      if (win.isDestroyed()) return;
      if (crashes.length > 3) {
        ctx.log.error('renderer keeps crashing; showing the error page instead of reloading');
        wc.loadURL(errorPageUrl(ctx.spec.url, -1, `The page crashed (${details.reason})`, ctx.spec.name)).catch(() => undefined);
      } else {
        wc.reload();
      }
    }, 1000);
  });
  wc.on('unresponsive', () => ctx.log.warn('page unresponsive'));
  wc.on('responsive', () => ctx.log.info('page responsive again'));
  return win;
}

/** Close hides (keep-alive) only with a working tray to bring the window back from. */
export function shouldHideOnClose(ctx: Pick<AppContext, 'quitting' | 'hasTray'> & { spec: Pick<AppContext['spec'], 'keepAlive'> }): boolean {
  return !ctx.quitting && ctx.spec.keepAlive && ctx.hasTray;
}

/** A small About window showing vitrine://app/about.html (frameless, glass like the app). */
export function openAboutWindow(ctx: AppContext, hooks: WindowHooks): BrowserWindow {
  const existing = ctx.aboutWin;
  if (existing && !existing.isDestroyed()) {
    existing.show();
    existing.focus();
    return existing;
  }
  const parent = ctx.liveWindow();
  const win = new BrowserWindow({
    width: 440,
    height: 560,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    roundedCorners: false,
    resizable: true,
    show: false,
    autoHideMenuBar: true,
    title: `About Vitrine — ${ctx.spec.name}`,
    icon: windowIconPath(ctx.spec),
    ...(parent && parent.isVisible() ? { parent } : {}),
    webPreferences: {
      preload: PRELOAD_PATH,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      partition: `persist:${ctx.id}`,
      spellcheck: false,
      additionalArguments: ['--vitrine-notifications=denied'],
    },
  });
  ctx.aboutWin = win;
  win.once('closed', () => {
    if (ctx.aboutWin === win) ctx.aboutWin = null;
  });
  win.once('ready-to-show', () => win.show());
  setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) win.show();
  }, 3000);
  decorateWindow(ctx, win, 'aux', hooks);
  const q = new URLSearchParams({
    app: ctx.spec.name,
    id: ctx.id,
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
  });
  win.loadURL(`vitrine://app/about.html?${q.toString()}`).catch((err: unknown) => ctx.log.warn('about page failed to load', err));
  return win;
}

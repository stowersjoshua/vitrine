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
 */
import * as path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { parseBadge, stripBadge } from '../core/title';
import type { AppContext } from './context';
import { attachErrorPage } from './errorpage';
import { windowIconPath } from './icons';
import { attachNavigation, type WindowRole } from './navigation';
import { notificationsAllowed } from './notifications';
import { attachContextMenu, attachShortcuts } from './shortcuts';
import { errorPageUrl } from './util';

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
      const source = details.sourceId || details.frame?.url || '';
      if (!source.toLowerCase().startsWith('vitrine:')) return;
      ctx.log.warn(`page error (${source.split(/[?#]/)[0]}:${details.lineNumber}): ${details.message.slice(0, 300)}`);
    } catch {
      /* frame gone */
    }
  });
}

export function createMainWindow(ctx: AppContext, hooks: WindowHooks): BrowserWindow {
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
  const show = (why: string) => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    ctx.log.debug(`window shown (${why})`);
    win.show();
  };
  win.once('ready-to-show', () => show('ready-to-show'));
  const fallback = setTimeout(() => show('3 s fallback'), 3000);
  win.once('closed', () => clearTimeout(fallback));

  // Title: the page title without its unread decoration; the decoration feeds the badge.
  win.on('page-title-updated', (event, title) => {
    event.preventDefault();
    try {
      win.setTitle(stripBadge(title) || ctx.spec.name);
      ctx.setUnread(parseBadge(title, ctx.spec.badgePattern));
    } catch (err) {
      ctx.log.warn('title update failed', err);
    }
  });

  // Keep-alive apps hide instead of closing (a tray click or `vitrine focus` brings them back).
  win.on('close', (event) => {
    if (ctx.quitting || !ctx.spec.keepAlive) return;
    event.preventDefault();
    win.hide();
    ctx.log.info('window hidden (keep-alive)');
  });

  decorateWindow(ctx, win, 'main', hooks);
  attachErrorPage(ctx, wc);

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

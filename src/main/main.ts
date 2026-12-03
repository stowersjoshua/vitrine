/**
 * Electron main-process entry.
 *
 *   electron dist/main/main.js run <id> [--url U] [--devtools]   (development, via `vitrine run`)
 *   vitrine run <id> | vitrine <id>                               (packaged: the Electron binary is the CLI)
 *   vitrine <any other command>                                   → src/cli main(), then exit
 *
 * Before `ready` (research §9, §15, §16, §18):
 *   app.setDesktopName('vitrine-<id>.desktop')  Wayland app_id / WM_CLASS / portal id `vitrine-<id>`
 *   app.setName(app name)                       notifications, tray id (not the app-id)
 *   userData = appDataDir(id)                   per-app profile, and the single-instance lock is per userData
 *   app.userAgentFallback = cleaned UA          service and shared workers ignore the session UA
 *   protocol.registerSchemesAsPrivileged        vitrine:// (once, before ready)
 *   app.requestSingleInstanceLock({ argv })     a second `vitrine run <id>` focuses this one
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app, dialog, Menu, session, shell } from 'electron';
import { loadConfig, resolveApp } from '../core/config';
import { desktopFileName } from '../core/desktop';
import { decideLink, isSafeExternal } from '../core/links';
import { appDataDir, stateDir } from '../core/paths';
import type { AppSpec } from '../core/types';
import { resolveUserAgent } from '../core/useragent';
import { captureWindow } from './capture';
import { AppContext } from './context';
import { startControlServer, type ControlServer } from './control';
import { focusAppWindow } from './focus';
import { runInspect } from './inspect';
import { createLogger, type Logger } from './log';
import { installExternalBridge, openExternal } from './navigation';
import { Notifications } from './notifications';
import { handleVitrineProtocol, registerVitrineScheme } from './protocol';
import { installScreenShare } from './screenshare';
import { configureSession, firefoxIdentityReady, presentAsFirefox } from './session';
import { toggleDevTools } from './shortcuts';
import { Theming } from './theming';
import { TrayController } from './tray';
import { appArgv, errorMessage, parseRunArgs, redactUrl, stripChromiumSwitches, type RunArgs } from './util';
import { createMainWindow, openAboutWindow, type WindowHooks } from './window';

// ---------------------------------------------------------------------------------------
// CLI mode
// ---------------------------------------------------------------------------------------

function flushThenExit(code: number): void {
  let pending = 2;
  let exited = false;
  const exit = () => {
    if (exited) return;
    exited = true;
    app.exit(code);
  };
  const done = () => {
    if (--pending === 0) exit();
  };
  setTimeout(exit, 1000); // a closed pipe may never call back
  try {
    process.stdout.write('', done);
    process.stderr.write('', done);
  } catch {
    exit();
  }
}

function runCli(args: string[]): void {
  void (async () => {
    let code = 1;
    try {
      const cli = require('../cli') as typeof import('../cli');
      const result = await cli.main(stripChromiumSwitches(args));
      code = typeof result === 'number' ? result : 0;
    } catch (err) {
      process.stderr.write(`vitrine: ${errorMessage(err)}\n`);
    }
    flushThenExit(code);
  })();
}

// ---------------------------------------------------------------------------------------
// App mode
// ---------------------------------------------------------------------------------------

function installProcessGuards(log: Logger): void {
  process.on('unhandledRejection', (reason) => log.error('unhandled promise rejection', reason));
  // Without a listener Electron shows a modal "JavaScript error in the main process" dialog.
  process.on('uncaughtException', (err) => log.error('uncaught exception', err));
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => {
      log.info(`${signal}: quitting`);
      app.quit();
    });
  }
}

function focusMain(ctx: AppContext): Promise<void> {
  return focusAppWindow(ctx.liveWindow(), { id: ctx.id, log: ctx.log }).then(() => undefined);
}

/** Load a URL already known to belong in the main window, and bring the window up. */
function loadInMain(ctx: AppContext, url: string, why: string): void {
  const win = ctx.liveWindow();
  if (!win) return;
  ctx.log.info(`loading in the main window (${why}): ${redactUrl(url)}`);
  if (!win.isVisible()) void focusMain(ctx);
  win.loadURL(url).catch((err: unknown) => ctx.log.debug(`load (${why}) did not finish: ${errorMessage(err)}`));
}

/** Navigate the main window to a URL from outside (--url, control), if it is in-app. */
function navigateFromOutside(ctx: AppContext, url: string, why: string): boolean {
  if (decideLink(url, ctx.spec, 'navigate') !== 'internal') {
    ctx.log.warn(`ignoring ${why} URL ${redactUrl(url)}: not part of ${ctx.id}`);
    return false;
  }
  loadInMain(ctx, url, why);
  return true;
}

function openCurrentInBrowser(ctx: AppContext): void {
  const url = ctx.liveWindow()?.webContents.getURL() ?? ctx.spec.url;
  if (isSafeExternal(url)) openExternal(ctx, url, 'open in browser');
  else openExternal(ctx, ctx.spec.url, 'open in browser');
}

async function inspectAndNotify(ctx: AppContext, notifications: Notifications): Promise<void> {
  try {
    const report = await runInspect(ctx);
    const file = report.file;
    notifications.notify({
      title: 'Surface census saved',
      body: `${report.tokens.length} colour tokens, ${report.surfaces.length} opaque surfaces.${file ? ' Click to show the file.' : ''}`,
      ...(file ? { onClick: () => shell.showItemInFolder(file) } : {}),
    });
  } catch (err) {
    ctx.log.warn('inspect failed', err);
    notifications.notify({ title: 'Surface census failed', body: errorMessage(err) });
  }
}

async function screenshotAndNotify(ctx: AppContext, notifications: Notifications): Promise<void> {
  try {
    const shot = await captureWindow(ctx.liveWindow(), ctx.id, null);
    ctx.log.info(`screenshot: ${shot.width}×${shot.height} → ${shot.file}`);
    notifications.notify({
      title: 'Screenshot saved',
      body: `${path.basename(shot.file)} (${shot.width}×${shot.height}). Click to show the file.`,
      onClick: () => shell.showItemInFolder(shot.file),
    });
  } catch (err) {
    ctx.log.warn('screenshot failed', err);
    notifications.notify({ title: 'Screenshot failed', body: errorMessage(err) });
  }
}

/** The second instance's arguments, from additionalData (exact) or its argv (fallback). */
function forwardedRunArgs(argv: string[], data: unknown): RunArgs | null {
  const fromData = data && typeof data === 'object' ? (data as { argv?: unknown }).argv : undefined;
  const args = Array.isArray(fromData) ? fromData.filter((a): a is string => typeof a === 'string') : appArgv(argv, Boolean(process.defaultApp));
  const parsed = parseRunArgs(args);
  return parsed.kind === 'run' ? parsed : null;
}

function onSecondInstance(ctx: AppContext, fwd: RunArgs | null): void {
  ctx.log.info('second instance: focusing');
  ctx.lastActivation = Date.now();
  // The second process's XDG_ACTIVATION_TOKEN is forwarded, so win.focus() would work here
  // too (research §7); niri IPC first anyway, since a hidden window must be mapped again.
  void focusMain(ctx);
  if (fwd?.url) navigateFromOutside(ctx, fwd.url, '--url');
  if (fwd?.devtools) ctx.liveWindow()?.webContents.openDevTools({ mode: 'detach' });
}

async function bootstrap(run: RunArgs, log: Logger, spec: AppSpec, config: AppContext['config'], userAgent: string): Promise<AppContext> {
  Menu.setApplicationMenu(null); // no default menu, so no stray accelerators (Ctrl+W, Ctrl+R…): those keys belong to the page

  const ses = session.fromPartition(`persist:${run.id}`);
  const ctx = new AppContext({ id: run.id, spec, config, log, session: ses, userAgent, devtools: run.devtools });
  const env = process.env;
  log.info(
    `starting ${run.id}: Electron ${process.versions.electron}, Chrome ${process.versions.chrome}, pid ${process.pid}, ` +
      `${env.WAYLAND_DISPLAY ? 'Wayland' : 'no WAYLAND_DISPLAY'}${env.NIRI_SOCKET ? ', niri' : ''}, log ${log.file ?? 'stderr'}`,
  );
  if (env.WAYLAND_DISPLAY && env.XDG_SESSION_TYPE !== 'wayland' && !app.commandLine.hasSwitch('ozone-platform')) {
    log.warn('XDG_SESSION_TYPE is not "wayland" and --ozone-platform is not set: Electron may be running under XWayland (no app-id, no blur rules)');
  }

  handleVitrineProtocol(ses, log);
  const notifications = new Notifications(ctx, { focus: () => focusMain(ctx) });
  notifications.install();
  configureSession(ctx, notifications);
  installScreenShare(ctx);
  installExternalBridge(ctx);

  const theming = new Theming(ctx);
  theming.install();
  ctx.theming = theming;
  ctx.inspector = { run: () => runInspect(ctx) };

  const hooks: WindowHooks = {
    loadInMain: (url) => loadInMain(ctx, url, 'window.open'),
    inspect: () => void inspectAndNotify(ctx, notifications),
    screenshot: () => void screenshotAndNotify(ctx, notifications),
  };
  const win = createMainWindow(ctx, hooks, { themeReady: theming.firstCss });
  ctx.win = win;
  win.on('closed', () => {
    if (ctx.win === win) ctx.win = null;
  });

  // LauncherEntry badge: harmless where unsupported (Waybar), lights up KDE / Dash-to-Dock.
  ctx.on('changed', (what) => {
    if (what !== 'unread') return;
    try {
      app.setBadgeCount(ctx.unread !== null && ctx.unread > 0 ? ctx.unread : 0);
    } catch {
      /* unsupported */
    }
  });

  let tray: TrayController | null = null;
  if (spec.tray) {
    tray = new TrayController(ctx, {
      focus: () => void focusMain(ctx),
      reload: () => ctx.liveWindow()?.webContents.reload(),
      openInBrowser: () => openCurrentInBrowser(ctx),
      about: () => openAboutWindow(ctx, hooks),
      quit: () => app.quit(),
    });
    // hasTray only while a StatusNotifier host (Waybar's tray module…) is on the bus: Tray
    // creation succeeds without one, and keep-alive must not hide into a tray nobody shows.
    ctx.hasTray = false;
    if (tray.create()) {
      tray.watchHost((present) => {
        if (present !== ctx.hasTray) log.info(`tray host ${present ? 'present: closing hides to the tray' : 'absent: closing quits'}`);
        ctx.hasTray = present;
      });
    }
  }

  let control: ControlServer | null = null;
  startControlServer(ctx, {
    focus: () => focusMain(ctx),
    reload: () => ctx.liveWindow()?.webContents.reload(),
    devtools: () => {
      const w = ctx.liveWindow();
      if (w) toggleDevTools(w.webContents);
    },
    navigate: (url) => loadInMain(ctx, url, 'control'),
    screenshot: (file) => captureWindow(ctx.liveWindow(), ctx.id, file),
    quit: () => app.quit(),
  })
    .then((server) => {
      control = server;
      if (ctx.quitting) server?.close();
    })
    .catch((err: unknown) => log.warn('control server failed to start', err));

  app.on('will-quit', () => {
    control?.close();
    tray?.destroy();
    theming.dispose();
    notifications.dispose();
    log.info('quit');
  });

  let start = spec.url;
  if (run.url !== undefined) {
    if (decideLink(run.url, spec, 'navigate') === 'internal') start = run.url;
    else log.warn(`--url ${redactUrl(run.url)} is not part of ${run.id}; opening the start page`);
  }
  // An app that presents itself as Firefox must do so from its first page.
  await firefoxIdentityReady(win.webContents);
  // Failures surface through did-fail-load (errorpage.ts); the promise only needs a catch.
  win.loadURL(start).catch((err: unknown) => log.debug(`initial load did not finish: ${errorMessage(err)}`));
  if (run.devtools) win.webContents.openDevTools({ mode: 'detach' });
  return ctx;
}

function startApp(run: RunArgs, args: string[]): void {
  const log = createLogger({ dir: path.join(stateDir(), 'logs'), name: run.id });
  installProcessGuards(log);

  const { config, warnings } = loadConfig();
  let spec: AppSpec;
  try {
    spec = resolveApp(config, run.id);
  } catch (err) {
    process.stderr.write(`${errorMessage(err)}\n`);
    log.error(`unknown app "${run.id}"`);
    flushThenExit(2);
    return;
  }
  for (const w of warnings) log.warn(`config: ${w}`);
  // In a terminal (`vitrine run --foreground`, `electron dist/main/main.js run …`) say so there too.
  if (warnings.length > 0 && process.stderr.isTTY && !log.debugEnabled) {
    process.stderr.write(`vitrine: ${warnings.length} config warning(s); the affected settings use their defaults:\n${warnings.map((w) => `  - ${w}\n`).join('')}`);
  }

  // App identity. Must precede `ready` and the first BrowserWindow.
  app.setDesktopName(desktopFileName(run.id));
  const electronUa = app.userAgentFallback; // read before setName adds the app name to it
  app.setName(spec.name);
  const userData = appDataDir(run.id);
  try {
    fs.mkdirSync(userData, { recursive: true, mode: 0o700 }); // setPath throws for a missing dir
    app.setPath('userData', userData);
  } catch (err) {
    log.error(`cannot use ${userData}`, err);
    process.stderr.write(`vitrine: cannot use ${userData}: ${errorMessage(err)}\n`);
    flushThenExit(1);
    return;
  }
  const userAgent = resolveUserAgent(spec, electronUa);
  app.userAgentFallback = userAgent;
  registerVitrineScheme();
  if (process.env.VITRINE_DISABLE_GPU === '1') {
    app.disableHardwareAcceleration();
    log.info('hardware acceleration disabled (VITRINE_DISABLE_GPU=1)');
  }

  if (!app.requestSingleInstanceLock({ argv: args })) {
    log.info(`${run.id} is already running; handed over to it`);
    app.quit();
    return;
  }

  let ctx: AppContext | null = null;
  const early: (RunArgs | null)[] = [];
  app.on('second-instance', (_event, argv, _cwd, data) => {
    const fwd = forwardedRunArgs(argv, data);
    if (ctx) onSecondInstance(ctx, fwd);
    else early.push(fwd);
  });
  app.on('before-quit', () => {
    if (ctx) ctx.quitting = true;
  });
  app.on('window-all-closed', () => {
    // Keep-alive windows hide instead of closing, so this only fires on a real close.
    if (ctx?.spec.keepAlive && ctx.hasTray && !ctx.quitting) return;
    app.quit();
  });
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (e) => e.preventDefault());
    if (contents.getType() === 'window') void presentAsFirefox(contents, userAgent, log); // only with a Firefox user-agent
  });

  app
    .whenReady()
    .then(() => bootstrap(run, log, spec, config, userAgent))
    .then((c) => {
      ctx = c;
      for (const fwd of early.splice(0)) onSecondInstance(c, fwd);
    })
    .catch((err: unknown) => {
      log.error('startup failed', err);
      try {
        dialog.showErrorBox('Vitrine', `${spec.name} could not start: ${errorMessage(err)}\n\nLog: ${log.file ?? 'stderr'}`);
      } catch {
        /* no display */
      }
      app.exit(1);
    });
}

function main(): void {
  const args = appArgv(process.argv, Boolean(process.defaultApp));
  const parsed = parseRunArgs(args);
  if (parsed.kind === 'cli') runCli(parsed.args);
  else if (parsed.kind === 'error') {
    process.stderr.write(`${parsed.message}\n`);
    flushThenExit(2);
  } else startApp(parsed, args);
}

main();

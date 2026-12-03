/**
 * Per-app session (`persist:<id>`): permissions, user agent and client hints, spellcheck,
 * downloads.
 *
 * Permissions: the handlers decide for every window and frame of the session (the main
 * window, popups, iframes, workers), so each grant is origin-aware (navpolicy.ts
 * decidePermission): what `app.permissions` lists, only for the app's own origins
 * (`domains`, https), only in the main window (popups on the app's origins get fullscreen
 * and clipboard writes). Identity providers, pages reached through the sign-in leniency,
 * popups on other origins and third-party iframes get nothing. Request and check handlers
 * agree (Notification.permission reads the check handler; research §13). Electron 45 reports
 * screen capture as 'display-capture', separately from 'media' (microphone/camera), so screen
 * sharing needs both listed (research §12; screenshare.ts applies the same origin rule).
 *
 * `openExternal` (Chromium's external-protocol path for sub-frames) is always answered "no";
 * Vitrine opens the link itself through navigation.ts openExternal(), so sub-frames get the
 * same scheme allow-list, user-gesture requirement and rate limit as everything else.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { app, shell, type WebContents } from 'electron';
import { isAppOrigin } from '../core/links';
import { acceptLanguageList, chromeMajor, clientHintBrands, formatSecChUa, navigatorShimFor } from '../core/useragent';
import type { Logger } from './log';
import type { AppContext } from './context';
import { hasRecentActivation, isPopup, openExternal } from './navigation';
import { decidePermission, requestOrigin, type PermissionWindow } from './navpolicy';
import type { Notifications } from './notifications';
import { rateLimiter, redactUrl, reserveUniqueFile, sanitizeFilename } from './util';

/** Is `permission` listed for this app at all? (Origin checks are in decidePermission.) */
export function permissionListed(ctx: AppContext, permission: string): boolean {
  return permission !== 'openExternal' && ctx.spec.permissions.includes(permission);
}

function originOf(url: string | undefined): string {
  if (!url) return '<unknown>';
  try {
    const o = new URL(url).origin;
    return o === 'null' ? redactUrl(url) : o;
  } catch {
    return redactUrl(url);
  }
}

/** Which of our windows a web contents is. */
function windowOf(ctx: AppContext, wc: WebContents | null): PermissionWindow {
  if (!wc) return 'worker';
  try {
    if (wc.isDestroyed()) return 'other';
    const main = ctx.liveWindow();
    if (main && main.webContents.id === wc.id) return 'main';
    if (isPopup(wc)) return 'popup';
  } catch {
    /* going away */
  }
  return 'other';
}

/** Origin of a window's top-level document (inherited for about:blank), or undefined. */
function topOriginOf(wc: WebContents | null): string | undefined {
  if (!wc) return undefined;
  try {
    const o = wc.mainFrame.origin;
    if (o && o !== 'null') return o;
    const url = wc.getURL();
    return url.toLowerCase().startsWith('vitrine:') ? url : undefined;
  } catch {
    return undefined;
  }
}

/** WebFrameMain.origin of the window's sub-frames showing `url` (for about:blank/srcdoc requesters). */
function subframeOrigins(wc: WebContents | null, url: string | undefined, isMainFrame: boolean): string[] {
  if (!wc || isMainFrame || !url || !/^about:|^$|^data:/i.test(url)) return [];
  try {
    const main = wc.mainFrame;
    return main.framesInSubtree.filter((f) => f !== main && !f.detached && f.url === url).map((f) => f.origin);
  } catch {
    return [];
  }
}

export function configurePermissions(ctx: AppContext): void {
  const ses = ctx.session;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const d = details as { requestingUrl?: string; isMainFrame?: boolean; securityOrigin?: string; externalURL?: string };
    if (permission === 'openExternal') {
      // Never let Chromium launch it: decide here, and open it ourselves if it passes.
      callback(false);
      handleExternalRequest(ctx, wc, d);
      return;
    }
    let ok = false;
    let origin: string | undefined;
    try {
      const top = topOriginOf(wc);
      origin = requestOrigin(d, top, subframeOrigins(wc, d.requestingUrl, d.isMainFrame === true));
      ok = decidePermission({ permission, app: ctx.spec, window: windowOf(ctx, wc), requestingOrigin: origin, topOrigin: top, isMainFrame: d.isMainFrame === true });
    } catch (err) {
      ctx.log.warn('permission handler failed', err);
    }
    const who = originOf(origin ?? d.requestingUrl);
    if (!ok) {
      const why = permissionListed(ctx, permission) ? "not one of the app's own origins or windows" : 'add it to permissions to allow';
      ctx.log.once(`deny:${permission}:${who}`, 'info', `permission denied: ${permission} for ${who} (${why})`);
    } else ctx.log.debug(`permission granted: ${permission} for ${who}`);
    callback(ok);
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    try {
      const top = topOriginOf(wc);
      const origin = details.securityOrigin && details.securityOrigin !== 'null' ? details.securityOrigin : requestingOrigin;
      const ok = decidePermission({ permission, app: ctx.spec, window: windowOf(ctx, wc), requestingOrigin: origin, topOrigin: top, isMainFrame: details.isMainFrame });
      if (!ok) ctx.log.once(`check:${permission}:${originOf(origin)}`, 'debug', `permission check denied: ${permission} for ${originOf(origin)}`);
      return ok;
    } catch {
      return false;
    }
  });
}

/**
 * Chromium asks for `openExternal` when a sub-frame (or a navigation Vitrine didn't intercept)
 * follows a non-web link (msteams:, mailto:, zoommtg:…). Open it ourselves when the window's
 * top-level page and the requesting frame are the app's own; navigation.ts openExternal()
 * then requires the allow-listed scheme, a recent user gesture and the shared rate limit.
 */
function handleExternalRequest(ctx: AppContext, wc: WebContents, d: { requestingUrl?: string; isMainFrame?: boolean; externalURL?: string }): void {
  try {
    const url = d.externalURL;
    if (!url) return;
    const top = topOriginOf(wc);
    const origin = requestOrigin(d, top, subframeOrigins(wc, d.requestingUrl, d.isMainFrame === true));
    if (!isAppOrigin(top, ctx.spec) || !isAppOrigin(origin, ctx.spec)) {
      ctx.log.info(`not opening ${redactUrl(url)} externally (frame): ${originOf(origin ?? d.requestingUrl)} is not one of the app's origins`);
      return;
    }
    openExternal(ctx, url, 'frame link', { wc });
  } catch (err) {
    ctx.log.warn('external link handling failed', err);
  }
}

/**
 * Session UA, plus `Sec-CH-UA` headers that match it. Electron sends only GREASE +
 * "Chromium"; desktop Chrome also sends "Google Chrome". Only requests that already carry
 * the headers are touched, and the listener returns immediately for the rest.
 */
export function configureUserAgent(ctx: AppContext): void {
  const ses = ctx.session;
  const ua = ctx.userAgent;
  try {
    ses.setUserAgent(ua);
  } catch (err) {
    ctx.log.warn('could not set the session user agent', err);
  }
  if (ctx.spec.userAgent.trim().toLowerCase() === 'electron') return;
  const brands = clientHintBrands(ua);
  if (brands.length === 0) return; // a custom non-Chrome UA: leave the hints alone
  const secChUa = formatSecChUa(brands);
  const electronChrome = process.versions.chrome ?? '';
  const fullSource = chromeMajor(ua) === Number.parseInt(electronChrome, 10) ? `Chrome/${electronChrome}` : ua;
  const fullList = formatSecChUa(clientHintBrands(fullSource, { full: true }));

  ses.webRequest.onBeforeSendHeaders({ urls: ['https://*/*', 'http://*/*'] }, (details, callback) => {
    try {
      const headers = details.requestHeaders;
      let changed = false;
      for (const name of Object.keys(headers)) {
        // Cheap pre-filter: every header we care about starts with "sec-ch-ua".
        if (name.length < 9 || (name.charCodeAt(0) | 32) !== 115 /* s */) continue;
        const lower = name.toLowerCase();
        if (lower === 'sec-ch-ua') {
          if (headers[name] !== secChUa) {
            headers[name] = secChUa;
            changed = true;
          }
        } else if (lower === 'sec-ch-ua-full-version-list') {
          if (headers[name] !== fullList) {
            headers[name] = fullList;
            changed = true;
          }
        }
      }
      callback(changed ? { requestHeaders: headers } : {});
    } catch {
      callback({});
    }
  });
}

const firefoxReady = new WeakMap<WebContents, Promise<void>>();

/**
 * For an app whose `user-agent` is a Firefox one: make what the page's JavaScript sees agree with
 * it. Setting the session UA only covers requests; `navigator` still describes Chromium, and
 * Google's sign-in refuses such a mix ("This browser or app may not be secure"). Chromium's own
 * override sets the UA and languages and drops the client hints; navigatorShimFor does the rest.
 * Needs the DevTools protocol attached, so apps with any other UA are left alone. A failure only
 * logs, and the app keeps the session UA.
 */
export function presentAsFirefox(wc: WebContents, ua: string, log: Logger): Promise<void> {
  const shim = navigatorShimFor(ua);
  if (!shim) return Promise.resolve();
  const existing = firefoxReady.get(wc);
  if (existing) return existing;
  const done = (async () => {
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
      await wc.debugger.sendCommand('Emulation.setUserAgentOverride', {
        userAgent: ua,
        acceptLanguage: acceptLanguageList([...app.getPreferredSystemLanguages(), app.getLocale()]),
        platform: 'Linux x86_64',
      });
      await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: shim, runImmediately: true });
    } catch (err) {
      log.warn('could not apply the Firefox identity to a window', err);
    }
  })();
  firefoxReady.set(wc, done);
  return done;
}

/**
 * Resolves once presentAsFirefox has run for `wc` (at once when it doesn't apply), or after
 * `timeoutMs`: before anything has loaded the command can sit unanswered, and a window must
 * never wait on it to load.
 */
export function firefoxIdentityReady(wc: WebContents, timeoutMs = 1500): Promise<void> {
  const p = firefoxReady.get(wc);
  return p ? Promise.race([p, new Promise<void>((r) => setTimeout(r, timeoutMs))]) : Promise.resolve();
}

/** Resolve configured languages against what Chromium's hunspell supports ('de' → 'de-DE'). */
export function resolveSpellLanguages(wanted: readonly string[], available: readonly string[]): { ok: string[]; unknown: string[] } {
  const ok: string[] = [];
  const unknown: string[] = [];
  for (const w of wanted) {
    const lw = w.toLowerCase().replace('_', '-');
    const hit = available.find((a) => a.toLowerCase() === lw) ?? available.find((a) => a.toLowerCase().startsWith(`${lw}-`));
    if (hit) {
      if (!ok.includes(hit)) ok.push(hit);
    } else unknown.push(w);
  }
  return { ok, unknown };
}

export function configureSpellcheck(ctx: AppContext): void {
  const ses = ctx.session;
  try {
    const wanted = ctx.spec.spellcheck;
    if (wanted.length === 0) {
      ses.setSpellCheckerEnabled(false);
      return;
    }
    const { ok, unknown } = resolveSpellLanguages(wanted, ses.availableSpellCheckerLanguages);
    if (unknown.length > 0) ctx.log.warn(`spellcheck: unsupported language(s) ${unknown.join(', ')}`);
    if (ok.length === 0) {
      ses.setSpellCheckerEnabled(false);
      return;
    }
    ses.setSpellCheckerLanguages(ok);
    ses.setSpellCheckerEnabled(true);
  } catch (err) {
    ctx.log.warn('spellcheck setup failed', err);
  }
}

/** `XDG_DOWNLOAD_DIR` (Chromium reads user-dirs.dirs for 'downloads'), else ~/Downloads. */
export function downloadsDir(): string {
  try {
    const p = app.getPath('downloads');
    if (p) return p;
  } catch {
    /* fall through */
  }
  return path.join(os.homedir(), 'Downloads');
}

/** Downloads in progress at once, per app; more are cancelled. */
export const MAX_ACTIVE_DOWNLOADS = 4;

/** Create `p` only if it doesn't exist (O_EXCL): false when it does. */
function createExclusive(p: string): boolean {
  try {
    fs.closeSync(fs.openSync(p, 'wx', 0o644));
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

/** Remove the empty placeholder a download never filled. */
function removePlaceholder(file: string): void {
  try {
    if (fs.lstatSync(file).size === 0) fs.unlinkSync(file);
  } catch {
    /* gone already */
  }
}

/**
 * Downloads are saved without a dialog, as before, but:
 *  - the name is sanitised (separators, control and bidi characters, leading dots) and
 *    reserved with an exclusive create, so nothing is ever overwritten, not even by a
 *    concurrent download in another Vitrine app;
 *  - at most {@link MAX_ACTIVE_DOWNLOADS} run at once and 20 start per minute; the rest are
 *    cancelled with a notification;
 *  - a download that no click or key press led to (a page starting it by itself) is
 *    announced with a notification when it starts; every download says when it is done.
 */
export function configureDownloads(ctx: AppContext, notifications: Notifications): void {
  let active = 0;
  const perMinute = rateLimiter(20, 60_000);
  const blockedNotice = rateLimiter(1, 30_000);
  ctx.session.on('will-download', (event, item, wc) => {
    try {
      if (active >= MAX_ACTIVE_DOWNLOADS || !perMinute()) {
        event.preventDefault();
        ctx.log.warn(`download refused: ${active >= MAX_ACTIVE_DOWNLOADS ? `${active} already in progress` : 'too many downloads this minute'}`);
        if (blockedNotice()) notifications.notify({ title: 'Download blocked', body: `${ctx.spec.name} tried to start too many downloads at once.` });
        return;
      }
      const dir = downloadsDir();
      fs.mkdirSync(dir, { recursive: true });
      const name = sanitizeFilename(item.getFilename());
      const file = reserveUniqueFile(dir, name, createExclusive);
      item.setSavePath(file);
      active++;
      const ext = path.extname(file).slice(0, 12) || '(none)';
      const userStarted = hasRecentActivation(wc);
      ctx.log.info(`download started (type ${ext}, ${item.getTotalBytes() || '?'} bytes${userStarted ? '' : ', not started by a click'})`);
      if (!userStarted) notifications.notify({ title: `${ctx.spec.name} is downloading`, body: path.basename(file) });
      item.once('done', (_e, state) => {
        active = Math.max(0, active - 1);
        ctx.log.info(`download ${state} (type ${ext})`);
        if (state === 'completed') {
          notifications.notify({
            title: 'Download complete',
            body: path.basename(file),
            onClick: () => shell.showItemInFolder(file),
          });
        } else {
          removePlaceholder(file);
          if (state === 'interrupted') notifications.notify({ title: 'Download failed', body: path.basename(file) });
        }
      });
    } catch (err) {
      // Never fall back to Electron's save dialog or an unchecked path: cancel.
      event.preventDefault();
      ctx.log.error('download setup failed; cancelled', err);
      notifications.notify({ title: 'Download failed', body: `Could not save to ${downloadsDir()}` });
    }
  });
}

export function configureSession(ctx: AppContext, notifications: Notifications): void {
  const steps: [string, () => void][] = [
    ['permissions', () => configurePermissions(ctx)],
    ['user agent', () => configureUserAgent(ctx)],
    ['spellcheck', () => configureSpellcheck(ctx)],
    ['downloads', () => configureDownloads(ctx, notifications)],
  ];
  for (const [name, step] of steps) {
    try {
      step();
    } catch (err) {
      ctx.log.error(`session: ${name} setup failed`, err);
    }
  }
}

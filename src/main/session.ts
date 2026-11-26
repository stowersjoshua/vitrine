/**
 * Per-app session (`persist:<id>`): permissions, user agent and client hints, spellcheck,
 * downloads.
 *
 * Permissions: grant exactly what `app.permissions` lists, deny the rest, in both the request
 * and the check handler (Notification.permission reads the check handler; research §13).
 * Electron 45 reports screen capture as 'display-capture', separately from 'media'
 * (microphone/camera), so screen sharing needs both listed (research §12).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { app, shell } from 'electron';
import { isSafeExternal } from '../core/links';
import { chromeMajor, clientHintBrands, formatSecChUa } from '../core/useragent';
import type { AppContext } from './context';
import type { Notifications } from './notifications';
import { redactUrl, sanitizeFilename, uniqueFilename } from './util';

/** Is `permission` granted for this app? `externalURL` is given for 'openExternal' requests. */
export function permissionGranted(ctx: AppContext, permission: string, externalURL?: string): boolean {
  const list = ctx.spec.permissions;
  switch (permission) {
    case 'openExternal':
      // Chromium asks this for external-protocol links in sub-frames (msteams:, zoommtg:…).
      // Same policy as navigation: only what isSafeExternal() accepts.
      return list.includes('openExternal') || (externalURL !== undefined && isSafeExternal(externalURL));
    default:
      return list.includes(permission);
  }
}

function originOf(url: string | undefined): string {
  if (!url) return '<unknown>';
  try {
    return new URL(url).origin;
  } catch {
    return redactUrl(url);
  }
}

export function configurePermissions(ctx: AppContext): void {
  const ses = ctx.session;
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const external = 'externalURL' in details ? (details as { externalURL?: string }).externalURL : undefined;
    let ok = false;
    try {
      ok = permissionGranted(ctx, permission, external);
    } catch (err) {
      ctx.log.warn('permission handler failed', err);
    }
    if (!ok) ctx.log.once(`deny:${permission}:${originOf(details.requestingUrl)}`, 'info', `permission denied: ${permission} for ${originOf(details.requestingUrl)} (add it to permissions to allow)`);
    else ctx.log.debug(`permission granted: ${permission} for ${originOf(details.requestingUrl)}`);
    callback(ok);
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    try {
      const ok = permissionGranted(ctx, permission);
      if (!ok) ctx.log.once(`check:${permission}:${originOf(requestingOrigin)}`, 'debug', `permission check denied: ${permission} for ${originOf(requestingOrigin)}`);
      return ok;
    } catch {
      return false;
    }
  });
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

/** Save downloads straight to the downloads folder with a unique name; notify when done. */
export function configureDownloads(ctx: AppContext, notifications: Notifications): void {
  const reserved = new Set<string>();
  ctx.session.on('will-download', (_event, item) => {
    try {
      const dir = downloadsDir();
      fs.mkdirSync(dir, { recursive: true });
      const file = uniqueFilename(dir, sanitizeFilename(item.getFilename()), (p) => reserved.has(p) || fs.existsSync(p));
      reserved.add(file);
      item.setSavePath(file);
      const ext = path.extname(file).slice(0, 12) || '(none)';
      ctx.log.info(`download started (type ${ext}, ${item.getTotalBytes() || '?'} bytes)`);
      item.once('done', (_e, state) => {
        reserved.delete(file);
        ctx.log.info(`download ${state} (type ${ext})`);
        if (state === 'completed') {
          notifications.notify({
            title: 'Download complete',
            body: path.basename(file),
            onClick: () => shell.showItemInFolder(file),
          });
        } else if (state === 'interrupted') {
          notifications.notify({ title: 'Download failed', body: path.basename(file) });
        }
      });
    } catch (err) {
      // Without a save path Electron falls back to its own save dialog.
      ctx.log.error('download setup failed', err);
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

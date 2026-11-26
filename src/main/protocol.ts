/**
 * `vitrine://` — Vitrine's bundled pages:
 *
 *   vitrine://lab/*    → assets/lab/*     (Theme Lab)
 *   vitrine://app/*    → assets/pages/*   (offline page, About)
 *   vitrine://brand/*  → assets/brand/*   (logo, icons)
 *
 * The scheme is registered as privileged before `ready` (standard for relative URLs and
 * storage, secure for a secure context, fetch + CORS so pages can fetch their own assets;
 * research §18), and handled per session: a window on `persist:<id>` needs
 * `ses.protocol.handle`, the global `protocol.handle` would not reach it.
 *
 * Only Vitrine's own pages and browser-initiated loads (loadURL) may read these assets; a
 * remote page that tries to fetch or frame `vitrine://` gets a 403.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { protocol, type Session } from 'electron';
import type { Logger } from './log';
import { mimeTypeFor, redactUrl, resolveAssetPath } from './util';

export const VITRINE_PROTOCOL = 'vitrine';

/** `<package>/assets`: `dist/main/../../assets` in development and inside the asar. */
export const ASSETS_ROOT = path.join(__dirname, '../../assets');

const HOST_DIRS: Readonly<Record<string, string>> = Object.freeze({ lab: 'lab', app: 'pages', brand: 'brand' });

/** Must run before `app` is ready, exactly once. */
export function registerVitrineScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: VITRINE_PROTOCOL,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
    },
  ]);
}

/** Absolute path of a bundled asset, e.g. assetPath('brand', 'png/icon-256.png'). */
export function assetPath(host: keyof typeof HOST_DIRS | string, rel: string): string {
  return path.join(ASSETS_ROOT, HOST_DIRS[host] ?? host, rel);
}

function textResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' },
  });
}

/** Install the `vitrine:` handler on a session. Safe to call more than once per session. */
export function handleVitrineProtocol(ses: Session, log: Logger): void {
  try {
    if (ses.protocol.isProtocolHandled(VITRINE_PROTOCOL)) return;
  } catch {
    /* older API shape: just try to handle */
  }
  ses.protocol.handle(VITRINE_PROTOCOL, async (request: Request): Promise<Response> => {
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') return textResponse(405, 'method not allowed');
      const url = new URL(request.url);
      const initiator = (request as Request & { initiatorOrigin?: string }).initiatorOrigin;
      if (initiator !== undefined && initiator !== '' && !initiator.toLowerCase().startsWith(`${VITRINE_PROTOCOL}://`)) {
        log.warn(`protocol: refused ${redactUrl(request.url)} requested by ${initiator === 'null' ? 'an opaque origin' : redactUrl(initiator)}`);
        return textResponse(403, 'forbidden');
      }
      const dir = HOST_DIRS[url.hostname];
      if (!dir) return textResponse(404, 'not found');
      const root = path.join(ASSETS_ROOT, dir);
      const file = resolveAssetPath(root, url.pathname);
      if (!file) {
        log.warn(`protocol: refused path outside ${dir}/: ${url.pathname.slice(0, 80)}`);
        return textResponse(403, 'forbidden');
      }
      let data: Buffer;
      try {
        data = await fs.readFile(file);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'EISDIR' || code === 'ENOTDIR') {
          log.debug(`protocol: 404 ${url.hostname}${url.pathname}`);
          return textResponse(404, 'not found');
        }
        throw err;
      }
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(data), {
        status: 200,
        headers: {
          'content-type': mimeTypeFor(file),
          'content-length': String(data.length),
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-cache',
        },
      });
    } catch (err) {
      log.error(`protocol: failed to serve ${redactUrl(request.url)}`, err);
      return textResponse(500, 'internal error');
    }
  });
}

/**
 * Pure helpers for the Electron main process. Node built-ins only, never `electron`, so
 * they can be unit-tested with vitest (test/main-util.test.ts).
 */
import * as path from 'node:path';
import { isValidAppId } from '../core/config';
import type { ControlCommand, ControlRequest } from '../core/control';
import { hostMatchesAny } from '../core/links';
import type { NiriWindow } from '../core/niri-ipc';
import { multiLine, singleLine, stripBidi } from '../core/text';

// ---------------------------------------------------------------------------------------
// argv
// ---------------------------------------------------------------------------------------

/** Commands handled by the CLI (src/cli) rather than by opening a window. */
export const CLI_COMMANDS: readonly string[] = Object.freeze([
  'focus',
  'list',
  'ls',
  'add',
  'install',
  'uninstall',
  'remove',
  'niri',
  'theme',
  'doctor',
  'inspect',
  'config',
  'help',
  'version',
  'completion',
]);

export interface RunArgs {
  kind: 'run';
  id: string;
  url?: string;
  devtools: boolean;
}

export type ParsedArgs = RunArgs | { kind: 'cli'; args: string[] } | { kind: 'error'; message: string };

/**
 * Chromium/Electron switches that may sit on the real argv (the CLI adds
 * `--ozone-platform=wayland`, Chromium appends `--original-process-start-time`, users add
 * `--disable-gpu`). They mean nothing to Vitrine's own parser.
 */
const CHROMIUM_SWITCH = /^--(?:ozone-|enable-|disable-|no-sandbox|no-zygote|original-process-start-time|inspect|remote-debugging|js-flags|lang=|force-|use-gl|use-angle|gtk-version|wayland-|in-process-gpu|ignore-gpu|log-level|v=|vmodule|user-data-dir|class=|name=)/;

export function stripChromiumSwitches(args: readonly string[]): string[] {
  return args.filter((a) => !CHROMIUM_SWITCH.test(a));
}

/**
 * The user's arguments from `process.argv`. In development (`electron [switches] dist/main/main.js run x`,
 * `process.defaultApp` true) they follow the script path; in a packaged build they follow the binary.
 */
export function appArgv(argv: readonly string[], defaultApp: boolean): string[] {
  if (!defaultApp) return argv.slice(1);
  for (let i = 1; i < argv.length; i++) {
    if (!argv[i]!.startsWith('-')) return argv.slice(i + 1);
  }
  return [];
}

/**
 * `run <id> [--url U] [--devtools]`, a bare `<id>`, or anything else → the CLI.
 * Unknown `--switches` are ignored in run mode (they are usually Chromium's).
 */
export function parseRunArgs(input: readonly string[]): ParsedArgs {
  const args = stripChromiumSwitches(input);
  const positional: string[] = [];
  let url: string | undefined;
  let devtools = false;
  let wantsCli = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (a === '--url') {
      const v = args[i + 1];
      if (v === undefined) return { kind: 'error', message: 'vitrine run: --url needs a value' };
      url = v;
      i++;
      continue;
    }
    if (a.startsWith('--url=')) {
      url = a.slice('--url='.length);
      continue;
    }
    if (a === '--devtools') {
      devtools = true;
      continue;
    }
    if (a === '-h' || a === '--help' || a === '-v' || a === '--version') wantsCli = true;
    if (a.startsWith('-')) continue;
    positional.push(a);
  }
  const [first, second] = positional;
  if (first === 'run') {
    if (wantsCli && second === undefined) return { kind: 'cli', args };
    if (second === undefined) return { kind: 'error', message: 'usage: vitrine run <id> [--url URL] [--devtools]' };
    if (!isValidAppId(second)) return { kind: 'error', message: `vitrine run: invalid app id ${JSON.stringify(second)}` };
    return url === undefined ? { kind: 'run', id: second, devtools } : { kind: 'run', id: second, url, devtools };
  }
  if (first === undefined || wantsCli || CLI_COMMANDS.includes(first) || !isValidAppId(first) || positional.length > 1) {
    return { kind: 'cli', args };
  }
  return url === undefined ? { kind: 'run', id: first, devtools } : { kind: 'run', id: first, url, devtools };
}

// ---------------------------------------------------------------------------------------
// Logging hygiene
// ---------------------------------------------------------------------------------------

/**
 * A URL safe to log: scheme and host only, with `/…` standing for any path, query or
 * fragment. Paths carry mailbox, message, conversation and meeting ids, and queries carry
 * tokens, so the log is not a browsing history. Credentials are never included.
 */
export function redactUrl(url: string | undefined | null): string {
  if (!url) return '<none>';
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return '<invalid url>';
  }
  const scheme = u.protocol;
  if (scheme === 'data:' || scheme === 'blob:' || scheme === 'javascript:') return `${scheme}…`;
  if (scheme === 'about:') return `about:${u.pathname.slice(0, 16)}`;
  if (u.host === '') return `${scheme}…`;
  const rest = (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash ? '/…' : '/';
  return `${scheme}//${u.host}${rest}`;
}

/**
 * Page-derived text for a log line: one line (newlines and other control characters become
 * spaces, escape sequences and bidi controls go), clipped to `max` characters. A page can't
 * forge log entries or hide text with it.
 */
export function logSafe(s: unknown, max = 300): string {
  return singleLine(typeof s === 'string' ? s : String(s ?? ''), max);
}

// ---------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------

/**
 * A file name safe to create in a directory and to show: no separators, no control
 * characters (C0, C1, DEL), no bidi controls or other invisible format characters (an
 * override would make `invoice<U+202E>fdp.desktop` display as `invoicepotksed.pdf`),
 * no leading dots, at most 200 bytes.
 */
export function sanitizeFilename(name: string): string {
  let out = stripBidi(name ?? '')
    .replace(/[/\\\0]/g, '_')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '')
    .trim();
  out = out.replace(/^\.+/, (m) => '_'.repeat(m.length));
  if (out === '' || out === '_' || out === '__') return 'download';
  if (Buffer.byteLength(out) > 200) {
    const ext = path.extname(out).slice(0, 16);
    let base = out.slice(0, out.length - ext.length);
    while (Buffer.byteLength(base + ext) > 200) base = base.slice(0, -1);
    out = base + ext;
  }
  return out;
}

/** The extension of a file name, keeping double extensions like `.tar.gz`. */
function splitExt(name: string): [string, string] {
  const m = /^(.+?)(\.(?:tar\.(?:gz|bz2|xz|zst)|[^.]{1,10}))$/i.exec(name);
  return m ? [m[1]!, m[2]!] : [name, ''];
}

/** `dir/name`, or `dir/name (1).ext`, `(2)`… if taken. */
export function uniqueFilename(dir: string, name: string, exists: (p: string) => boolean): string {
  const first = path.join(dir, name);
  if (!exists(first)) return first;
  const [base, ext] = splitExt(name);
  for (let n = 1; n < 1000; n++) {
    const candidate = path.join(dir, `${base} (${n})${ext}`);
    if (!exists(candidate)) return candidate;
  }
  return path.join(dir, `${base} (${Date.now()})${ext}`);
}

/**
 * Pick `dir/name` (or `name (1)`, `(2)`…) and create it at once as an empty placeholder with
 * `tryCreate` (an exclusive create: false when the file already exists), so no other download,
 * process or app can take the name between the check and the write. The download then
 * overwrites only its own placeholder.
 */
export function reserveUniqueFile(dir: string, name: string, tryCreate: (p: string) => boolean): string {
  const [base, ext] = splitExt(name);
  for (let n = 0; n < 1000; n++) {
    const candidate = path.join(dir, n === 0 ? name : `${base} (${n})${ext}`);
    if (tryCreate(candidate)) return candidate;
  }
  const last = path.join(dir, `${base} (${Date.now()})${ext}`);
  if (tryCreate(last)) return last;
  throw new Error(`no free file name for ${name} in ${dir}`);
}

export const MIME_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
});

export function mimeTypeFor(file: string): string {
  return MIME_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Map a URL path onto a file under `root`, or null if it would escape it. Rejects encoded
 * traversal (`%2e%2e`), backslashes, NUL bytes and dot-files; `/` and `dir/` mean `index.html`.
 */
export function resolveAssetPath(root: string, urlPathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const segments = decoded.split('/').filter((s) => s !== '');
  if (segments.some((s) => s === '..' || s === '.' || s.startsWith('.'))) return null;
  if (decoded === '' || decoded.endsWith('/')) segments.push('index.html');
  const rootAbs = path.resolve(root);
  const file = path.resolve(rootAbs, ...segments);
  if (!file.startsWith(rootAbs + path.sep)) return null;
  return file;
}

// ---------------------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------------------

export interface NotifyPayload {
  id: string;
  title: string;
  body: string;
  icon?: string;
  tag?: string;
  silent: boolean;
  requireInteraction: boolean;
  /** 'window' for `new Notification()`, 'sw' for the ServiceWorkerRegistration.showNotification shim. */
  source: 'window' | 'sw';
}

export const NOTIFY_LIMITS = Object.freeze({
  /** Characters. Titles are one line. */
  title: 200,
  /** Characters. Bodies keep line breaks. */
  body: 1000,
  tag: 128,
  iconUrl: 2048,
  /** Length of a data: icon URL (base64). */
  iconDataUrl: 1024 * 1024,
  /** Decoded or downloaded icon bytes. */
  iconBytes: 512 * 1024,
  /** Largest icon width or height that is decoded at all (it is shown at most 256 px). */
  iconPixels: 1024,
  /** Rate limit per app: this many notifications per `windowMs`; the rest are coalesced. */
  rateMax: 10,
  rateWindowMs: 10_000,
});

function str(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.length > max ? `${v.slice(0, max - 1)}…` : v;
}

/** Validate what a page sent over `vitrine:notify`. Returns null for anything malformed. */
export function validateNotifyPayload(raw: unknown): NotifyPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id)) return null;
  if (typeof r.title !== 'string') return null;
  const out: NotifyPayload = {
    id: r.id,
    title: singleLine(r.title, NOTIFY_LIMITS.title),
    body: typeof r.body === 'string' ? multiLine(r.body.slice(0, NOTIFY_LIMITS.body * 2), NOTIFY_LIMITS.body).trim() : '',
    silent: r.silent === true,
    requireInteraction: r.requireInteraction === true,
    source: r.source === 'sw' ? 'sw' : 'window',
  };
  if (typeof r.tag === 'string' && r.tag !== '') out.tag = str(r.tag, NOTIFY_LIMITS.tag);
  if (typeof r.icon === 'string' && r.icon !== '') {
    const icon = r.icon;
    if (/^data:image\/(?:png|jpeg|gif|webp|bmp|x-icon|vnd\.microsoft\.icon);base64,/i.test(icon)) {
      if (icon.length <= NOTIFY_LIMITS.iconDataUrl) out.icon = icon;
    } else if (/^https?:\/\//i.test(icon) && icon.length <= NOTIFY_LIMITS.iconUrl) {
      try {
        out.icon = new URL(icon).toString();
      } catch {
        /* ignore a bad icon URL */
      }
    }
  }
  return out;
}

export interface ImageSize {
  type: 'png' | 'jpeg' | 'gif' | 'webp' | 'bmp' | 'ico';
  width: number;
  height: number;
}

/**
 * Width and height from an image's header, without decoding it: PNG (IHDR), GIF, JPEG (first
 * SOF marker), WebP (VP8, VP8L, VP8X), BMP and ICO (largest entry). Undefined for anything
 * else or a truncated header. Used to refuse decompression bombs before nativeImage decodes
 * them in the main process.
 */
export function imageSize(buf: Uint8Array): ImageSize | undefined {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = b.length;
  if (n >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a && b.toString('latin1', 12, 16) === 'IHDR') {
    return { type: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (n >= 10 && (b.toString('latin1', 0, 6) === 'GIF87a' || b.toString('latin1', 0, 6) === 'GIF89a')) {
    return { type: 'gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  }
  if (n >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < n) {
      if (b[i] !== 0xff) return undefined;
      const marker = b[i + 1]!;
      if (marker === 0xff) {
        i++;
        continue;
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        i += 2;
        continue;
      }
      const len = b.readUInt16BE(i + 2);
      if (len < 2) return undefined;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: 'jpeg', width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
    return undefined;
  }
  if (n >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = b.toString('latin1', 12, 16);
    if (chunk === 'VP8 ') return { type: 'webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = b.readUInt32LE(21);
      return { type: 'webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X') return { type: 'webp', width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
    return undefined;
  }
  if (n >= 26 && b.toString('latin1', 0, 2) === 'BM') {
    return { type: 'bmp', width: Math.abs(b.readInt32LE(18)), height: Math.abs(b.readInt32LE(22)) };
  }
  if (n >= 6 && b.readUInt16LE(0) === 0 && b.readUInt16LE(2) === 1) {
    const count = b.readUInt16LE(4);
    if (count === 0 || n < 6 + count * 16) return undefined;
    let width = 0;
    let height = 0;
    for (let k = 0; k < count; k++) {
      width = Math.max(width, b[6 + k * 16]! || 256);
      height = Math.max(height, b[7 + k * 16]! || 256);
    }
    return { type: 'ico', width, height };
  }
  return undefined;
}

/** Is this image small enough to decode for a notification? Unknown formats are not. */
export function iconSizeOk(buf: Uint8Array): boolean {
  const size = imageSize(buf);
  const max = NOTIFY_LIMITS.iconPixels;
  return !!size && size.width > 0 && size.height > 0 && size.width <= max && size.height <= max;
}

/** The bytes of a base64 `data:image/…` URL, or null when it is malformed or over `maxBytes`. */
export function decodeDataImage(url: string, maxBytes: number): Buffer | null {
  const m = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]*)$/i.exec(url);
  if (!m) return null;
  const b64 = m[1]!.replace(/\s+/g, '');
  if (Math.floor((b64.length * 3) / 4) > maxBytes + 3) return null;
  const buf = Buffer.from(b64, 'base64');
  return buf.length > maxBytes ? null : buf;
}

/**
 * Read a response body, but stop (and cancel the stream) as soon as it passes `maxBytes`:
 * a missing or lying Content-Length can't make the main process buffer more than that.
 * Null when the body is too large.
 */
export async function readCapped(res: Response, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(res.headers.get('content-length') ?? 'NaN');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Is this host loopback, link-local, private or otherwise local (by name or literal address)?
 * Main-process fetches skip Chromium's Private Network Access checks, so a page must not be
 * able to point Vitrine's icon fetch at the LAN or at local services. (A public name that
 * resolves to a private address is not caught here; the fetch is a blind GET either way.)
 */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (h === '' || h === 'localhost' || /\.(?:localhost|local|internal|lan|home\.arpa|intranet)$/.test(h)) return true;
  if (!h.includes('.') && !h.includes(':')) return true; // single-label names, decimal/hex IPv4 forms
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b2] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b2 >= 64 && b2 <= 127) || (a === 169 && b2 === 254) || (a === 172 && b2 >= 16 && b2 <= 31) || (a === 192 && b2 === 168) || a >= 224;
  }
  if (h.includes(':')) {
    if (h === '::' || h === '::1') return true;
    if (/^f[cd][0-9a-f]{0,2}:/.test(h) || /^fe[89ab][0-9a-f]?:/.test(h)) return true; // fc00::/7, fe80::/10
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isPrivateHost(mapped[1]!);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1]!, 16);
      const lo = parseInt(mappedHex[2]!, 16);
      return isPrivateHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
  }
  return false;
}

/**
 * May the main process fetch this notification icon URL? https on a public host, or http(s)
 * on one of the app's own domains (a LAN app's own icons). Never a local or private address
 * that isn't the app's.
 */
export function iconUrlAllowed(url: string, domains: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  if ((u.protocol === 'https:' || u.protocol === 'http:') && hostMatchesAny(u.hostname, domains)) return true;
  return u.protocol === 'https:' && !isPrivateHost(u.hostname);
}

// ---------------------------------------------------------------------------------------
// niri
// ---------------------------------------------------------------------------------------

/**
 * Which niri window is this process's main window? All of a process's windows share the
 * app-id (popups, About, detached DevTools), so prefer the one whose title matches, then the
 * oldest (lowest id). Matches pid+app-id first, then app-id, then pid.
 */
export function pickMainWindow(
  windows: readonly NiriWindow[],
  match: { pid: number; appId: string; title?: string },
): NiriWindow | undefined {
  let c = windows.filter((w) => w.pid === match.pid && w.app_id === match.appId);
  if (c.length === 0) c = windows.filter((w) => w.app_id === match.appId);
  if (c.length === 0) c = windows.filter((w) => w.pid === match.pid);
  if (c.length === 0) return undefined;
  if (match.title) {
    const t = c.find((w) => w.title === match.title);
    if (t) return t;
  }
  return c.reduce((a, b) => (b.id < a.id ? b : a));
}

// ---------------------------------------------------------------------------------------
// Zoom, opacity
// ---------------------------------------------------------------------------------------

/** Chrome's zoom steps. */
export const ZOOM_LEVELS: readonly number[] = Object.freeze([
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
]);

export function nextZoom(current: number, direction: 1 | -1): number {
  const c = Number.isFinite(current) && current > 0 ? current : 1;
  if (direction > 0) return ZOOM_LEVELS.find((z) => z > c + 0.001) ?? ZOOM_LEVELS[ZOOM_LEVELS.length - 1]!;
  return [...ZOOM_LEVELS].reverse().find((z) => z < c - 0.001) ?? ZOOM_LEVELS[0]!;
}

export const OPACITY_RANGE: readonly [number, number] = Object.freeze([0.15, 1] as [number, number]);

/** Clamp to [0.15, 1] and round to 2 decimals; NaN → null. */
export function clampOpacity(n: unknown): number | null {
  const v = typeof n === 'string' ? Number(n) : n;
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const c = Math.min(OPACITY_RANGE[1], Math.max(OPACITY_RANGE[0], v));
  return Math.round(c * 100) / 100;
}

// ---------------------------------------------------------------------------------------
// Control protocol
// ---------------------------------------------------------------------------------------

/** Commands the control server accepts (every ControlCommand in core/control.ts). */
export const CONTROL_COMMANDS: readonly ControlCommand[] = Object.freeze([
  'status',
  'focus',
  'reload',
  'reload-theme',
  'toggle-glass',
  'set-opacity',
  'devtools',
  'inspect',
  'navigate',
  'dnd',
  'screenshot',
  'quit',
] satisfies ControlCommand[]);

export type ServerControlRequest = ControlRequest;

export function parseControlRequest(line: string): { ok: true; request: ServerControlRequest } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { ok: false, error: 'invalid JSON' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'expected a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.cmd !== 'string') return { ok: false, error: 'missing "cmd"' };
  if (!(CONTROL_COMMANDS as readonly string[]).includes(r.cmd)) return { ok: false, error: `unknown command "${r.cmd}"` };
  if (r.args !== undefined && (!r.args || typeof r.args !== 'object' || Array.isArray(r.args))) {
    return { ok: false, error: '"args" must be an object' };
  }
  const request: ServerControlRequest = { cmd: r.cmd as ServerControlRequest['cmd'] };
  if (r.args !== undefined) request.args = r.args as Record<string, unknown>;
  return { ok: true, request };
}

// ---------------------------------------------------------------------------------------
// Error page
// ---------------------------------------------------------------------------------------

/** net::ERR_ABORTED (cancelled navigations, downloads, our own will-navigate vetoes). */
export const ERR_ABORTED = -3;
/** net::ERR_UNKNOWN_URL_SCHEME: an external-protocol link; handled by navigation, not an outage. */
export const ERR_UNKNOWN_URL_SCHEME = -302;

export function shouldShowErrorPage(errorCode: number, validatedUrl: string): boolean {
  if (errorCode === ERR_ABORTED || errorCode === ERR_UNKNOWN_URL_SCHEME || errorCode >= 0) return false;
  return /^https?:/i.test(validatedUrl);
}

export function errorPageUrl(failedUrl: string, code: number, description: string, appName: string): string {
  const q = new URLSearchParams({ url: failedUrl, code: String(code), desc: description, app: appName });
  return `vitrine://app/offline.html?${q.toString()}`;
}

// ---------------------------------------------------------------------------------------
// Keyboard shortcuts
// ---------------------------------------------------------------------------------------

export type ShortcutAction =
  | 'reload'
  | 'reload-hard'
  | 'devtools'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'back'
  | 'forward'
  | 'copy-url'
  | 'open-browser'
  | 'toggle-glass'
  | 'opacity-up'
  | 'opacity-down'
  | 'inspect'
  | 'toggle-dnd'
  | 'screenshot'
  | 'escape';

/** The fields of Electron's `Input` that shortcut matching looks at. */
export interface KeyInput {
  type: string;
  key: string;
  code: string;
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  isComposing?: boolean;
}

/** Which actions each kind of window gets. */
const ROLE_ACTIONS: Record<'main' | 'popup' | 'aux', ReadonlySet<ShortcutAction>> = {
  main: new Set<ShortcutAction>([
    'reload', 'reload-hard', 'devtools', 'zoom-in', 'zoom-out', 'zoom-reset', 'back', 'forward', 'copy-url',
    'open-browser', 'toggle-glass', 'opacity-up', 'opacity-down', 'inspect', 'toggle-dnd', 'screenshot',
  ]),
  popup: new Set<ShortcutAction>([
    'reload', 'reload-hard', 'devtools', 'zoom-in', 'zoom-out', 'zoom-reset', 'back', 'forward', 'copy-url',
    'open-browser',
  ]),
  // Vitrine's own small windows (About): Escape closes them like a dialog.
  aux: new Set<ShortcutAction>(['devtools', 'escape']),
};

/** Ctrl+Alt+<letter> → action. Letters match the produced character (layout-aware, like Chrome). */
const CTRL_ALT_LETTERS: Readonly<Record<string, ShortcutAction>> = Object.freeze({
  r: 'reload',
  i: 'devtools',
  g: 'toggle-glass',
  k: 'inspect',
  c: 'copy-url',
  o: 'open-browser',
  d: 'toggle-dnd',
  s: 'screenshot',
});

/**
 * Map a key-down to a Vitrine shortcut, or null to let the page have it.
 *
 * Vitrine never takes a key the web apps use themselves: Ctrl+R (Outlook: reply), Ctrl+Q
 * (Outlook: mark as read), Ctrl+Shift+O/K/C (Teams: camera, raise hand, call) and friends all
 * reach the page. Vitrine's own actions live on function keys, Ctrl+Alt+<key>, the
 * browser-standard zoom keys and Alt+Left/Right. There is no quit or close shortcut: niri's
 * close-window does that (keep-alive apps hide).
 *
 *   F5, Ctrl+Alt+R             reload          Shift+F5, Ctrl+F5   reload ignoring the cache
 *   F12, Ctrl+Alt+I            devtools
 *   Ctrl+= / Ctrl+- / Ctrl+0   zoom            Alt+Left / Alt+Right  back / forward
 *   Ctrl+Alt+G                 toggle glass    Ctrl+Alt+Up / Down    opacity ±0.05
 *   Ctrl+Alt+K                 inspect         Ctrl+Alt+C            copy the URL
 *   Ctrl+Alt+O                 open in browser Ctrl+Alt+D            do not disturb
 *   Ctrl+Alt+S                 screenshot      Escape                close (About window only)
 *
 * `=`/`-`/`0` also match on the physical key so zoom works on layouts where Shift changes
 * the character.
 */
export function matchShortcut(input: KeyInput, role: 'main' | 'popup' | 'aux'): ShortcutAction | null {
  if (input.type !== 'keyDown' || input.isComposing || input.meta) return null;
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  const { control: ctrl, shift, alt, code } = input;
  const isPlus = key === '=' || key === '+' || code === 'Equal' || code === 'NumpadAdd';
  const isMinus = key === '-' || key === '_' || code === 'Minus' || code === 'NumpadSubtract';
  const isZero = key === '0' || code === 'Digit0' || code === 'Numpad0';
  let action: ShortcutAction | null = null;

  if (key === 'F5' && !alt) {
    if (!ctrl && !shift) action = 'reload';
    else action = 'reload-hard'; // Shift+F5, Ctrl+F5
  } else if (key === 'F12' && !ctrl && !alt && !shift) action = 'devtools';
  else if (key === 'Escape' && !ctrl && !alt && !shift) action = 'escape';
  else if (alt && !ctrl && !shift && key === 'ArrowLeft') action = 'back';
  else if (alt && !ctrl && !shift && key === 'ArrowRight') action = 'forward';
  else if (ctrl && alt && !shift) {
    if (key === 'ArrowUp') action = 'opacity-up';
    else if (key === 'ArrowDown') action = 'opacity-down';
    else if (Object.hasOwn(CTRL_ALT_LETTERS, key)) action = CTRL_ALT_LETTERS[key]!;
  } else if (ctrl && !alt) {
    if (isPlus) action = 'zoom-in';
    else if (isMinus && !shift) action = 'zoom-out';
    else if (isZero && !shift) action = 'zoom-reset';
  }
  return action && ROLE_ACTIONS[role].has(action) ? action : null;
}

// ---------------------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------------------

export interface Debounced {
  (): void;
  cancel(): void;
}

export function debounce(fn: () => void, ms: number): Debounced {
  let timer: NodeJS.Timeout | undefined;
  const d = (() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      fn();
    }, ms);
  }) as Debounced;
  d.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  return d;
}

/**
 * A rate limiter that holds back what is over the limit instead of dropping it all: while the
 * window is full, offers are held and each new one replaces the last (which `offer` hands
 * back as `dropped`). `release()` then shows the held one, with how many offers it stands for.
 * A notification storm becomes `max` notifications plus one "and N more".
 */
export class CoalescingThrottle<T> {
  private readonly hits: number[] = [];
  private held: T | undefined;
  private heldCount = 0;

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private prune(t: number): void {
    while (this.hits.length > 0 && t - this.hits[0]! >= this.windowMs) this.hits.shift();
  }

  private retryIn(t: number): number {
    return this.hits.length < this.max ? 0 : Math.max(1, this.hits[0]! + this.windowMs - t);
  }

  /** Is anything held back? */
  get holding(): boolean {
    return this.held !== undefined;
  }

  offer(item: T): { show: true } | { show: false; dropped?: T; retryInMs: number } {
    const t = this.now();
    this.prune(t);
    if (this.held === undefined && this.hits.length < this.max) {
      this.hits.push(t);
      return { show: true };
    }
    const dropped = this.held;
    this.held = item;
    this.heldCount++;
    return dropped === undefined ? { show: false, retryInMs: this.retryIn(t) } : { show: false, dropped, retryInMs: this.retryIn(t) };
  }

  /** The held item, if the window has room again; otherwise when to try again. Null when nothing is held. */
  release(): { item: T; count: number } | { retryInMs: number } | null {
    if (this.held === undefined) return null;
    const t = this.now();
    this.prune(t);
    if (this.hits.length >= this.max) return { retryInMs: this.retryIn(t) };
    this.hits.push(t);
    const out = { item: this.held, count: this.heldCount };
    this.held = undefined;
    this.heldCount = 0;
    return out;
  }
}

/** A sliding-window rate limiter: true while fewer than `max` events happened in `windowMs`. */
export function rateLimiter(max: number, windowMs: number, now: () => number = () => Date.now()): () => boolean {
  const hits: number[] = [];
  return () => {
    const t = now();
    while (hits.length > 0 && t - hits[0]! > windowMs) hits.shift();
    if (hits.length >= max) return false;
    hits.push(t);
    return true;
  };
}

/** `err.message` (with `code` when present), for logs. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    return code ? `${err.message} (${code})` : err.message;
  }
  return String(err);
}

/** Race a promise against a timeout; rejects with `Error(message)` when the timer wins. */
export function withTimeout<T>(p: Promise<T>, ms: number, message = 'timed out'): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------------------------------
// Screenshots
// ---------------------------------------------------------------------------------------

/** `<dir>/<id>-<ISO timestamp>.png`, with the timestamp's `:` and `.` made filename-friendly. */
export function defaultScreenshotFile(dir: string, id: string, now: Date = new Date()): string {
  return path.join(dir, `${id}-${now.toISOString().replace(/[:.]/g, '-')}.png`);
}

/**
 * Validate a screenshot target from the control socket: absent → null (use the default
 * location), `~/…` or absolute → that path, anything else → an error message. Relative paths
 * are refused: the app's working directory is not the CLI's.
 */
export function screenshotTarget(raw: unknown, home: string): { ok: true; file: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, file: null };
  if (typeof raw !== 'string' || raw.trim() === '' || raw.includes('\0')) {
    return { ok: false, error: 'screenshot takes { "path": "<absolute .png path>" } or no arguments' };
  }
  const p = raw === '~' ? home : raw.startsWith('~/') ? path.join(home, raw.slice(2)) : raw;
  if (!path.isAbsolute(p)) return { ok: false, error: `screenshot path must be absolute (got ${JSON.stringify(raw.slice(0, 80))})` };
  if (p.endsWith('/') || p.endsWith(`${path.sep}.`) || path.resolve(p) === path.resolve(home)) return { ok: false, error: 'screenshot path must name a file' };
  return { ok: true, file: path.resolve(p) };
}

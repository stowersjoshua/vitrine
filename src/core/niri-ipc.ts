/**
 * A minimal niri IPC client: newline-delimited JSON over the Unix socket in `$NIRI_SOCKET`,
 * spoken directly with node:net (no `niri msg` process per call, which matters for
 * `vitrine focus` on a keybind).
 *
 * Wire format (niri 26.04, docs/research/niri-electron.md §4): write one JSON request and a
 * newline, half-close, read one JSON line back. Requests are serde externally tagged enums
 * (`"Windows"`, `{"Action":{"FocusWindow":{"id":12}}}`); replies are `{"Ok": …}` or
 * `{"Err": "message"}`.
 *
 * Imported by the CLI (plain Node) and the Electron main process, so: Node built-ins only,
 * and nothing heavy at module load.
 */
import * as net from 'node:net';

export interface NiriWindow {
  id: number;
  title: string | null;
  app_id: string | null;
  pid: number | null;
  workspace_id: number | null;
  is_focused: boolean;
  is_floating?: boolean;
  is_urgent?: boolean;
  /** Monotonic time of the last focus (debounced); null or absent on older niri. */
  focus_timestamp?: { secs: number; nanos: number } | null;
}

export interface NiriIpcOptions {
  /** Socket to talk to. Default: `env.NIRI_SOCKET`. */
  socketPath?: string;
  /** Give up after this many milliseconds. Default 1500. */
  timeoutMs?: number;
  /** Environment to read NIRI_SOCKET from. Default: process.env. */
  env?: Readonly<Record<string, string | undefined>>;
}

export type NiriIpcErrorCode = 'no-socket' | 'connect' | 'timeout' | 'closed' | 'protocol' | 'niri';

/** Every failure of {@link niriRequest}; `code` says which kind. */
export class NiriIpcError extends Error {
  constructor(
    readonly code: NiriIpcErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'NiriIpcError';
  }
}

export const DEFAULT_NIRI_TIMEOUT_MS = 1500;

/** `$NIRI_SOCKET`, or undefined outside niri. */
export function niriSocketPath(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const v = env.NIRI_SOCKET;
  return v !== undefined && v.trim() !== '' ? v : undefined;
}

/**
 * Send one request and resolve with the `Ok` payload. Rejects with a {@link NiriIpcError}
 * on an `Err` reply, a timeout, a missing socket or a malformed reply.
 */
export function niriRequest<T = unknown>(request: unknown, opts: NiriIpcOptions = {}): Promise<T> {
  const socketPath = opts.socketPath ?? niriSocketPath(opts.env);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_NIRI_TIMEOUT_MS;
  return new Promise<T>((resolve, reject) => {
    if (!socketPath) {
      reject(new NiriIpcError('no-socket', 'NIRI_SOCKET is not set (not running under niri?)'));
      return;
    }
    let settled = false;
    let buf = '';
    const sock = net.createConnection(socketPath);
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new NiriIpcError('timeout', `niri IPC timed out after ${timeoutMs} ms`))),
      timeoutMs,
    );
    sock.setEncoding('utf8');
    sock.on('connect', () => {
      // Write the request, then half-close: niri answers once it sees the newline or EOF.
      sock.end(`${JSON.stringify(request)}\n`);
    });
    sock.on('data', (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl >= 0) finish(() => settle(buf.slice(0, nl)));
    });
    sock.on('end', () => {
      // Some servers close without a trailing newline.
      if (buf.trim() !== '') finish(() => settle(buf));
      else finish(() => reject(new NiriIpcError('closed', 'niri closed the connection without replying')));
    });
    sock.on('error', (err: NodeJS.ErrnoException) => {
      finish(() =>
        reject(new NiriIpcError('connect', `cannot talk to niri at ${socketPath}: ${err.code ?? err.message}`, { cause: err })),
      );
    });

    function settle(line: string) {
      let reply: unknown;
      try {
        reply = JSON.parse(line);
      } catch {
        reject(new NiriIpcError('protocol', `niri sent a reply that is not JSON: ${line.slice(0, 120)}`));
        return;
      }
      if (reply !== null && typeof reply === 'object') {
        if ('Ok' in reply) {
          resolve((reply as { Ok: T }).Ok);
          return;
        }
        if ('Err' in reply) {
          reject(new NiriIpcError('niri', `niri: ${String((reply as { Err: unknown }).Err)}`));
          return;
        }
      }
      reject(new NiriIpcError('protocol', `unexpected niri reply: ${line.slice(0, 120)}`));
    }
  });
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

/** Coerce one raw window object into a {@link NiriWindow}, tolerating missing or extra fields. */
export function normalizeWindow(raw: unknown): NiriWindow | null {
  if (raw === null || typeof raw !== 'object') return null;
  const w = raw as Record<string, unknown>;
  const id = num(w.id);
  if (id === null) return null;
  const out: NiriWindow = {
    id,
    title: str(w.title),
    app_id: str(w.app_id),
    pid: num(w.pid),
    workspace_id: num(w.workspace_id),
    is_focused: w.is_focused === true,
  };
  if (typeof w.is_floating === 'boolean') out.is_floating = w.is_floating;
  if (typeof w.is_urgent === 'boolean') out.is_urgent = w.is_urgent;
  const ts = w.focus_timestamp as { secs?: unknown; nanos?: unknown } | null | undefined;
  if (ts && typeof ts === 'object' && typeof ts.secs === 'number') {
    out.focus_timestamp = { secs: ts.secs, nanos: typeof ts.nanos === 'number' ? ts.nanos : 0 };
  } else if (ts === null) {
    out.focus_timestamp = null;
  }
  return out;
}

/** All mapped windows. Hidden (unmapped) windows, e.g. a keep-alive app closed to the tray, are absent. */
export async function listWindows(opts?: NiriIpcOptions): Promise<NiriWindow[]> {
  const reply = await niriRequest<{ Windows?: unknown }>('Windows', opts);
  const list = reply && typeof reply === 'object' ? reply.Windows : undefined;
  if (!Array.isArray(list)) throw new NiriIpcError('protocol', 'niri replied to "Windows" without a window list');
  return list.map(normalizeWindow).filter((w): w is NiriWindow => w !== null);
}

/** Focus a window by id (a compositor action, so not subject to xdg-activation policy). */
export async function focusWindow(id: number, opts?: NiriIpcOptions): Promise<void> {
  await niriRequest({ Action: { FocusWindow: { id } } }, opts);
}

export interface WindowMatch {
  /** Exact Wayland app-id, e.g. `vitrine-outlook`. */
  appId?: string;
  pid?: number;
}

/** Pure: windows matching every given field of `match`. An empty match matches nothing. */
export function matchWindows(windows: readonly NiriWindow[], match: WindowMatch): NiriWindow[] {
  if (match.appId === undefined && match.pid === undefined) return [];
  return windows.filter(
    (w) => (match.appId === undefined || w.app_id === match.appId) && (match.pid === undefined || w.pid === match.pid),
  );
}

/**
 * Pure: which of several candidate windows to focus. The focused one if any (keeps focus
 * where it is), else the most recently focused, else the lowest id (oldest).
 */
export function pickWindow(windows: readonly NiriWindow[]): NiriWindow | undefined {
  if (windows.length === 0) return undefined;
  const focused = windows.find((w) => w.is_focused);
  if (focused) return focused;
  const stamp = (w: NiriWindow) => (w.focus_timestamp ? w.focus_timestamp.secs * 1e9 + w.focus_timestamp.nanos : -1);
  return [...windows].sort((a, b) => stamp(b) - stamp(a) || a.id - b.id)[0];
}

export async function findWindows(match: WindowMatch, opts?: NiriIpcOptions): Promise<NiriWindow[]> {
  return matchWindows(await listWindows(opts), match);
}

/**
 * Focus the best window matching `match`. Resolves true if a window was focused, false if
 * none matched. Rejects only on IPC failure (no niri, timeout, Err reply).
 *
 * When both appId and pid are given and no window matches both, falls back to appId alone
 * (Electron's Wayland connection lives in the browser process, but be lenient).
 */
export async function focusApp(match: WindowMatch, opts?: NiriIpcOptions): Promise<boolean> {
  const all = await listWindows(opts);
  let candidates = matchWindows(all, match);
  if (candidates.length === 0 && match.appId !== undefined && match.pid !== undefined) {
    candidates = matchWindows(all, { appId: match.appId });
  }
  const target = pickWindow(candidates);
  if (!target) return false;
  await focusWindow(target.id, opts);
  return true;
}

/**
 * niri's version string, e.g. "26.04 (abc1234)". Undefined when niri isn't reachable
 * (no NIRI_SOCKET, timeout, error); never rejects.
 */
export async function niriVersion(opts?: NiriIpcOptions): Promise<string | undefined> {
  try {
    const reply = await niriRequest<{ Version?: unknown }>('Version', opts);
    const v = reply && typeof reply === 'object' ? reply.Version : undefined;
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

export interface NiriVersion {
  major: number;
  minor: number;
}

/** "26.04 (abc1234)" → {26, 4}; "niri 25.11" (from `niri --version`) works too. */
export function parseNiriVersion(s: string | undefined | null): NiriVersion | undefined {
  if (!s) return undefined;
  const m = /(?:^|\s)v?(\d+)\.(\d+)/.exec(s.trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : undefined;
}

/** Is `v` at least `major.minor`? */
export function versionAtLeast(v: NiriVersion, major: number, minor: number): boolean {
  return v.major > major || (v.major === major && v.minor >= minor);
}

export function formatNiriVersion(v: NiriVersion): string {
  return `${v.major}.${String(v.minor).padStart(2, '0')}`;
}

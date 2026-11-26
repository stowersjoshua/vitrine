/**
 * Client for a running app's control socket (`controlSocketPath(id)`, newline-delimited
 * JSON; one request, one response, then the server closes). See src/core/control.ts.
 *
 * The client does not half-close after writing: a Node server with the default
 * `allowHalfOpen: false` would end its side on our FIN before it could reply.
 *
 * Before connecting, the socket's directory (the runtime dir) is checked with
 * checkPrivateDir: a real directory owned by us that no one else can write to. Otherwise
 * another user could have put their own socket there (the `/tmp/vitrine-<uid>` fallback is
 * predictable) and would receive our requests, e.g. a `navigate` URL or a screenshot path,
 * and answer them. The client refuses with an 'insecure' ControlError instead.
 */
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { checkPrivateDir, runtimeDir } from '../core/paths';
import { controlSocketPath, type ControlCommand, type ControlRequest, type ControlResponse, type ControlStatus } from '../core/control';
import type { Env } from '../core/paths';

/** Every ControlCommand, for `vitrine ctl` validation and help. */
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

export function isControlCommand(s: string): s is ControlCommand {
  return (CONTROL_COMMANDS as readonly string[]).includes(s);
}

export type ControlErrorCode = 'not-running' | 'timeout' | 'protocol' | 'connect' | 'closed' | 'insecure';

export class ControlError extends Error {
  constructor(
    readonly code: ControlErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ControlError';
  }
}

export interface ControlOptions {
  env?: Env;
  socketPath?: string;
  /** Default 15 s (an inspect census of a big page takes a while). */
  timeoutMs?: number;
  /** Expected owner of the socket's directory, for tests. Default: this process's user. */
  uid?: number;
}

function notRunning(id: string, socketPath: string): ControlError {
  return new ControlError('not-running', `${id} is not running (no control socket at ${socketPath}). Start it with \`vitrine run ${id}\`.`);
}

/** Send one request to app `id` and resolve with its response (ok or not). Rejects on transport failure. */
export function sendControl<T = unknown>(id: string, request: ControlRequest, opts: ControlOptions = {}): Promise<ControlResponse<T>> {
  const socketPath = opts.socketPath ?? controlSocketPath(id, (opts.env ?? process.env) as NodeJS.ProcessEnv);
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const dir = checkPrivateDir(path.dirname(socketPath), { forbiddenMode: 0o022, ...(opts.uid !== undefined ? { uid: opts.uid } : {}) });
  if (!dir.ok) {
    return Promise.reject(
      dir.missing ? notRunning(id, socketPath) : new ControlError('insecure', `not connecting to ${id}'s control socket: ${dir.error}`),
    );
  }
  return new Promise((resolve, reject) => {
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
      () => finish(() => reject(new ControlError('timeout', `${id} did not answer within ${Math.round(timeoutMs / 100) / 10} s`))),
      timeoutMs,
    );
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(`${JSON.stringify(request)}\n`));
    sock.on('data', (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl >= 0) finish(() => parse(buf.slice(0, nl)));
    });
    sock.on('end', () => {
      if (buf.trim() !== '') finish(() => parse(buf));
      else finish(() => reject(new ControlError('closed', `${id} closed the control connection without replying`)));
    });
    sock.on('error', (err: NodeJS.ErrnoException) => {
      const gone = err.code === 'ENOENT' || err.code === 'ECONNREFUSED';
      finish(() =>
        reject(gone ? notRunning(id, socketPath) : new ControlError('connect', `cannot reach ${id} at ${socketPath}: ${err.code ?? err.message}`)),
      );
    });

    function parse(line: string) {
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        reject(new ControlError('protocol', `${id} sent a reply that is not JSON: ${line.slice(0, 120)}`));
        return;
      }
      if (msg && typeof msg === 'object' && typeof (msg as { ok?: unknown }).ok === 'boolean') {
        resolve(msg as ControlResponse<T>);
        return;
      }
      reject(new ControlError('protocol', `unexpected reply from ${id}: ${line.slice(0, 120)}`));
    }
  });
}

/** Like sendControl, but resolves the result or rejects with the app's error message. */
export async function control<T = unknown>(id: string, request: ControlRequest, opts?: ControlOptions): Promise<T> {
  const res = await sendControl<T>(id, request, opts);
  if (!res.ok) throw new ControlError('protocol', `${id}: ${res.error}`);
  return res.result as T;
}

/** Quick liveness check for `list`: the app's status if its socket answers within `timeoutMs`. */
export async function probeStatus(id: string, env: Env, timeoutMs = 400): Promise<ControlStatus | undefined> {
  const socketPath = controlSocketPath(id, env as NodeJS.ProcessEnv);
  if (!fs.existsSync(socketPath)) return undefined;
  try {
    const res = await sendControl<ControlStatus>(id, { cmd: 'status' }, { socketPath, timeoutMs });
    return res.ok ? (res.result ?? ({ id } as ControlStatus)) : ({ id } as ControlStatus);
  } catch {
    return undefined;
  }
}

/** Status of each app, asked in parallel; apps that don't answer within `timeoutMs` are left out. */
export async function probeStatuses(ids: readonly string[], env: Env, timeoutMs = 300): Promise<Map<string, ControlStatus>> {
  const results = await Promise.all(ids.map(async (id) => [id, await probeStatus(id, env, timeoutMs)] as const));
  const out = new Map<string, ControlStatus>();
  for (const [id, status] of results) if (status) out.set(id, status);
  return out;
}

const SOCKET_RE = /^control-([a-z0-9][a-z0-9-]{0,40})\.sock$/;

/**
 * App ids with a control socket in the runtime directory, sorted. Cheap (one readdir, no
 * config): a socket can be stale, so ask it (probeStatus) before trusting it.
 */
export function controlSocketIds(env: Env): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(runtimeDir({ env }));
  } catch {
    return [];
  }
  return names
    .map((n) => SOCKET_RE.exec(n)?.[1])
    .filter((id): id is string => id !== undefined)
    .sort();
}

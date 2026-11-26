/**
 * Control socket: the `vitrine` CLI talks to a running app over a Unix socket at
 * controlSocketPath(id), one newline-delimited JSON request → one response, then close
 * (protocol in src/core/control.ts).
 *
 * The socket's directory must be private (ensurePrivateDir: a real directory owned by us,
 * mode 0700), or the server doesn't start: the `/tmp/vitrine-<uid>` fallback is predictable,
 * and another user could pre-create it to hijack or block the socket. The socket is created
 * under umask 077 and chmod 600. A leftover socket from a crashed run is removed on start, but
 * only if nothing answers on it; the socket is removed on quit.
 *
 * Commands: status, focus, reload, reload-theme, toggle-glass, set-opacity, devtools,
 * inspect, navigate, dnd ({ on?: boolean }, toggles when omitted), screenshot
 * ({ path?: string } → { file, width, height }), quit.
 */
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { controlSocketPath, type ControlResponse, type ControlStatus } from '../core/control';
import { decideLink } from '../core/links';
import { ensurePrivateDir, homeDir } from '../core/paths';
import type { AppContext } from './context';
import { clampOpacity, errorMessage, parseControlRequest, screenshotTarget, type ServerControlRequest } from './util';

export interface ControlActions {
  focus(): Promise<void>;
  reload(): void;
  devtools(): void;
  navigate(url: string): void;
  /** Capture the main window to `file` (null: the default screenshots folder). */
  screenshot(file: string | null): Promise<{ file: string; width: number; height: number }>;
  quit(): void;
}

const MAX_REQUEST_BYTES = 64 * 1024;
const IDLE_TIMEOUT_MS = 30_000;

export function controlStatus(ctx: AppContext): ControlStatus {
  const win = ctx.liveWindow();
  let url = '';
  let title = ctx.spec.name;
  let visible = false;
  try {
    if (win) {
      url = win.webContents.getURL();
      title = win.getTitle();
      visible = win.isVisible();
    }
  } catch {
    /* window going away */
  }
  return {
    id: ctx.id,
    pid: process.pid,
    url,
    title,
    unread: ctx.unread,
    glass: ctx.theming?.glass ?? true,
    opacity: ctx.theming?.opacity ?? ctx.spec.opacity ?? ctx.config.theme.opacity,
    paletteSource: ctx.theming?.paletteSource ?? 'unknown',
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    uptimeSec: Math.round((Date.now() - ctx.startedAt) / 1000),
    dnd: ctx.dnd,
    visible,
  };
}

export async function dispatchControl(ctx: AppContext, actions: ControlActions, req: ServerControlRequest): Promise<ControlResponse> {
  const args = req.args ?? {};
  switch (req.cmd) {
    case 'status':
      return { ok: true, result: controlStatus(ctx) };
    case 'focus':
      await actions.focus();
      return { ok: true };
    case 'reload':
      actions.reload();
      return { ok: true };
    case 'reload-theme':
      if (!ctx.theming) return { ok: false, error: 'theming is not ready' };
      await ctx.theming.reload('control');
      return { ok: true, result: { paletteSource: ctx.theming.paletteSource } };
    case 'toggle-glass':
      if (!ctx.theming) return { ok: false, error: 'theming is not ready' };
      return { ok: true, result: { glass: ctx.theming.toggleGlass() } };
    case 'set-opacity': {
      if (!ctx.theming) return { ok: false, error: 'theming is not ready' };
      if (args.opacity === null) return { ok: true, result: { opacity: ctx.theming.setOpacity(undefined) } };
      const v = clampOpacity(args.opacity);
      if (v === null) return { ok: false, error: 'set-opacity needs { "opacity": <number between 0.15 and 1> } (or null to reset)' };
      return { ok: true, result: { opacity: ctx.theming.setOpacity(v) } };
    }
    case 'devtools':
      actions.devtools();
      return { ok: true };
    case 'inspect':
      if (!ctx.inspector) return { ok: false, error: 'inspector is not ready' };
      return { ok: true, result: await ctx.inspector.run() };
    case 'navigate': {
      const url = args.url;
      if (typeof url !== 'string' || url === '') return { ok: false, error: 'navigate needs { "url": "<url>" }' };
      const decision = decideLink(url, ctx.spec, 'navigate');
      if (decision !== 'internal') return { ok: false, error: `not an in-app URL for ${ctx.id} (it would be: ${decision})` };
      actions.navigate(url);
      return { ok: true };
    }
    case 'dnd': {
      if (args.on !== undefined && typeof args.on !== 'boolean') return { ok: false, error: 'dnd takes { "on": true | false } (or nothing to toggle)' };
      ctx.setDnd(typeof args.on === 'boolean' ? args.on : !ctx.dnd);
      return { ok: true, result: { dnd: ctx.dnd } };
    }
    case 'screenshot': {
      const target = screenshotTarget(args.path, homeDir());
      if (!target.ok) return { ok: false, error: target.error };
      return { ok: true, result: await actions.screenshot(target.file) };
    }
    case 'quit':
      setTimeout(() => actions.quit(), 50); // reply first
      return { ok: true };
    default:
      return { ok: false, error: `unknown command "${String((req as { cmd: unknown }).cmd)}"` };
  }
}

/** Set the process umask; returns a function that restores it. No-op where umask can't be set (worker threads). */
function setUmask(mask: number): () => void {
  try {
    const old = process.umask(mask);
    return () => {
      try {
        process.umask(old);
      } catch {
        /* ignore */
      }
    };
  } catch {
    return () => undefined;
  }
}

/** Does something answer on this socket? (A live socket must not be removed.) */
function socketAnswers(p: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect(p);
    const done = (alive: boolean) => {
      clearTimeout(timer);
      sock.destroy();
      resolve(alive);
    };
    // A Unix socket connect succeeds or fails at once; a hang means someone is there.
    const timer = setTimeout(() => done(true), 500);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

export interface ControlServer {
  readonly path: string;
  close(): void;
}

export async function startControlServer(ctx: AppContext, actions: ControlActions): Promise<ControlServer | null> {
  const log = ctx.log;
  const sockPath = controlSocketPath(ctx.id);
  const dir = ensurePrivateDir(path.dirname(sockPath));
  if (!dir.ok) {
    log.error(`control: ${dir.error} The CLI won't reach this app.`);
    return null;
  }

  if (fs.existsSync(sockPath)) {
    if (await socketAnswers(sockPath)) {
      log.warn(`control: something already answers on ${sockPath}; not taking it over`);
      return null;
    }
    try {
      fs.unlinkSync(sockPath);
      log.info('control: removed a stale socket');
    } catch (err) {
      log.warn('control: could not remove the stale socket', err);
      return null;
    }
  }

  const server = net.createServer({ allowHalfOpen: true }, (sock) => {
    let buf = '';
    let handled = false;
    sock.setEncoding('utf8');
    sock.setTimeout(IDLE_TIMEOUT_MS, () => sock.destroy());
    sock.on('error', () => sock.destroy());

    const reply = (res: ControlResponse) => {
      if (sock.destroyed) return;
      sock.end(`${JSON.stringify(res)}\n`);
    };
    const handle = (line: string) => {
      if (handled) return;
      handled = true;
      const parsed = parseControlRequest(line.trim());
      if (!parsed.ok) {
        reply({ ok: false, error: parsed.error });
        return;
      }
      const cmd = parsed.request.cmd;
      log.debug(`control: ${cmd}`);
      dispatchControl(ctx, actions, parsed.request)
        .then(reply)
        .catch((err: unknown) => {
          log.warn(`control: ${cmd} failed`, err);
          reply({ ok: false, error: errorMessage(err) });
        });
    };
    sock.on('data', (chunk: string) => {
      if (handled) return;
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl >= 0) handle(buf.slice(0, nl));
      else if (buf.length > MAX_REQUEST_BYTES) {
        handled = true;
        reply({ ok: false, error: 'request too large' });
      }
    });
    sock.on('end', () => {
      if (!handled && buf.trim() !== '') handle(buf);
      else if (!handled) sock.end();
    });
  });

  const listening = await new Promise<boolean>((resolve) => {
    server.once('error', (err) => {
      log.warn(`control: cannot listen on ${sockPath}`, err);
      resolve(false);
    });
    // bind() happens synchronously inside listen(): with umask 077 the socket is never
    // wider than 0600, not even before the chmod below.
    const restore = setUmask(0o077);
    try {
      server.listen(sockPath, () => resolve(true));
    } finally {
      restore();
    }
  });
  if (!listening) return null;
  try {
    fs.chmodSync(sockPath, 0o600);
  } catch (err) {
    log.warn('control: chmod 600 failed', err);
  }
  server.on('error', (err) => log.warn('control: server error', err));
  log.info(`control: listening on ${sockPath}`);

  let ino: number | undefined;
  try {
    ino = fs.statSync(sockPath).ino;
  } catch {
    /* ignore */
  }
  let closed = false;
  return {
    path: sockPath,
    close() {
      if (closed) return;
      closed = true;
      try {
        server.close();
      } catch {
        /* ignore */
      }
      try {
        // Only remove the socket we created.
        if (ino === undefined || fs.statSync(sockPath).ino === ino) fs.unlinkSync(sockPath);
      } catch {
        /* already gone */
      }
    },
  };
}

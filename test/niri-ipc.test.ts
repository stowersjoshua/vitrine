import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  findWindows,
  focusApp,
  focusWindow,
  listWindows,
  matchWindows,
  niriRequest,
  niriSocketPath,
  niriVersion,
  NiriIpcError,
  normalizeWindow,
  parseNiriVersion,
  pickWindow,
  versionAtLeast,
  type NiriWindow,
} from '../src/core/niri-ipc';

// A fake niri: one JSON request per connection, replies per `handler`, records requests.
type Handler = (req: unknown) => unknown | undefined;
let dir: string;
let socketPath: string;
let server: net.Server;
let handler: Handler;
const received: unknown[] = [];
let halfClosed = 0;
const conns = new Set<net.Socket>();

function win(id: number, appId: string | null, extra: Partial<NiriWindow> & Record<string, unknown> = {}) {
  return {
    id,
    title: `w${id}`,
    app_id: appId,
    pid: 100 + id,
    workspace_id: 1,
    is_focused: false,
    is_floating: false,
    is_urgent: false,
    layout: { pos_in_scrolling_layout: [1, 1], tile_size: [800, 600], window_size: [800, 600], tile_pos_in_workspace_view: null, window_offset_in_tile: [0, 0] },
    focus_timestamp: null,
    ...extra,
  };
}

const WINDOWS = [
  win(3, 'vitrine-outlook', { focus_timestamp: { secs: 10, nanos: 0 } }),
  win(5, 'vitrine-outlook', { focus_timestamp: { secs: 20, nanos: 5 } }),
  win(8, 'firefox', { is_focused: true }),
  win(9, null),
];

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-niri-'));
  socketPath = path.join(dir, 'niri.sock');
  server = net.createServer({ allowHalfOpen: true }, (c) => {
    conns.add(c);
    c.on('close', () => conns.delete(c));
    let buf = '';
    c.setEncoding('utf8');
    c.on('end', () => halfClosed++);
    c.on('data', (d: string) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl));
      received.push(req);
      const reply = handler(req);
      if (reply === undefined) return; // simulate a hung compositor
      c.end(typeof reply === 'string' ? reply : `${JSON.stringify(reply)}\n`);
    });
  });
  await new Promise<void>((r) => server.listen(socketPath, r));
});

afterEach(() => {
  received.length = 0;
});

afterAll(async () => {
  for (const c of conns) c.destroy();
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(dir, { recursive: true, force: true });
});

const opts = () => ({ socketPath, timeoutMs: 1000 });

function defaultHandler(req: unknown): unknown {
  if (req === 'Windows') return { Ok: { Windows: WINDOWS } };
  if (req === 'Version') return { Ok: { Version: '26.04 (abc1234)' } };
  if (req && typeof req === 'object' && 'Action' in req) return { Ok: 'Handled' };
  return { Err: `unknown request ${JSON.stringify(req)}` };
}

describe('niriRequest', () => {
  it('reads the socket path from the environment', () => {
    expect(niriSocketPath({ NIRI_SOCKET: '/run/user/1/niri.sock' })).toBe('/run/user/1/niri.sock');
    expect(niriSocketPath({ NIRI_SOCKET: '  ' })).toBeUndefined();
    expect(niriSocketPath({})).toBeUndefined();
  });

  it('sends one JSON line, half-closes, and resolves the Ok payload', async () => {
    handler = defaultHandler;
    const before = halfClosed;
    await expect(niriRequest('Version', opts())).resolves.toEqual({ Version: '26.04 (abc1234)' });
    expect(received).toEqual(['Version']);
    await new Promise((r) => setTimeout(r, 20));
    expect(halfClosed).toBeGreaterThan(before);
  });

  it('uses env.NIRI_SOCKET when no socketPath is given', async () => {
    handler = defaultHandler;
    await expect(niriRequest('Version', { env: { NIRI_SOCKET: socketPath } })).resolves.toEqual({ Version: '26.04 (abc1234)' });
  });

  it('rejects on an Err reply', async () => {
    handler = () => ({ Err: 'error parsing request' });
    const err = await niriRequest('Bogus', opts()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NiriIpcError);
    expect((err as NiriIpcError).code).toBe('niri');
    expect((err as Error).message).toBe('niri: error parsing request');
  });

  it('rejects on malformed replies', async () => {
    handler = () => 'not json\n';
    await expect(niriRequest('Version', opts())).rejects.toMatchObject({ code: 'protocol' });
    handler = () => ({ Something: 1 });
    await expect(niriRequest('Version', opts())).rejects.toMatchObject({ code: 'protocol' });
  });

  it('accepts a reply without a trailing newline before EOF', async () => {
    handler = () => JSON.stringify({ Ok: 'Handled' });
    await expect(niriRequest({ Action: { FocusWindow: { id: 1 } } }, opts())).resolves.toBe('Handled');
  });

  it('times out', async () => {
    handler = () => undefined;
    const t0 = Date.now();
    await expect(niriRequest('Windows', { socketPath, timeoutMs: 80 })).rejects.toMatchObject({ code: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('rejects without a socket, or when nothing listens', async () => {
    await expect(niriRequest('Version', { env: {} })).rejects.toMatchObject({ code: 'no-socket' });
    await expect(niriRequest('Version', { socketPath: path.join(dir, 'missing.sock') })).rejects.toMatchObject({ code: 'connect' });
  });
});

describe('windows', () => {
  it('lists and normalises windows', async () => {
    handler = defaultHandler;
    const list = await listWindows(opts());
    expect(list).toHaveLength(4);
    expect(list[0]).toEqual({
      id: 3,
      title: 'w3',
      app_id: 'vitrine-outlook',
      pid: 103,
      workspace_id: 1,
      is_focused: false,
      is_floating: false,
      is_urgent: false,
      focus_timestamp: { secs: 10, nanos: 0 },
    });
    expect(list[3]!.app_id).toBeNull();
  });

  it('tolerates missing and extra fields', () => {
    expect(normalizeWindow({ id: 1 })).toEqual({ id: 1, title: null, app_id: null, pid: null, workspace_id: null, is_focused: false });
    expect(normalizeWindow({ title: 'no id' })).toBeNull();
    expect(normalizeWindow(null)).toBeNull();
  });

  it('focusWindow sends the FocusWindow action', async () => {
    handler = defaultHandler;
    await focusWindow(42, opts());
    expect(received).toEqual([{ Action: { FocusWindow: { id: 42 } } }]);
  });

  it('matches by app id and pid', async () => {
    handler = defaultHandler;
    expect((await findWindows({ appId: 'vitrine-outlook' }, opts())).map((w) => w.id)).toEqual([3, 5]);
    expect((await findWindows({ appId: 'vitrine-outlook', pid: 105 }, opts())).map((w) => w.id)).toEqual([5]);
    expect(matchWindows(WINDOWS as NiriWindow[], {})).toEqual([]);
  });

  it('picks the focused window, else the most recently focused', () => {
    const ws = WINDOWS.map((w) => normalizeWindow(w)!);
    expect(pickWindow(ws)?.id).toBe(8);
    expect(pickWindow(ws.filter((w) => w.app_id === 'vitrine-outlook'))?.id).toBe(5);
    expect(pickWindow([ws[3]!, ws[0]!].map((w) => ({ ...w, focus_timestamp: null })))?.id).toBe(3);
    expect(pickWindow([])).toBeUndefined();
  });

  it('focusApp focuses the best match and reports misses', async () => {
    handler = defaultHandler;
    await expect(focusApp({ appId: 'vitrine-outlook' }, opts())).resolves.toBe(true);
    expect(received).toEqual(['Windows', { Action: { FocusWindow: { id: 5 } } }]);
    received.length = 0;
    await expect(focusApp({ appId: 'vitrine-teams' }, opts())).resolves.toBe(false);
    expect(received).toEqual(['Windows']);
    received.length = 0;
    // A pid that matches nothing falls back to the app id.
    await expect(focusApp({ appId: 'vitrine-outlook', pid: 1 }, opts())).resolves.toBe(true);
  });

  it('focusApp rejects when niri errors', async () => {
    handler = (req) => (req === 'Windows' ? { Ok: { Windows: WINDOWS } } : { Err: 'no such window' });
    await expect(focusApp({ appId: 'vitrine-outlook' }, opts())).rejects.toMatchObject({ code: 'niri' });
  });
});

describe('version', () => {
  it('returns the version string, or undefined when unreachable', async () => {
    handler = defaultHandler;
    await expect(niriVersion(opts())).resolves.toBe('26.04 (abc1234)');
    await expect(niriVersion({ env: {} })).resolves.toBeUndefined();
    handler = () => ({ Err: 'nope' });
    await expect(niriVersion(opts())).resolves.toBeUndefined();
  });

  it('parses version strings', () => {
    expect(parseNiriVersion('26.04 (abc1234)')).toEqual({ major: 26, minor: 4 });
    expect(parseNiriVersion('niri 25.11 (deadbee)')).toEqual({ major: 25, minor: 11 });
    expect(parseNiriVersion('25.08.1')).toEqual({ major: 25, minor: 8 });
    expect(parseNiriVersion('unstable')).toBeUndefined();
    expect(parseNiriVersion(undefined)).toBeUndefined();
    expect(versionAtLeast({ major: 26, minor: 4 }, 26, 4)).toBe(true);
    expect(versionAtLeast({ major: 25, minor: 11 }, 26, 4)).toBe(false);
    expect(versionAtLeast({ major: 27, minor: 1 }, 26, 4)).toBe(true);
  });
});

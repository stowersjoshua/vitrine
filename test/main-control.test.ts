/**
 * The control socket server end to end over a real Unix socket, with a fake app context.
 * (src/main/control.ts has no runtime dependency on electron.)
 */
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { controlSocketPath } from '../src/core/control';
import type { AppContext } from '../src/main/context';
import { startControlServer, type ControlActions, type ControlServer } from '../src/main/control';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-ctl-'));
const prevHome = process.env.VITRINE_HOME;

function request(sock: string, line: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(sock);
    let buf = '';
    c.setEncoding('utf8');
    c.on('connect', () => c.write(line));
    c.on('data', (d: string) => (buf += d));
    c.on('end', () => resolve(buf));
    c.on('error', reject);
  });
}

function fakeCtx() {
  const log = { debug() {}, info() {}, warn() {}, error() {}, once() {}, file: undefined, debugEnabled: false };
  let glass = true;
  let opacity = 0.78;
  const ctx = {
    id: 'demo',
    spec: { id: 'demo', name: 'Demo', url: 'https://demo.example/', domains: ['demo.example'], authDomains: [], opacity: undefined },
    config: { theme: { opacity: 0.78 } },
    log,
    startedAt: Date.now() - 5000,
    unread: 3,
    dnd: false,
    liveWindow: () => null,
    setDnd(on: boolean) {
      ctx.dnd = on;
    },
    theming: {
      get glass() {
        return glass;
      },
      get opacity() {
        return opacity;
      },
      paletteSource: 'builtin:test',
      toggleGlass: () => (glass = !glass),
      setGlass: (on: boolean) => (glass = on),
      setOpacity: (v: number | undefined) => (opacity = v ?? 0.78),
      reload: vi.fn(async () => undefined),
    },
    inspector: { run: async () => ({ app: 'demo', url: 'https://demo.example/', takenAt: 'now', frames: 1, tokens: [], surfaces: [] }) },
  };
  return ctx;
}

const actions: ControlActions & Record<string, ReturnType<typeof vi.fn>> = {
  focus: vi.fn(async () => undefined),
  reload: vi.fn(),
  devtools: vi.fn(),
  navigate: vi.fn(),
  screenshot: vi.fn(async (file: string | null) => ({ file: file ?? '/state/screenshots/demo.png', width: 1200, height: 800 })),
  quit: vi.fn(),
};

let server: ControlServer | null = null;
let sockPath = '';
const ctx = fakeCtx();

beforeAll(async () => {
  process.env.VITRINE_HOME = home;
  sockPath = controlSocketPath('demo');
  // A stale socket file from a "crashed" run: a socket nobody listens on.
  fs.mkdirSync(path.dirname(sockPath), { recursive: true, mode: 0o700 });
  const stale = net.createServer();
  await new Promise<void>((r) => stale.listen(sockPath, r));
  await new Promise<void>((r) => {
    // Close without unlinking, as a crash would leave it.
    (stale as unknown as { _handle: { close(): void } | null })._handle?.close();
    r();
  });
  server = await startControlServer(ctx as unknown as AppContext, actions);
});

afterAll(() => {
  server?.close();
  if (prevHome === undefined) delete process.env.VITRINE_HOME;
  else process.env.VITRINE_HOME = prevHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('control server', () => {
  it('replaces a stale socket and listens with mode 600', () => {
    expect(server).not.toBeNull();
    expect(fs.statSync(sockPath).mode & 0o777).toBe(0o600);
  });

  it('answers status', async () => {
    const res = JSON.parse(await request(sockPath, '{"cmd":"status"}\n'));
    expect(res.ok).toBe(true);
    expect(res.result).toMatchObject({ id: 'demo', pid: process.pid, unread: 3, glass: true, opacity: 0.78, paletteSource: 'builtin:test', dnd: false, visible: false });
    expect(res.result.uptimeSec).toBeGreaterThanOrEqual(4);
  });

  it('answers when the client half-closes right after writing', async () => {
    const res = await new Promise<string>((resolve, reject) => {
      const c = net.createConnection(sockPath);
      let buf = '';
      c.setEncoding('utf8');
      c.on('connect', () => c.end('{"cmd":"focus"}'));
      c.on('data', (d: string) => (buf += d));
      c.on('end', () => resolve(buf));
      c.on('error', reject);
    });
    expect(JSON.parse(res)).toEqual({ ok: true });
    expect(actions.focus).toHaveBeenCalled();
  });

  it('runs commands', async () => {
    expect(JSON.parse(await request(sockPath, '{"cmd":"toggle-glass"}\n'))).toEqual({ ok: true, result: { glass: false } });
    expect(JSON.parse(await request(sockPath, '{"cmd":"set-opacity","args":{"opacity":0.5}}\n'))).toEqual({ ok: true, result: { opacity: 0.5 } });
    expect(JSON.parse(await request(sockPath, '{"cmd":"set-opacity","args":{"opacity":"x"}}\n')).ok).toBe(false);
    expect(JSON.parse(await request(sockPath, '{"cmd":"dnd","args":{"on":true}}\n'))).toEqual({ ok: true, result: { dnd: true } });
    expect(JSON.parse(await request(sockPath, '{"cmd":"dnd"}\n'))).toEqual({ ok: true, result: { dnd: false } });
    expect(JSON.parse(await request(sockPath, '{"cmd":"dnd","args":{"on":"yes"}}\n')).ok).toBe(false);
    expect(JSON.parse(await request(sockPath, '{"cmd":"reload-theme"}\n')).ok).toBe(true);
    expect(ctx.theming.reload).toHaveBeenCalled();
    expect(JSON.parse(await request(sockPath, '{"cmd":"inspect"}\n')).result.app).toBe('demo');
  });

  it('takes screenshots to the default folder or an absolute path', async () => {
    expect(JSON.parse(await request(sockPath, '{"cmd":"screenshot"}\n'))).toEqual({
      ok: true,
      result: { file: '/state/screenshots/demo.png', width: 1200, height: 800 },
    });
    expect(actions.screenshot).toHaveBeenLastCalledWith(null);
    expect(JSON.parse(await request(sockPath, '{"cmd":"screenshot","args":{"path":"/tmp/x.png"}}\n')).result.file).toBe('/tmp/x.png');
    const rel = JSON.parse(await request(sockPath, '{"cmd":"screenshot","args":{"path":"x.png"}}\n'));
    expect(rel.ok).toBe(false);
    expect(rel.error).toMatch(/absolute/);
    expect(actions.screenshot).toHaveBeenCalledTimes(2);
  });

  it('only navigates to in-app URLs', async () => {
    expect(JSON.parse(await request(sockPath, '{"cmd":"navigate","args":{"url":"https://demo.example/inbox"}}\n'))).toEqual({ ok: true });
    expect(actions.navigate).toHaveBeenCalledWith('https://demo.example/inbox');
    const bad = JSON.parse(await request(sockPath, '{"cmd":"navigate","args":{"url":"https://evil.example/"}}\n'));
    expect(bad.ok).toBe(false);
    expect(actions.navigate).toHaveBeenCalledTimes(1);
  });

  it('rejects garbage', async () => {
    expect(JSON.parse(await request(sockPath, 'not json\n'))).toEqual({ ok: false, error: 'invalid JSON' });
    expect(JSON.parse(await request(sockPath, '{"cmd":"format-disk"}\n')).ok).toBe(false);
  });

  it('does not take over a socket that something answers on', async () => {
    const other = await startControlServer({ ...ctx, id: 'demo' } as unknown as AppContext, actions);
    expect(other).toBeNull();
  });

  it('refuses a runtime directory other users can write to (security review L1)', async () => {
    const wide = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-ctl-wide-'));
    const run = path.join(wide, 'run');
    fs.mkdirSync(run);
    fs.chmodSync(run, 0o777);
    const errors: string[] = [];
    const prev = process.env.VITRINE_HOME;
    process.env.VITRINE_HOME = wide;
    try {
      const s = await startControlServer({ ...ctx, id: 'wide', log: { ...ctx.log, error: (m: string) => errors.push(m) } } as unknown as AppContext, actions);
      expect(s).toBeNull();
      expect(fs.existsSync(path.join(run, 'control-wide.sock'))).toBe(false);
      expect(errors.join('\n')).toMatch(/accessible to other users \(mode 777\)/);
    } finally {
      process.env.VITRINE_HOME = prev;
      fs.rmSync(wide, { recursive: true, force: true });
    }
  });
});

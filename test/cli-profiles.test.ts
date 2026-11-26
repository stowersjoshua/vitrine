import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCli } from '../src/cli/index';
import { makeContext, type CliContext, type SpawnFn } from '../src/cli/context';
import { runUp, waitForWindows } from '../src/cli/commands/profile';
import { controlSocketPath, type ControlRequest } from '../src/core/control';

let tmp: string;
let vh: string;
let servers: net.Server[];
/** Every control request, as "<id> <cmd>", in arrival order. */
let log: string[];
/** Whether each fake app reports a visible window. */
let visible: Record<string, boolean>;

function sink() {
  const chunks: string[] = [];
  return {
    isTTY: false,
    write(s: string) {
      chunks.push(s);
      return true;
    },
    get text() {
      return chunks.join('');
    },
  };
}

interface Spawned {
  args: readonly string[];
  at: number;
}

/**
 * A fake running app on its control socket. `quit` replies, then closes the server, like
 * the real app; `mode: 'drop'` closes without replying to quit (the app exited first).
 */
function serve(id: string, mode: 'reply' | 'drop' = 'reply'): Promise<void> {
  const sock = controlSocketPath(id, { VITRINE_HOME: vh } as NodeJS.ProcessEnv);
  fs.mkdirSync(path.dirname(sock), { recursive: true });
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      const req = JSON.parse(buf.split('\n')[0]!) as ControlRequest;
      log.push(`${id} ${req.cmd}`);
      if (req.cmd === 'quit') {
        if (mode === 'drop') c.destroy();
        else c.end(`${JSON.stringify({ ok: true })}\n`);
        server.close();
        return;
      }
      const result = req.cmd === 'status' ? { id, pid: 1, url: '', title: '', unread: 0, glass: true, opacity: 0.78, dnd: false, visible: visible[id] ?? true, paletteSource: 'builtin', electron: '45', chrome: '140', uptimeSec: 1 } : undefined;
      c.end(`${JSON.stringify({ ok: true, ...(result ? { result } : {}) })}\n`);
    });
    c.on('error', () => {});
  });
  servers.push(server);
  return new Promise((r) => server.listen(sock, r));
}

/** A spawn that records launches and brings up a fake app for each, whose window shows after `showAfterMs`. */
function fakeSpawn(calls: Spawned[], showAfterMs = 40): SpawnFn {
  return ((_cmd: string, args: readonly string[]) => {
    calls.push({ args, at: Date.now() });
    const id = args[args.indexOf('run') + 1]!;
    visible[id] = false;
    void serve(id).then(() => setTimeout(() => (visible[id] = true), showAfterMs));
    const child = Object.assign(new EventEmitter(), { pid: 4242, unref() {} });
    setImmediate(() => child.emit('spawn'));
    return child;
  }) as unknown as SpawnFn;
}

/** A package root with a built main.js and a fake Electron binary, for launches. */
function fakeRoot(): { root: string; electron: string } {
  const root = path.join(tmp, 'pkg');
  fs.mkdirSync(path.join(root, 'dist', 'main'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dist', 'main', 'main.js'), '');
  const electron = path.join(root, 'electron');
  fs.writeFileSync(electron, '', { mode: 0o755 });
  return { root, electron };
}

function ctxWith(calls: Spawned[] = [], over: Partial<CliContext> = {}) {
  const stdout = sink();
  const stderr = sink();
  const { root, electron } = fakeRoot();
  const ctx = makeContext({
    env: { HOME: path.join(tmp, 'home'), VITRINE_HOME: vh, VITRINE_ELECTRON: electron, PATH: '', NO_COLOR: '1' },
    stdout,
    stderr,
    stdinIsTTY: false,
    which: () => undefined,
    spawn: fakeSpawn(calls),
    root,
    mode: 'node',
    execPath: '/usr/bin/node',
    cwd: tmp,
    now: () => new Date('2026-11-26T12:00:00Z'),
    ...over,
  });
  return { ctx, stdout, stderr };
}

function config(toml: string): void {
  fs.mkdirSync(path.join(vh, 'config'), { recursive: true });
  fs.writeFileSync(path.join(vh, 'config', 'config.toml'), toml);
}

const WORK = `
[profiles.work]
apps = ["outlook", "teams", "google-messages"]
delay-ms = 60
focus = "outlook"
`;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-prof-'));
  vh = path.join(tmp, 'vh');
  servers = [];
  log = [];
  visible = {};
});

afterEach(async () => {
  for (const s of servers) await new Promise<void>((r) => (s.listening ? s.close(() => r()) : r()));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('vitrine up', () => {
  it('launches the apps that are not running, delay-ms apart, then focuses once the windows are shown', async () => {
    config(WORK);
    await serve('teams'); // already running
    const calls: Spawned[] = [];
    const { ctx, stdout, stderr } = ctxWith(calls);
    expect(await runCli(['up', 'work'], ctx)).toBe(0);

    expect(calls.map((c) => c.args.slice(-2))).toEqual([
      ['run', 'outlook'],
      ['run', 'google-messages'],
    ]);
    expect(calls[1]!.at - calls[0]!.at).toBeGreaterThanOrEqual(50);
    expect(stdout.text).toBe('✓ started outlook\n· teams is already running\n✓ started google-messages\n');
    expect(stderr.text).toBe('');
    // teams was left alone apart from the liveness check; outlook was focused last, after both new windows showed.
    expect(log.filter((l) => l.startsWith('teams'))).toEqual(['teams status']);
    expect(log.at(-1)).toBe('outlook focus');
    const lastStatus = (id: string) => log.lastIndexOf(`${id} status`);
    expect(lastStatus('outlook')).toBeLessThan(log.length - 1);
    expect(lastStatus('google-messages')).toBeLessThan(log.length - 1);
    // Launch output goes to the stdio log; <id>.log belongs to the app's own logger.
    const logs = path.join(vh, 'state', 'logs');
    expect(fs.readFileSync(path.join(logs, 'outlook.stdio.log'), 'utf8')).toContain('vitrine run outlook');
    expect(fs.existsSync(path.join(logs, 'outlook.log'))).toBe(false);
  });

  it('does nothing for apps that are all running, except focusing', async () => {
    config(WORK);
    await serve('outlook');
    await serve('teams');
    await serve('google-messages');
    const calls: Spawned[] = [];
    const { ctx, stdout } = ctxWith(calls);
    expect(await runCli(['up', 'work'], ctx)).toBe(0);
    expect(calls).toEqual([]);
    expect(stdout.text).toContain('· outlook is already running');
    expect(log.filter((l) => l.endsWith('focus'))).toEqual(['outlook focus']);
  });

  it('uses the "default" profile without a name, and does not sleep before the first launch', async () => {
    config('[profiles.default]\napps = ["gmail", "slack"]\ndelay-ms = 1000\n');
    const calls: Spawned[] = [];
    const sleeps: number[] = [];
    const { ctx, stdout } = ctxWith(calls);
    expect(await runUp([], ctx, { sleep: async (ms) => void sleeps.push(ms) })).toBe(0);
    expect(calls.map((c) => c.args.at(-1))).toEqual(['gmail', 'slack']);
    expect(sleeps).toEqual([1000]); // between the two launches only; no focus, so no waiting
    expect(stdout.text).toBe('✓ started gmail\n✓ started slack\n');
  });

  it('lists the profiles without a name and without a "default" profile', async () => {
    config(`${WORK}\n[profiles.chat]\napps = ["teams", "slack"]\n`);
    const { ctx, stdout } = ctxWith();
    expect(await runCli(['up'], ctx)).toBe(0);
    expect(stdout.text).toBe('Profiles (vitrine up <name>):\n  work  outlook, teams, google-messages  focus outlook\n  chat  teams, slack\n');
    const listed = ctxWith();
    config(`[profiles.default]\napps = ["teams"]\n`);
    expect(await runCli(['up', '--list'], listed.ctx)).toBe(0);
    expect(listed.stdout.text).toContain('default  teams');
  });

  it('explains missing and unknown profiles, and prints profile warnings', async () => {
    config('');
    const none = ctxWith();
    expect(await runCli(['up'], none.ctx)).toBe(1);
    expect(none.stderr.text).toContain('No profiles are configured');
    expect(none.stderr.text).toContain('[profiles.default]');
    config(`${WORK}\n[profiles.bad]\napps = ["nope"]\n`);
    const unknown = ctxWith();
    expect(await runCli(['up', 'wrk'], unknown.ctx)).toBe(1);
    expect(unknown.stderr.text).toContain('! config: profiles.bad.apps[0]: unknown app "nope"; skipping it');
    expect(unknown.stderr.text).toContain('Unknown profile "wrk". Did you mean "work"?');
    const extra = ctxWith();
    expect(await runCli(['up', 'a', 'b'], extra.ctx)).toBe(2);
    expect(extra.stderr.text).toMatch(/Usage: vitrine up/);
  });

  it('reports a launch that fails and exits 1', async () => {
    config('[profiles.w]\napps = ["outlook"]\nfocus = "outlook"\n');
    const { ctx, stderr } = ctxWith([], { root: path.join(tmp, 'no-build') });
    expect(await runCli(['up', 'w'], ctx)).toBe(1);
    expect(stderr.text).toMatch(/✗ outlook: .*npm run build/);
    expect(log).toEqual([]); // no focus attempt for an app that failed to start
  });

  it('waitForWindows gives up after the timeout and names the late apps', async () => {
    await serve('outlook');
    visible.outlook = false;
    const late = await waitForWindows({ env: { VITRINE_HOME: vh } }, ['outlook', 'teams'], 0, async () => {});
    expect(late).toEqual(['outlook', 'teams']);
    visible.outlook = true;
    expect(await waitForWindows({ env: { VITRINE_HOME: vh } }, ['outlook'], 0, async () => {})).toEqual([]);
  });
});

describe('vitrine down', () => {
  it('sends quit to the running apps of the profile', async () => {
    config(WORK);
    await serve('outlook');
    await serve('teams', 'drop');
    await serve('gmail'); // not in the profile
    const { ctx, stdout, stderr } = ctxWith();
    expect(await runCli(['down', 'work'], ctx)).toBe(0);
    expect(log.filter((l) => l.endsWith('quit')).sort()).toEqual(['outlook quit', 'teams quit']);
    expect(stdout.text).toBe('✓ quit outlook\n✓ quit teams\n· google-messages is not running\n');
    expect(stderr.text).toBe('');
  });

  it('uses the "default" profile without a name', async () => {
    config('[profiles.default]\napps = ["slack"]\n');
    await serve('slack');
    const { ctx, stdout } = ctxWith();
    expect(await runCli(['down'], ctx)).toBe(0);
    expect(stdout.text).toBe('✓ quit slack\n');
  });

  it('treats a stale socket as not running', async () => {
    config(WORK);
    fs.mkdirSync(path.join(vh, 'run'), { recursive: true });
    fs.writeFileSync(controlSocketPath('outlook', { VITRINE_HOME: vh } as NodeJS.ProcessEnv), '');
    const { ctx, stdout } = ctxWith();
    expect(await runCli(['down', 'work'], ctx)).toBe(0);
    expect(stdout.text).toContain('· outlook is not running');
  });
});

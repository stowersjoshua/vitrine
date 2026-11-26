import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCli, RUN_IN_PROCESS } from '../src/cli/index';
import { makeContext, type CliContext, type SpawnFn } from '../src/cli/context';
import { COMMANDS } from '../src/cli/help';
import { electronFlags, launchArgv, launcherCommand } from '../src/cli/launcher';
import { colorEnabled, table, visibleWidth } from '../src/cli/style';

const repoRoot = path.resolve(__dirname, '..');
let tmp: string;

function sink(isTTY = false) {
  const chunks: string[] = [];
  return {
    isTTY,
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
  cmd: string;
  args: readonly string[];
  opts: Record<string, unknown>;
}

/** A spawn that records calls and pretends the child started (and, in the foreground, exited with `exitCode`). */
function fakeSpawn(calls: Spawned[], exitCode = 0): SpawnFn {
  return ((cmd: string, args: readonly string[], opts: Record<string, unknown>) => {
    calls.push({ cmd, args, opts });
    const child = Object.assign(new EventEmitter(), { pid: 4242, unref() {} });
    setImmediate(() => {
      child.emit('spawn');
      if (opts.stdio === 'inherit') child.emit('exit', exitCode, null);
    });
    return child;
  }) as unknown as SpawnFn;
}

function testCtx(over: Partial<CliContext> = {}) {
  const stdout = sink();
  const stderr = sink();
  const ctx = makeContext({
    // No start-up watch by default (the fake child never exits); the launch tests set their own.
    env: { HOME: path.join(tmp, 'home'), VITRINE_HOME: path.join(tmp, 'vh'), PATH: '', NO_COLOR: '1', VITRINE_LAUNCH_WAIT_MS: '0' },
    stdout,
    stderr,
    stdinIsTTY: false,
    fetch: async () => {
      throw new Error('network disabled in tests');
    },
    exec: async () => ({ code: 0, stdout: '', stderr: '' }),
    which: () => undefined,
    spawn: fakeSpawn([]),
    root: repoRoot,
    mode: 'node',
    execPath: '/usr/bin/node',
    cwd: tmp,
    now: () => new Date('2026-11-26T12:00:00Z'),
    confirm: async () => true,
    ...over,
  });
  return { ctx, stdout, stderr };
}

/** A package root with a built main.js and a fake Electron binary, for `run`. */
function fakeRoot(): { root: string; electron: string } {
  const root = path.join(tmp, 'pkg');
  fs.mkdirSync(path.join(root, 'dist', 'main'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dist', 'main', 'main.js'), '');
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"9.9.9"}');
  const electron = path.join(root, 'electron');
  fs.writeFileSync(electron, '', { mode: 0o755 });
  return { root, electron };
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-cli-'));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('help', () => {
  it('lists every command with a description and examples', async () => {
    const { ctx, stdout } = testCtx();
    expect(await runCli([], ctx)).toBe(0);
    for (const c of COMMANDS) expect(stdout.text).toMatch(new RegExp(`^  ${c.name}\\b.*\\S`, 'm'));
    expect(stdout.text).toContain('Examples:');
    expect(stdout.text).toMatch(/^vitrine \d+\.\d+\.\d+: web apps behind glass/);
    const again = testCtx();
    expect(await runCli(['--help'], again.ctx)).toBe(0);
    expect(again.stdout.text).toBe(stdout.text);
  });

  it('prints per-command help without running the command', async () => {
    for (const c of COMMANDS) {
      const { ctx, stdout } = testCtx();
      expect(await runCli([c.name, '--help'], ctx)).toBe(0);
      expect(stdout.text).toContain(`Usage: vitrine ${c.name}`);
      expect(stdout.text).toContain(c.summary);
    }
    const { ctx, stdout } = testCtx();
    expect(await runCli(['help', 'niri'], ctx)).toBe(0);
    expect(stdout.text).toContain('--write');
    expect(stdout.text).toContain('-h, --help');
  });

  it('suggests the closest command for typos', async () => {
    const { ctx, stderr } = testCtx();
    expect(await runCli(['lsit'], ctx)).toBe(2);
    expect(stderr.text).toContain('unknown command "lsit". Did you mean "list"?');
    const t = testCtx();
    expect(await runCli(['--frobnicate'], t.ctx)).toBe(2);
    expect(t.stderr.text).toContain('unknown option');
  });

  it('reports usage errors with exit code 2', async () => {
    const cases: string[][] = [
      ['run'],
      ['run', 'a', 'b'],
      ['list', '--bogus'],
      ['focus'],
      ['focus', 'Bad_Id'],
      ['install'],
      ['install', 'outlook', '--all'],
      ['uninstall'],
      ['niri', '--niri-version', 'banana'],
      ['theme', '--source', 'crayons'],
      ['ctl', 'outlook'],
      ['ctl', 'outlook', 'explode'],
      ['ctl', 'outlook', 'set-opacity', '[1]'],
      ['ctl', 'outlook', 'set-opacity', '{nope'],
      ['config', '--force'],
      ['add'],
      ['add', 'https://x.example', '--id', 'Bad Id'],
      ['add', 'https://x.example', '--adapter', 'bootstrap'],
      ['focus', 'outlook', '--unread'],
      ['focus', '--apps', 'outlook'],
      ['up', 'a', 'b'],
      ['up', '--bogus'],
      ['down', 'a', 'b'],
      ['waybar', 'outlook'],
      ['waybar', '--interval', '5'],
      ['waybar', '--watch', '--interval', '0'],
    ];
    for (const argv of cases) {
      const { ctx, stderr } = testCtx();
      expect(await runCli(argv, ctx), argv.join(' ')).toBe(2);
      expect(stderr.text, argv.join(' ')).toMatch(/Usage: vitrine /);
    }
  });

  it('list --help shows a jq filter that works on the running state strings', async () => {
    const { ctx, stdout } = testCtx();
    expect(await runCli(['list', '--help'], ctx)).toBe(0);
    expect(stdout.text).toContain(`vitrine list --json | jq '.[] | select(.running != "no")'`);
    expect(stdout.text).not.toContain('select(.running)');
  });

  it('run --help documents every VITRINE_OZONE value electronFlags accepts', async () => {
    const { ctx, stdout } = testCtx();
    expect(await runCli(['run', '--help'], ctx)).toBe(0);
    const text = stdout.text.replace(/\s+/g, ' ');
    expect(text).toContain('VITRINE_OZONE=wayland|x11|auto');
    expect(electronFlags({ VITRINE_OZONE: 'wayland' })).toEqual(['--ozone-platform=wayland']);
  });

  it('niri --help: invalid bind keys are ignored with a config warning, duplicates block --write', async () => {
    const { ctx, stdout } = testCtx();
    expect(await runCli(['niri', '--help'], ctx)).toBe(0);
    const text = stdout.text.replace(/\s+/g, ' ');
    expect(text).toContain('refuses when two apps share a bind key');
    expect(text).toContain('A bind key niri would reject is ignored, with a config warning');
    expect(text).toContain('write despite duplicate binds');
  });

  it('version: help and output agree about Chrome under plain Node', async () => {
    const help = testCtx();
    expect(await runCli(['version', '--help'], help.ctx)).toBe(0);
    expect(help.stdout.text).toContain('Print the Vitrine, Electron and Node versions');
    expect(help.stdout.text).toMatch(/no Chrome\s+version/);
    const { ctx, stdout } = testCtx();
    expect(await runCli(['version'], ctx)).toBe(0);
    if (!process.versions.electron) expect(stdout.text).not.toMatch(/^chrome /m);
    expect(stdout.text).toMatch(/^node \d+/m);
  });

  it('accepts aliases', async () => {
    const { ctx, stdout } = testCtx();
    expect(await runCli(['--version'], ctx)).toBe(0);
    expect(stdout.text).toMatch(/^vitrine 0\.1\.0\nelectron /);
  });
});

describe('run', () => {
  it('returns RUN_IN_PROCESS inside Electron', async () => {
    const { ctx } = testCtx({ mode: 'packaged' });
    expect(await runCli(['run', 'outlook'], ctx)).toBe(RUN_IN_PROCESS);
    expect(RUN_IN_PROCESS).toBe(-1);
  });

  it('spawns Electron detached with the Wayland flag and a log file', async () => {
    const { root, electron } = fakeRoot();
    const calls: Spawned[] = [];
    const { ctx, stdout } = testCtx({ root, spawn: fakeSpawn(calls) });
    ctx.env = { ...ctx.env, VITRINE_ELECTRON: electron, WAYLAND_DISPLAY: 'wayland-1', XDG_ACTIVATION_TOKEN: 'tok', ELECTRON_RUN_AS_NODE: '1' };
    expect(await runCli(['run', 'outlook', '--url', 'https://outlook.office.com/calendar/', '--devtools'], ctx)).toBe(0);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.cmd).toBe(electron);
    expect(call.args).toEqual([
      '--ozone-platform=wayland',
      path.join(root, 'dist', 'main', 'main.js'),
      'run',
      'outlook',
      '--url',
      'https://outlook.office.com/calendar/',
      '--devtools',
    ]);
    expect(call.opts.detached).toBe(true);
    const env = call.opts.env as Record<string, string>;
    expect(env.XDG_ACTIVATION_TOKEN).toBe('tok');
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    // Electron's own output goes to <id>.stdio.log; <id>.log belongs to the app's logger (src/main/log.ts).
    const logs = path.join(tmp, 'vh', 'state', 'logs');
    expect(fs.readFileSync(path.join(logs, 'outlook.stdio.log'), 'utf8')).toContain('vitrine run outlook');
    expect(fs.existsSync(path.join(logs, 'outlook.log'))).toBe(false);
    expect(call.opts.stdio).toEqual(['ignore', expect.any(Number), expect.any(Number)]);
    expect(stdout.text).toContain(`Started outlook (pid 4242); log: ${path.join(logs, 'outlook.log')} (Electron output: outlook.stdio.log)`);
  });

  it('waits in the foreground and returns the exit code', async () => {
    const { root, electron } = fakeRoot();
    const calls: Spawned[] = [];
    const { ctx } = testCtx({ root, spawn: fakeSpawn(calls, 3) });
    ctx.env = { ...ctx.env, VITRINE_ELECTRON: electron };
    expect(await runCli(['run', 'lab', '-f'], ctx)).toBe(3);
    expect(calls[0]!.opts.stdio).toBe('inherit');
    expect(calls[0]!.args[0]).toBe(path.join(root, 'dist', 'main', 'main.js')); // no WAYLAND_DISPLAY: no flag
  });

  it('explains unknown apps and a missing build', async () => {
    const { ctx, stderr } = testCtx();
    expect(await runCli(['run', 'outlok'], ctx)).toBe(1);
    expect(stderr.text).toContain('Did you mean "outlook"?');
    const t = testCtx({ root: path.join(tmp, 'empty-root') });
    expect(await runCli(['run', 'outlook'], t.ctx)).toBe(1);
    expect(t.stderr.text).toContain('npm run build');
  });
});

/** A detached child that writes `output` to its stdio log and exits with `code` after `afterMs`. */
function dyingSpawn(calls: Spawned[], code: number | null, output: string, afterMs = 20, signal: NodeJS.Signals | null = null): SpawnFn {
  return ((cmd: string, args: readonly string[], opts: Record<string, unknown>) => {
    calls.push({ cmd, args, opts });
    const fd = (opts.stdio as unknown[])[2] as number;
    if (output) fs.writeSync(fd, output); // before the launcher closes its copy of the fd
    const child = Object.assign(new EventEmitter(), { pid: 4343, unref() {} });
    setImmediate(() => child.emit('spawn'));
    setTimeout(() => child.emit('exit', code, signal), afterMs);
    return child;
  }) as unknown as SpawnFn;
}

/** A fake running app: a control socket that records requests and answers ok. */
async function fakeRunningApp(vhDir: string, id: string, seen: unknown[]): Promise<net.Server> {
  const { controlSocketPath } = await import('../src/core/control');
  const sock = controlSocketPath(id, { VITRINE_HOME: vhDir } as NodeJS.ProcessEnv);
  fs.mkdirSync(path.dirname(sock), { recursive: true });
  const server = net.createServer((c) => {
    let buf = '';
    c.setEncoding('utf8');
    c.on('data', (d: string) => {
      buf += d;
      if (!buf.includes('\n')) return;
      seen.push(JSON.parse(buf.split('\n')[0]!));
      c.end(`${JSON.stringify({ ok: true })}\n`);
    });
    c.on('error', () => {});
  });
  await new Promise<void>((r) => server.listen(sock, r));
  return server;
}

describe('run: start-up watch, running apps and hints', () => {
  it('reports an Electron that dies during start-up, with the tail of its output and its exit code', async () => {
    const { root, electron } = fakeRoot();
    const calls: Spawned[] = [];
    const out = 'line 1\n[123:FATAL:setuid_sandbox_host.cc(163)] The SUID sandbox helper binary was found, but is not configured correctly.\n';
    const { ctx, stdout, stderr } = testCtx({ root, spawn: dyingSpawn(calls, 133, out) });
    ctx.env = { ...ctx.env, VITRINE_ELECTRON: electron, VITRINE_LAUNCH_WAIT_MS: '2000' };
    expect(await runCli(['run', 'outlook'], ctx)).toBe(133);
    expect(stdout.text).not.toContain('Started');
    expect(stderr.text).toContain('outlook exited with code 133 during start-up');
    expect(stderr.text).toContain('    [123:FATAL:setuid_sandbox_host.cc(163)] The SUID sandbox helper binary');
    expect(stderr.text).toContain('vitrine doctor');
    // Only this launch's lines: the marker line of an earlier run is not repeated.
    const again = testCtx({ root, spawn: dyingSpawn([], null, '', 10, 'SIGABRT') });
    again.ctx.env = { ...ctx.env };
    expect(await runCli(['run', 'outlook'], again.ctx)).toBe(128 + 6);
    expect(again.stderr.text).toContain('was killed by SIGABRT');
    expect(again.stderr.text).not.toContain('FATAL');
  });

  it('says so when the new process handed over to an already-running instance (exit 0)', async () => {
    const { root, electron } = fakeRoot();
    const { ctx, stdout } = testCtx({ root, spawn: dyingSpawn([], 0, '', 10) });
    ctx.env = { ...ctx.env, VITRINE_ELECTRON: electron, VITRINE_LAUNCH_WAIT_MS: '2000' };
    expect(await runCli(['run', 'teams'], ctx)).toBe(0);
    expect(stdout.text).toBe('teams is already running; brought it forward\n');
  });

  it('reports "Started" once the control socket appears, without waiting out the settle time', async () => {
    const { root, electron } = fakeRoot();
    const vhDir = path.join(tmp, 'vh');
    let server: net.Server | undefined;
    const spawn = ((cmd: string, args: readonly string[]) => {
      const child = Object.assign(new EventEmitter(), { pid: 4545, unref() {} });
      setImmediate(() => child.emit('spawn'));
      setTimeout(() => void fakeRunningApp(vhDir, 'gmail', []).then((s) => (server = s)), 30);
      return child;
    }) as unknown as SpawnFn;
    const { ctx, stdout } = testCtx({ root, spawn });
    ctx.env = { ...ctx.env, VITRINE_ELECTRON: electron, VITRINE_LAUNCH_WAIT_MS: '5000' };
    const t0 = Date.now();
    try {
      expect(await runCli(['run', 'gmail'], ctx)).toBe(0);
      expect(Date.now() - t0).toBeLessThan(2000);
      expect(stdout.text).toContain('Started gmail (pid 4545)');
    } finally {
      await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    }
  });

  it('focuses an app that is already running (even hidden) over its control socket instead of launching', async () => {
    const { root, electron } = fakeRoot();
    const seen: unknown[] = [];
    const server = await fakeRunningApp(path.join(tmp, 'vh'), 'outlook', seen);
    try {
      const calls: Spawned[] = [];
      const { ctx, stdout } = testCtx({ root, spawn: fakeSpawn(calls) });
      ctx.env = { ...ctx.env, VITRINE_ELECTRON: electron };
      expect(await runCli(['run', 'outlook'], ctx)).toBe(0);
      expect(stdout.text).toBe('outlook is already running; focused it\n');
      expect(calls).toEqual([]);
      expect(seen).toEqual([{ cmd: 'focus' }]);

      // focus (a keybind): the control socket comes first, no niri needed.
      const f = testCtx({ root, spawn: fakeSpawn(calls) });
      f.ctx.env = { ...f.ctx.env, VITRINE_ELECTRON: electron };
      expect(await runCli(['focus', 'outlook'], f.ctx)).toBe(0);
      expect(calls).toEqual([]);
      expect(seen).toHaveLength(2);
      expect(f.stdout.text).toBe('');

      // --url still goes through a new process (single-instance hand-over carries the URL).
      const u = testCtx({ root, spawn: fakeSpawn(calls) });
      u.ctx.env = { ...u.ctx.env, VITRINE_ELECTRON: electron };
      expect(await runCli(['run', 'outlook', '--url', 'https://outlook.office.com/calendar/'], u.ctx)).toBe(0);
      expect(calls).toHaveLength(1);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('refuses to download Electron without a terminal, with the command to run', async () => {
    const root = path.join(tmp, 'pkg-no-electron');
    fs.mkdirSync(path.join(root, 'dist', 'main'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dist', 'main', 'main.js'), '');
    const pkg = path.join(root, 'node_modules', 'electron');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"electron","version":"45.5.0","main":"index.js"}');
    fs.writeFileSync(path.join(pkg, 'index.js'), 'throw new Error("must not be required: it would download")');
    const calls: Spawned[] = [];
    const { ctx, stderr } = testCtx({ root, spawn: fakeSpawn(calls) });
    expect(await runCli(['run', 'outlook'], ctx)).toBe(1);
    expect(stderr.text).toContain('the Electron 45.5.0 binary has not been downloaded');
    expect(stderr.text).toContain('npx install-electron --no');
    expect(calls).toEqual([]);
  });

  it('notifies when a keybind launch fails (no terminal)', async () => {
    const { root, electron } = fakeRoot();
    const calls: Spawned[] = [];
    const notify = path.join(tmp, 'notify-send');
    const dying = dyingSpawn(calls, 1, 'boom\n') as unknown as (cmd: string, args: readonly string[], opts: Record<string, unknown>) => unknown;
    const spawn = ((cmd: string, args: readonly string[], opts: Record<string, unknown>) => {
      if (cmd !== notify) return dying(cmd, args, opts);
      calls.push({ cmd, args, opts });
      return Object.assign(new EventEmitter(), { unref() {} });
    }) as unknown as SpawnFn;
    const { ctx } = testCtx({ root, spawn, which: (c) => (c === 'notify-send' ? notify : undefined) });
    ctx.env = { ...ctx.env, VITRINE_ELECTRON: electron, VITRINE_LAUNCH_WAIT_MS: '2000' };
    expect(await runCli(['focus', 'teams'], ctx)).toBe(1);
    const sent = calls.find((c) => c.cmd === notify)!;
    expect(sent.args).toContain('Vitrine: teams did not start');
    expect(sent.args.at(-1)).toMatch(/exited during start-up \(code 1\)/);
  });

  it('prints config warnings and, under niri, a hint when the rules are not included', async () => {
    const { root, electron } = fakeRoot();
    const vhDir = path.join(tmp, 'vh');
    fs.mkdirSync(path.join(vhDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(vhDir, 'config', 'config.toml'), 'opacity = 0.5\n');
    const { ctx, stderr } = testCtx({ root, spawn: fakeSpawn([]) });
    ctx.env = { ...ctx.env, VITRINE_ELECTRON: electron, NIRI_SOCKET: path.join(tmp, 'no-niri.sock') };
    try {
      expect(await runCli(['run', 'lab'], ctx)).toBe(0);
      expect(stderr.text).toContain('1 config warning (the affected settings use their defaults); run `vitrine config` for details');
      expect(stderr.text).toContain("niri doesn't load Vitrine's window rules yet");

      // Included: no hint. (focus is quiet: neither line, it runs from keybinds.)
      fs.mkdirSync(path.join(vhDir, 'niri'), { recursive: true });
      fs.writeFileSync(path.join(vhDir, 'niri', 'vitrine.kdl'), '// Generated by vitrine\n');
      fs.writeFileSync(path.join(vhDir, 'niri', 'config.kdl'), 'include "vitrine.kdl"\n');
      const again = testCtx({ root, spawn: fakeSpawn([]) });
      again.ctx.env = { ...ctx.env };
      expect(await runCli(['run', 'lab'], again.ctx)).toBe(0);
      expect(again.stderr.text).not.toContain('window rules');
    } finally {
      fs.rmSync(path.join(vhDir, 'niri'), { recursive: true, force: true });
      fs.rmSync(path.join(vhDir, 'config'), { recursive: true, force: true });
    }
  });
});

describe('focus', () => {
  let sockDir: string;
  let server: net.Server;
  const requests: unknown[] = [];
  beforeAll(async () => {
    sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-focus-'));
    server = net.createServer({ allowHalfOpen: true }, (c) => {
      let buf = '';
      c.on('data', (d) => {
        buf += d;
        if (!buf.includes('\n')) return;
        const req = JSON.parse(buf.split('\n')[0]!);
        requests.push(req);
        const reply =
          req === 'Windows'
            ? { Ok: { Windows: [{ id: 11, app_id: 'vitrine-outlook', title: 'Mail', pid: 9, workspace_id: 2, is_focused: false }] } }
            : { Ok: 'Handled' };
        c.end(`${JSON.stringify(reply)}\n`);
      });
    });
    await new Promise<void>((r) => server.listen(path.join(sockDir, 'niri.sock'), r));
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(sockDir, { recursive: true, force: true });
  });

  it('focuses a running app through niri without launching', async () => {
    const calls: Spawned[] = [];
    const { ctx, stdout } = testCtx({ spawn: fakeSpawn(calls) });
    ctx.env = { ...ctx.env, NIRI_SOCKET: path.join(sockDir, 'niri.sock') };
    expect(await runCli(['focus', 'outlook'], ctx)).toBe(0);
    expect(requests).toEqual(['Windows', { Action: { FocusWindow: { id: 11 } } }]);
    expect(calls).toEqual([]);
    expect(stdout.text).toBe('');
  });

  it('launches when niri has no window for the app', async () => {
    const { root, electron } = fakeRoot();
    const calls: Spawned[] = [];
    const { ctx, stdout } = testCtx({ root, spawn: fakeSpawn(calls) });
    ctx.env = { ...ctx.env, NIRI_SOCKET: path.join(sockDir, 'niri.sock'), VITRINE_ELECTRON: electron };
    expect(await runCli(['focus', 'teams'], ctx)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args.slice(-2)).toEqual(['run', 'teams']);
    expect(stdout.text).toBe(''); // quiet: it runs from keybinds
  });

  it('launches without niri', async () => {
    const { root, electron } = fakeRoot();
    const calls: Spawned[] = [];
    const { ctx } = testCtx({ root, spawn: fakeSpawn(calls) });
    ctx.env = { ...ctx.env, VITRINE_ELECTRON: electron };
    expect(await runCli(['focus', 'outlook'], ctx)).toBe(0);
    expect(calls).toHaveLength(1);
  });
});

describe('launcher', () => {
  it('chooses Electron flags', () => {
    expect(electronFlags({})).toEqual([]);
    expect(electronFlags({ WAYLAND_DISPLAY: 'wayland-1' })).toEqual(['--ozone-platform=wayland']);
    expect(electronFlags({ WAYLAND_DISPLAY: 'wayland-1', VITRINE_OZONE: 'x11' })).toEqual(['--ozone-platform=x11']);
    expect(electronFlags({ WAYLAND_DISPLAY: 'wayland-1', VITRINE_OZONE: 'auto' })).toEqual([]);
    expect(electronFlags({ WAYLAND_DISPLAY: 'w', VITRINE_ELECTRON_FLAGS: '--ozone-platform=x11 --disable-gpu' })).toEqual(['--ozone-platform=x11', '--disable-gpu']);
  });

  it('builds argv per runtime mode', () => {
    const base = { env: { WAYLAND_DISPLAY: 'w' }, root: '/opt/v', execPath: '/opt/v/vitrine' };
    expect(launchArgv({ ...base, mode: 'packaged' }, 'a', {})).toEqual(['/opt/v/vitrine', '--ozone-platform=wayland', 'run', 'a']);
    expect(launchArgv({ ...base, env: { APPIMAGE: '/home/u/Vitrine.AppImage' }, mode: 'packaged' }, 'a', { url: 'https://x/' })).toEqual([
      '/home/u/Vitrine.AppImage',
      'run',
      'a',
      '--url',
      'https://x/',
    ]);
    expect(launchArgv({ ...base, mode: 'electron-dev' }, 'a', {})).toEqual(['/opt/v/vitrine', '--ozone-platform=wayland', '/opt/v/dist/main/main.js', 'run', 'a']);
    expect(launchArgv({ ...base, mode: 'node' }, 'a', { devtools: true }, '/e')).toEqual(['/e', '--ozone-platform=wayland', '/opt/v/dist/main/main.js', 'run', 'a', '--devtools']);
  });

  it('picks an absolute launcher for desktop files and binds', () => {
    const node = launcherCommand({ env: {}, root: repoRoot, mode: 'node', execPath: '/usr/bin/node' });
    expect(node.kind).toBe('node');
    expect(node.argv).toEqual(['/usr/bin/node', fs.realpathSync(path.join(repoRoot, 'bin', 'vitrine.js'))]);
    expect(launcherCommand({ env: { VITRINE_LAUNCHER: 'vitrine' }, root: repoRoot, mode: 'node', execPath: '/n' }).argv).toEqual(['vitrine']);
    expect(launcherCommand({ env: { APPIMAGE: '/a.AppImage' }, root: '/r', mode: 'packaged', execPath: '/tmp/.mount/vitrine' }).argv).toEqual(['/a.AppImage']);
    expect(launcherCommand({ env: {}, root: '/r', mode: 'packaged', execPath: '/opt/Vitrine/vitrine' }).argv).toEqual(['/opt/Vitrine/vitrine']);
    expect(launcherCommand({ env: {}, root: '/r', mode: 'electron-dev', execPath: '/e' }).argv).toEqual(['/e', '/r/dist/main/main.js']);
  });
});

describe('other commands', () => {
  it('config --path / --init / --force', async () => {
    const { ctx, stdout } = testCtx();
    expect(await runCli(['config', '--path'], ctx)).toBe(0);
    const file = path.join(tmp, 'vh', 'config', 'config.toml');
    expect(stdout.text).toBe(`${file}\n`);
    expect(await runCli(['config', '--init'], testCtx().ctx)).toBe(0);
    expect(fs.readFileSync(file, 'utf8')).toMatch(/^#:schema /);
    fs.writeFileSync(file, '[theme]\nopacity = 0.5\n');
    const again = testCtx();
    expect(await runCli(['config', '--init'], again.ctx)).toBe(0);
    expect(again.stdout.text).toContain('already exists');
    expect(fs.readFileSync(file, 'utf8')).toBe('[theme]\nopacity = 0.5\n');
    expect(await runCli(['config', '--init', '--force'], testCtx().ctx)).toBe(0);
    expect(fs.readFileSync(file, 'utf8')).toMatch(/^#:schema /);
    const show = testCtx();
    expect(await runCli(['config'], show.ctx)).toBe(0);
    expect(show.stdout.text).toContain('config OK');
  });

  it('list --json', async () => {
    const { ctx, stdout } = testCtx();
    expect(await runCli(['list', '--json'], ctx)).toBe(0);
    const entries = JSON.parse(stdout.text) as Array<Record<string, unknown>>;
    expect(entries.find((e) => e.id === 'outlook')).toEqual({
      id: 'outlook',
      name: 'Outlook',
      adapters: ['fluent'],
      url: 'https://outlook.office.com/mail/',
      host: 'outlook.office.com',
      preset: true,
      installed: false,
      running: 'no',
      windows: 0,
    });
    const t = testCtx();
    expect(await runCli(['list'], t.ctx)).toBe(0);
    expect(t.stdout.text.split('\n')[0]).toMatch(/^ID\s+NAME\s+ADAPTERS\s+HOST\s+INSTALLED\s+RUNNING$/);
  });

  it('inspect and ctl explain when the app is not running', async () => {
    const { ctx, stderr } = testCtx();
    expect(await runCli(['inspect', 'outlook'], ctx)).toBe(1);
    expect(stderr.text).toContain('outlook is not running');
    const t = testCtx();
    expect(await runCli(['ctl', 'outlook', 'reload'], t.ctx)).toBe(1);
    expect(t.stderr.text).toContain('vitrine run outlook');
  });
});

describe('style', () => {
  it('respects NO_COLOR, TERM=dumb and FORCE_COLOR', () => {
    expect(colorEnabled({ isTTY: true, write() {} }, {})).toBe(true);
    expect(colorEnabled({ isTTY: true, write() {} }, { NO_COLOR: '1' })).toBe(false);
    expect(colorEnabled({ isTTY: true, write() {} }, { TERM: 'dumb' })).toBe(false);
    expect(colorEnabled({ isTTY: false, write() {} }, {})).toBe(false);
    expect(colorEnabled({ isTTY: false, write() {} }, { FORCE_COLOR: '1' })).toBe(true);
  });

  it('aligns tables by visible width', () => {
    expect(visibleWidth('\x1b[1mab\x1b[22m')).toBe(2);
    expect(table([['\x1b[1mid\x1b[22m', 'x'], ['longer', 'y']])).toBe('\x1b[1mid\x1b[22m      x\nlonger  y');
  });
});

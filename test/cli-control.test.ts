import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCli } from '../src/cli/index';
import { makeContext, type CliContext } from '../src/cli/context';
import { ControlError, probeStatus, sendControl } from '../src/cli/control-client';
import { groupTokens, tokenGroup } from '../src/cli/commands/inspect';
import { controlSocketPath, type ControlRequest, type InspectReport } from '../src/core/control';

let tmp: string;
let vh: string;
const servers: net.Server[] = [];
const received: ControlRequest[] = [];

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

function ctxWith(over: Partial<CliContext> = {}) {
  const stdout = sink();
  const stderr = sink();
  const ctx = makeContext({
    env: { HOME: path.join(tmp, 'home'), VITRINE_HOME: vh, PATH: '', NO_COLOR: '1' },
    stdout,
    stderr,
    stdinIsTTY: false,
    which: () => undefined,
    root: path.resolve(__dirname, '..'),
    mode: 'node',
    now: () => new Date('2026-11-26T12:00:00Z'),
    ...over,
  });
  return { ctx, stdout, stderr };
}

const REPORT: InspectReport = {
  app: 'outlook',
  url: 'https://outlook.office.com/mail/',
  takenAt: '2026-11-26T12:00:00.000Z',
  frames: 2,
  tokens: [
    { name: '--colorNeutralBackground1', value: '#ffffff', scope: '.fui-FluentProvider' },
    { name: '--colorNeutralBackground2', value: '#fafafa', scope: '.fui-FluentProvider' },
    { name: '--colorBrandBackground', value: '#0f6cbd', scope: '.fui-FluentProvider' },
    { name: '--md-sys-color-primary', value: '#0b57d0', scope: ':root' },
  ],
  surfaces: [
    { selector: 'div#app', background: 'rgb(255, 255, 255)', areaPct: 92.5, token: '--colorNeutralBackground1' },
    { selector: 'nav.leftRail', background: 'rgb(250, 250, 250)', areaPct: 8.25 },
  ],
};

/**
 * A control server like the main process's: default allowHalfOpen (false), so a client that
 * half-closed after writing would never get its reply.
 */
function serve(id: string, reply: (req: ControlRequest) => unknown | undefined): Promise<void> {
  const sock = controlSocketPath(id, { VITRINE_HOME: vh } as NodeJS.ProcessEnv);
  fs.mkdirSync(path.dirname(sock), { recursive: true });
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      const req = JSON.parse(buf.split('\n')[0]!) as ControlRequest;
      received.push(req);
      const r = reply(req);
      if (r !== undefined) c.end(`${JSON.stringify(r)}\n`);
    });
    c.on('error', () => {});
  });
  servers.push(server);
  return new Promise((r) => server.listen(sock, r));
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-ctl-'));
  vh = path.join(tmp, 'vh');
  await serve('outlook', (req) => {
    switch (req.cmd) {
      case 'status':
        return { ok: true, result: { id: 'outlook', pid: 77, url: 'https://outlook.office.com/mail/', title: 'Mail', unread: 2, glass: true, opacity: 0.78, paletteSource: 'builtin', electron: '45.5.0', chrome: '156', uptimeSec: 5 } };
      case 'inspect':
        return { ok: true, result: REPORT };
      case 'set-opacity':
        return typeof req.args?.opacity === 'number' ? { ok: true } : { ok: false, error: 'opacity must be a number' };
      default:
        return { ok: true };
    }
  });
  await serve('hung', () => undefined);
});

afterAll(async () => {
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('control client', () => {
  it('sends one request and reads one response', async () => {
    const res = await sendControl('outlook', { cmd: 'status' }, { env: { VITRINE_HOME: vh } });
    expect(res).toMatchObject({ ok: true, result: { pid: 77, unread: 2 } });
  });

  it('times out, and reports apps that are not running', async () => {
    await expect(sendControl('hung', { cmd: 'status' }, { env: { VITRINE_HOME: vh }, timeoutMs: 80 })).rejects.toMatchObject({ code: 'timeout' });
    const err = await sendControl('teams', { cmd: 'status' }, { env: { VITRINE_HOME: vh } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ControlError);
    expect((err as ControlError).code).toBe('not-running');
  });

  it('probes liveness', async () => {
    expect(await probeStatus('outlook', { VITRINE_HOME: vh })).toMatchObject({ id: 'outlook', pid: 77 });
    expect(await probeStatus('teams', { VITRINE_HOME: vh })).toBeUndefined();
  });

  it('a missing runtime directory means not running', async () => {
    const err = await sendControl('outlook', { cmd: 'status' }, { env: { VITRINE_HOME: path.join(tmp, 'nowhere') } }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'not-running' });
  });

  it('refuses to connect when the runtime directory is writable by others, or not ours', async () => {
    const other = path.join(tmp, 'shared');
    const sock = controlSocketPath('outlook', { VITRINE_HOME: other } as NodeJS.ProcessEnv);
    fs.mkdirSync(path.dirname(sock), { recursive: true });
    let connections = 0;
    const server = net.createServer((c) => {
      connections++;
      c.on('error', () => {});
      c.resume(); // read the request, so the connection can end and close() below won't wait
      c.end(`${JSON.stringify({ ok: true, result: { id: 'outlook' } })}\n`);
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(sock, r));
    try {
      fs.chmodSync(path.dirname(sock), 0o775);
      const err = await sendControl('outlook', { cmd: 'status' }, { env: { VITRINE_HOME: other } }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ControlError);
      expect(err).toMatchObject({ code: 'insecure', message: expect.stringMatching(/writable by other users \(mode 775\)/) });
      expect(await probeStatus('outlook', { VITRINE_HOME: other })).toBeUndefined();

      fs.chmodSync(path.dirname(sock), 0o755); // readable is fine: nobody else can plant a socket
      expect(await sendControl('outlook', { cmd: 'status' }, { env: { VITRINE_HOME: other } })).toMatchObject({ ok: true });
      const uid = (process.getuid?.() ?? 0) + 1;
      const notOurs = await sendControl('outlook', { cmd: 'status' }, { env: { VITRINE_HOME: other }, uid }).catch((e: unknown) => e);
      expect(notOurs).toMatchObject({ code: 'insecure', message: expect.stringMatching(/belongs to another user/) });
      expect(connections).toBe(1);
    } finally {
      fs.chmodSync(path.dirname(sock), 0o700);
    }
  });
});

describe('vitrine ctl', () => {
  it('passes commands and JSON arguments through', async () => {
    received.length = 0;
    const { ctx, stdout } = ctxWith();
    expect(await runCli(['ctl', 'outlook', 'set-opacity', '{"opacity":0.7}'], ctx)).toBe(0);
    expect(received).toEqual([{ cmd: 'set-opacity', args: { opacity: 0.7 } }]);
    expect(stdout.text).toBe('✓ outlook set-opacity\n');
  });

  it('prints results and errors', async () => {
    const status = ctxWith();
    expect(await runCli(['ctl', 'outlook', 'status'], status.ctx)).toBe(0);
    expect(JSON.parse(status.stdout.text)).toMatchObject({ title: 'Mail', glass: true });
    const bad = ctxWith();
    expect(await runCli(['ctl', 'outlook', 'set-opacity', '{"opacity":"high"}'], bad.ctx)).toBe(1);
    expect(bad.stderr.text).toContain('opacity must be a number');
    const raw = ctxWith();
    expect(await runCli(['ctl', 'outlook', 'reload', '--json'], raw.ctx)).toBe(0);
    expect(JSON.parse(raw.stdout.text)).toEqual({ ok: true });
  });
});

describe('vitrine inspect', () => {
  it('summarises surfaces and token groups and saves the full report', async () => {
    const { ctx, stdout } = ctxWith();
    expect(await runCli(['inspect', 'outlook'], ctx)).toBe(0);
    const out = stdout.text;
    expect(out).toContain('Largest opaque surfaces');
    expect(out).toMatch(/ 92\.5%\s+div#app\s+rgb\(255, 255, 255\)\s+--colorNeutralBackground1/);
    expect(out).toMatch(/--colorNeutral\*\s+2\s+colorNeutralBackground1=#ffffff/);
    expect(out).toMatch(/--md-sys-color-\*\s+1/);
    const file = path.join(vh, 'state', 'inspect', 'outlook-2026-11-26T12-00-00-000Z.json');
    expect(out).toContain(`Full report: ${file}`);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ app: 'outlook', frames: 2 });
  });

  it('groups tokens by prefix', () => {
    expect(tokenGroup('--colorNeutralBackground1')).toBe('--colorNeutral*');
    expect(tokenGroup('--colorBrandForegroundLink')).toBe('--colorBrand*');
    expect(tokenGroup('--md-sys-color-on-surface')).toBe('--md-sys-color-*');
    expect(tokenGroup('--gm3-sys-color-primary')).toBe('--gm3-sys-color-*');
    expect(tokenGroup('--mat-sys-primary')).toBe('--mat-sys-*');
    expect(groupTokens(REPORT.tokens).map((g) => [g.group, g.tokens.length])).toEqual([
      ['--colorNeutral*', 2],
      ['--colorBrand*', 1],
      ['--md-sys-color-*', 1],
    ]);
  });
});

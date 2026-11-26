import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCli } from '../src/cli/index';
import { makeContext, type CliContext } from '../src/cli/context';
import { controlSocketIds, probeStatuses } from '../src/cli/control-client';
import { runWaybar, waybarLine } from '../src/cli/commands/waybar';
import { controlSocketPath, type ControlRequest } from '../src/core/control';

let tmp: string;
let vh: string;
const servers: net.Server[] = [];
/** Requests seen per app id. */
const received = new Map<string, ControlRequest[]>();
/** Live state the fake apps report; tests change it. */
const state: Record<string, { unread: number | null; dnd: boolean }> = {};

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
    spawn: (() => {
      throw new Error('nothing should be launched');
    }) as unknown as CliContext['spawn'],
    root: path.resolve(__dirname, '..'),
    mode: 'node',
    now: () => new Date('2026-11-26T12:00:00Z'),
    ...over,
  });
  return { ctx, stdout, stderr };
}

/** A fake running app: answers status from `state[id]`, records every request. `reply: false` never answers. */
function serve(id: string, reply = true): Promise<void> {
  const sock = controlSocketPath(id, { VITRINE_HOME: vh } as NodeJS.ProcessEnv);
  fs.mkdirSync(path.dirname(sock), { recursive: true });
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      const req = JSON.parse(buf.split('\n')[0]!) as ControlRequest;
      received.set(id, [...(received.get(id) ?? []), req]);
      if (!reply) return;
      const s = state[id] ?? { unread: null, dnd: false };
      const result =
        req.cmd === 'status'
          ? { id, pid: 1, url: 'https://x.example/', title: 'x', unread: s.unread, glass: true, opacity: 0.78, dnd: s.dnd, visible: true, paletteSource: 'builtin', electron: '45', chrome: '140', uptimeSec: 1 }
          : undefined;
      c.end(`${JSON.stringify({ ok: true, ...(result ? { result } : {}) })}\n`);
    });
    c.on('error', () => {});
  });
  servers.push(server);
  return new Promise((r) => server.listen(sock, r));
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-wb-'));
  vh = path.join(tmp, 'vh');
  fs.mkdirSync(path.join(vh, 'config'), { recursive: true });
  await serve('outlook');
  await serve('teams');
  await serve('google-messages');
  await serve('slack', false); // hung: must not hold the module up
  // A stale socket file from a crashed app.
  fs.writeFileSync(controlSocketPath('ghost', { VITRINE_HOME: vh } as NodeJS.ProcessEnv), '');
});

afterAll(async () => {
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  received.clear();
  Object.assign(state, {
    outlook: { unread: 3, dnd: false },
    teams: { unread: 2, dnd: false },
    'google-messages': { unread: null, dnd: false },
  });
  fs.writeFileSync(path.join(vh, 'config', 'config.toml'), '');
});

function config(toml: string): void {
  fs.writeFileSync(path.join(vh, 'config', 'config.toml'), toml);
}

describe('control socket helpers', () => {
  it('lists socket ids and asks them in parallel, leaving out stale and hung ones', async () => {
    expect(controlSocketIds({ VITRINE_HOME: vh })).toEqual(['ghost', 'google-messages', 'outlook', 'slack', 'teams']);
    expect(controlSocketIds({ VITRINE_HOME: path.join(tmp, 'nowhere') })).toEqual([]);
    const started = Date.now();
    const statuses = await probeStatuses(['outlook', 'ghost', 'slack', 'gmail'], { VITRINE_HOME: vh }, 150);
    expect(Date.now() - started).toBeLessThan(1000);
    expect([...statuses.keys()]).toEqual(['outlook']);
    expect(statuses.get('outlook')).toMatchObject({ unread: 3, dnd: false });
  });
});

describe('vitrine waybar', () => {
  it('prints one JSON line with the total, a per-app tooltip and classes', async () => {
    const { ctx, stdout } = ctxWith();
    expect(await runCli(['waybar'], ctx)).toBe(0);
    expect(stdout.text.endsWith('\n')).toBe(true);
    expect(stdout.text.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(stdout.text)).toEqual({
      text: '✉3 💬2',
      // Config order: google-messages is the first preset.
      tooltip: '5 unread\nGoogle Messages — no unread\nOutlook — 3 unread\nMicrosoft Teams — 2 unread',
      class: ['unread'],
      alt: 'unread',
      percentage: 5,
    });
  });

  it('takes the format and icons from [waybar], and flags override them', async () => {
    config('[waybar]\nformat = "M{total}"\nformat-idle = "M"\nicons = { outlook = "O", teams = "T" }\n');
    const fromConfig = ctxWith();
    await runCli(['waybar'], fromConfig.ctx);
    expect(JSON.parse(fromConfig.stdout.text).text).toBe('M5');
    const flags = ctxWith();
    await runCli(['waybar', '--format', '{apps} / {teams}'], flags.ctx);
    expect(JSON.parse(flags.stdout.text).text).toBe('O3 T2 / 2');
    state.outlook!.unread = 0;
    state.teams!.unread = 0;
    const idle = ctxWith();
    await runCli(['waybar', '--format-idle', 'quiet'], idle.ctx);
    expect(JSON.parse(idle.stdout.text)).toMatchObject({ text: 'quiet', class: ['idle'], alt: 'idle', percentage: 0 });
  });

  it('--apps limits the apps, in the given order', async () => {
    const { ctx, stdout } = ctxWith();
    expect(await runCli(['waybar', '--apps', 'teams,google-messages'], ctx)).toBe(0);
    const out = JSON.parse(stdout.text);
    expect(out.text).toBe('💬2');
    expect(out.tooltip).toBe('2 unread\nMicrosoft Teams — 2 unread\nGoogle Messages — no unread');
    expect(received.has('outlook')).toBe(false);
  });

  it('reports dnd', async () => {
    state.teams!.dnd = true;
    const { ctx, stdout } = ctxWith();
    await runCli(['waybar'], ctx);
    expect(JSON.parse(stdout.text)).toMatchObject({ class: ['unread', 'dnd'], alt: 'dnd-unread' });
  });

  it('rejects unknown apps and bad flags', async () => {
    const unknown = ctxWith();
    expect(await runCli(['waybar', '--apps', 'outlok'], unknown.ctx)).toBe(1);
    expect(unknown.stderr.text).toContain('Did you mean "outlook"?');
    for (const argv of [['waybar', '--interval', '2'], ['waybar', '--watch', '--interval', '0.1'], ['waybar', '--watch', '--interval', 'soon'], ['waybar', 'outlook'], ['waybar', '--apps', ','], ['waybar', '--apps', 'Bad_Id']]) {
      const { ctx, stderr } = ctxWith();
      expect(await runCli(argv, ctx), argv.join(' ')).toBe(2);
      expect(stderr.text, argv.join(' ')).toMatch(/Usage: vitrine waybar/);
    }
  });

  it('--watch prints the first line, then only changes', async () => {
    const { ctx, stdout } = ctxWith();
    const ac = new AbortController();
    const sleeps: number[] = [];
    // Each "sleep" is one poll boundary: change the state of the fake apps between polls.
    const script = [
      () => {}, // unchanged
      () => (state.outlook!.unread = 4),
      () => {}, // unchanged
      () => (state.teams!.dnd = true),
      () => ac.abort(),
    ];
    const code = await runWaybar(['--watch', '--interval', '2'], ctx, {
      signal: ac.signal,
      sleep: async (ms) => {
        sleeps.push(ms);
        script[sleeps.length - 1]?.();
      },
    });
    expect(code).toBe(0);
    const lines = stdout.text.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.text, l.alt])).toEqual([
      ['✉3 💬2', 'unread'],
      ['✉4 💬2', 'unread'],
      ['✉4 💬2', 'dnd-unread'],
    ]);
    expect(sleeps.every((ms) => ms === 2000)).toBe(true);
  });

  it('--watch stops once its parent (Waybar) is gone', async () => {
    const { ctx, stdout } = ctxWith();
    let polls = 0;
    const code = await runWaybar(['--watch'], ctx, {
      sleep: async () => void polls++,
      orphaned: () => polls >= 2,
    });
    expect(code).toBe(0);
    expect(polls).toBe(2);
    expect(stdout.text.trim().split('\n')).toHaveLength(1);
  });

  it('waybarLine re-reads the config on every poll', async () => {
    const a = await waybarLine({ env: { VITRINE_HOME: vh } });
    config('[waybar]\nformat = "{total}!"\n');
    const b = await waybarLine({ env: { VITRINE_HOME: vh } });
    expect(JSON.parse(a).text).toBe('✉3 💬2');
    expect(JSON.parse(b).text).toBe('5!');
  });
});

describe('vitrine focus --unread', () => {
  it('focuses the running app with the most unread through its control socket', async () => {
    state.teams!.unread = 9;
    const { ctx, stdout, stderr } = ctxWith();
    expect(await runCli(['focus', '--unread'], ctx)).toBe(0);
    expect(received.get('teams')?.map((r) => r.cmd)).toEqual(['status', 'focus']);
    expect(received.get('outlook')?.map((r) => r.cmd)).toEqual(['status']);
    expect(stdout.text + stderr.text).toBe('');
  });

  it('--apps limits the candidates', async () => {
    const { ctx } = ctxWith();
    expect(await runCli(['focus', '--unread', '--apps', 'google-messages,outlook'], ctx)).toBe(0);
    expect(received.get('outlook')?.map((r) => r.cmd)).toEqual(['status', 'focus']);
    expect(received.has('teams')).toBe(false);
  });

  it('does nothing when nothing is unread', async () => {
    state.outlook!.unread = 0;
    state.teams!.unread = null;
    const { ctx, stdout } = ctxWith();
    expect(await runCli(['focus', '--unread'], ctx)).toBe(0);
    for (const reqs of received.values()) expect(reqs.map((r) => r.cmd)).toEqual(['status']);
    expect(stdout.text).toBe('');
  });

  it('usage errors', async () => {
    for (const argv of [['focus', 'outlook', '--unread'], ['focus', '--apps', 'outlook'], ['focus', '--unread', '--apps', '']]) {
      const { ctx, stderr } = ctxWith();
      expect(await runCli(argv, ctx), argv.join(' ')).toBe(2);
      expect(stderr.text).toMatch(/Usage: vitrine focus/);
    }
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCli } from '../src/cli/index';
import { makeContext, type CliContext } from '../src/cli/context';
import { loadConfig } from '../src/core/config';
import type { FetchLike } from '../src/core/manifest';

const repoRoot = path.resolve(__dirname, '..');
const binJs = fs.realpathSync(path.join(repoRoot, 'bin', 'vitrine.js'));
let tmp: string;
let vh: string;

function png(w: number, h = w): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
}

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

/** A canned response; `redirect` is the final URL after (pretend) redirects. */
type Route = { body: string | Uint8Array; type?: string; redirect?: string };

function fakeFetch(routes: Record<string, Route>, log: string[]): FetchLike {
  return async (url) => {
    log.push(url);
    const r = routes[url];
    if (!r) return new Response('nope', { status: 404 });
    const res = new Response(r.body as BodyInit, { headers: { 'content-type': r.type ?? 'text/html' } });
    Object.defineProperty(res, 'url', { value: r.redirect ?? url });
    return res;
  };
}

const noNetwork: FetchLike = async (url) => {
  throw new Error(`network disabled in tests (${url})`);
};

function ctxWith(over: Partial<CliContext> = {}) {
  const stdout = sink();
  const stderr = sink();
  const ctx = makeContext({
    env: { HOME: path.join(tmp, 'home'), VITRINE_HOME: vh, PATH: '', NO_COLOR: '1' },
    stdout,
    stderr,
    stdinIsTTY: false,
    fetch: noNetwork,
    exec: async () => ({ code: 0, stdout: '', stderr: '' }),
    which: () => undefined,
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

const MAIL_PAGE = '<html><head><title>Mail</title><link rel="manifest" href="/manifest.json"></head></html>';
const app = (p: string) => path.join(vh, p);

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-inst-'));
  vh = path.join(tmp, 'vh');
  fs.mkdirSync(path.join(vh, 'config'), { recursive: true });
  fs.writeFileSync(
    path.join(vh, 'config', 'config.toml'),
    '[apps.mail]\nname = "Mail"\nurl = "https://mail.example.com/app/"\ncategories = ["Network", "Email"]\n',
  );
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('install', () => {
  it('writes the desktop file and the manifest icon, idempotently', async () => {
    const log: string[] = [];
    const routes: Record<string, Route> = {
      'https://mail.example.com/app/': { body: MAIL_PAGE },
      'https://mail.example.com/manifest.json': {
        body: JSON.stringify({ icons: [{ src: '/i/192.png', sizes: '192x192', type: 'image/png' }, { src: '/i/64.png', sizes: '64x64', type: 'image/png' }] }),
      },
      'https://mail.example.com/i/192.png': { body: png(192), type: 'image/png' },
    };
    const calls: string[][] = [];
    const { ctx, stdout } = ctxWith({
      fetch: fakeFetch(routes, log),
      which: (c) => (c === 'update-desktop-database' ? '/usr/bin/update-desktop-database' : undefined),
      exec: async (cmd, args) => {
        calls.push([cmd, ...args]);
        return { code: 0, stdout: '', stderr: '' };
      },
    });
    expect(await runCli(['install', 'mail'], ctx)).toBe(0);
    const desktop = fs.readFileSync(app('applications/vitrine-mail.desktop'), 'utf8');
    expect(desktop).toContain(`Exec=/usr/bin/node ${binJs} run mail\n`);
    expect(desktop).toContain('TryExec=/usr/bin/node\n');
    expect(desktop).toContain('Icon=vitrine-mail\n');
    expect(desktop).toContain('StartupWMClass=vitrine-mail\n');
    expect(desktop).toContain('X-Vitrine-App=mail\n');
    expect(fs.readFileSync(app('icons/hicolor/192x192/apps/vitrine-mail.png'))).toEqual(Buffer.from(png(192)));
    expect(log).toEqual(['https://mail.example.com/app/', 'https://mail.example.com/manifest.json', 'https://mail.example.com/i/192.png']);
    expect(calls).toEqual([['/usr/bin/update-desktop-database', '-q', app('applications')]]);
    expect(stdout.text).toContain('icon 192×192 PNG from https://mail.example.com/i/192.png');

    const again = ctxWith({ fetch: fakeFetch(routes, []) });
    expect(await runCli(['install', 'mail'], again.ctx)).toBe(0);
    expect(again.stdout.text).toContain('(unchanged)');

    // The site now serves a 300 px icon: not a hicolor size, so it goes to data/icons with an absolute Icon=.
    routes['https://mail.example.com/i/192.png'] = { body: png(300), type: 'image/png' };
    expect(await runCli(['install', 'mail'], ctxWith({ fetch: fakeFetch(routes, []) }).ctx)).toBe(0);
    expect(fs.existsSync(app('icons/hicolor/192x192/apps/vitrine-mail.png'))).toBe(false);
    expect(fs.readFileSync(app('applications/vitrine-mail.desktop'), 'utf8')).toContain(`Icon=${app('data/icons/vitrine-mail.png')}\n`);
  });

  it('uses a configured SVG icon URL', async () => {
    fs.appendFileSync(path.join(vh, 'config', 'config.toml'), 'icon = "https://cdn.example.com/logo.svg"\n');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>';
    const log: string[] = [];
    const { ctx } = ctxWith({ fetch: fakeFetch({ 'https://cdn.example.com/logo.svg': { body: svg, type: 'image/svg+xml' } }, log) });
    expect(await runCli(['install', 'mail'], ctx)).toBe(0);
    expect(log).toEqual(['https://cdn.example.com/logo.svg']);
    expect(fs.readFileSync(app('icons/hicolor/scalable/apps/vitrine-mail.svg'), 'utf8')).toBe(svg);
  });

  it('installs the lab with its bundled icon and no network', async () => {
    const { ctx } = ctxWith();
    expect(await runCli(['install', 'lab'], ctx)).toBe(0);
    const icon = app('icons/hicolor/256x256/apps/vitrine-lab.png');
    expect(fs.readFileSync(icon)).toEqual(fs.readFileSync(path.join(repoRoot, 'assets/brand/png/lab-256.png')));
  });

  it('falls back to the Vitrine icon offline, with a warning', async () => {
    const { ctx, stdout } = ctxWith();
    expect(await runCli(['install', 'mail', '--offline'], ctx)).toBe(0);
    expect(stdout.text).toContain('using the Vitrine icon');
    expect(fs.existsSync(app('icons/hicolor/256x256/apps/vitrine-mail.png'))).toBe(true);
  });

  it('honours VITRINE_LAUNCHER', async () => {
    const { ctx } = ctxWith();
    ctx.env = { ...ctx.env, VITRINE_LAUNCHER: 'vitrine' };
    expect(await runCli(['install', 'lab'], ctx)).toBe(0);
    const desktop = fs.readFileSync(app('applications/vitrine-lab.desktop'), 'utf8');
    expect(desktop).toContain('Exec=vitrine run lab\n');
    expect(desktop).not.toContain('TryExec');
  });

  it("refuses to overwrite a desktop file it didn't write unless --force", async () => {
    fs.mkdirSync(app('applications'), { recursive: true });
    fs.writeFileSync(app('applications/vitrine-lab.desktop'), '[Desktop Entry]\nName=Mine\n');
    const { ctx, stdout } = ctxWith();
    expect(await runCli(['install', 'lab'], ctx)).toBe(1);
    expect(stdout.text).toContain('not written by Vitrine');
    expect(await runCli(['install', 'lab', '--force'], ctxWith().ctx)).toBe(0);
    expect(fs.readFileSync(app('applications/vitrine-lab.desktop'), 'utf8')).toContain('X-Vitrine-App=lab');
  });

  it('says when the page redirects to sign-in, and falls back to the public favicon.ico (as PNG)', async () => {
    const { encodePng } = await import('../src/core/ico');
    const big = encodePng(new Uint8Array(256 * 256 * 4).fill(90), 256, 256);
    // An ICO with one embedded 256 px PNG entry.
    const icoFile = new Uint8Array(22 + big.length);
    const dv = new DataView(icoFile.buffer);
    dv.setUint16(2, 1, true);
    dv.setUint16(4, 1, true);
    dv.setUint16(12, 32, true);
    dv.setUint32(14, big.length, true);
    dv.setUint32(18, 22, true);
    icoFile.set(big, 22);
    const signIn = (url: string): Route => ({ body: '<html><title>Sign in</title></html>', redirect: url });
    const login = 'https://login.microsoftonline.com/common/oauth2/authorize?client_id=x';
    const log: string[] = [];
    const routes: Record<string, Route> = {
      'https://mail.example.com/app/': signIn(login),
      // A favicon behind the same wall: a sign-in page, not an image.
      'https://mail.example.com/app/favicon.ico': signIn(login),
      'https://mail.example.com/favicon.ico': { body: icoFile, type: 'image/x-icon' },
    };
    const { ctx, stdout } = ctxWith({ fetch: fakeFetch(routes, log) });
    expect(await runCli(['install', 'mail'], ctx)).toBe(0);
    expect(fs.readFileSync(app('icons/hicolor/256x256/apps/vitrine-mail.png'))).toEqual(Buffer.from(big));
    expect(stdout.text).toContain('icon 256×256 PNG from https://mail.example.com/favicon.ico (ICO)');
    expect(stdout.text).not.toContain('using the Vitrine icon');

    // No public favicon either: the brand icon, and a warning that says why.
    delete routes['https://mail.example.com/favicon.ico'];
    const again = ctxWith({ fetch: fakeFetch(routes, []) });
    expect(await runCli(['install', 'mail'], again.ctx)).toBe(0);
    expect(again.stdout.text).toContain('https://mail.example.com/app/ redirects to sign-in (login.microsoftonline.com) and no public favicon was found');
    expect(again.stdout.text).toContain('using the Vitrine icon');
    expect(again.stdout.text).not.toContain('no PNG or SVG icon found');
  });

  it('rejects an HTML page served in place of an icon', async () => {
    fs.appendFileSync(path.join(vh, 'config', 'config.toml'), 'icon = "https://cdn.example.com/logo.png"\n');
    const routes: Record<string, Route> = { 'https://cdn.example.com/logo.png': { body: '<!doctype html><p>Access denied</p>', type: 'text/html' } };
    const { ctx, stdout } = ctxWith({ fetch: fakeFetch(routes, []) });
    expect(await runCli(['install', 'mail', '--offline'], ctx)).toBe(0); // offline: not even fetched
    expect(stdout.text).not.toContain('Access denied');
    const online = ctxWith({ fetch: fakeFetch(routes, []) });
    expect(await runCli(['install', 'mail'], online.ctx)).toBe(0);
    expect(online.stdout.text).toContain('got a web page (text/html), not an image');
  });

  it('installs a PNG next to an SVG icon, for the tray and window (Electron cannot load SVG)', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>';
    const page =
      '<html><head><link rel="icon" href="/logo.svg" type="image/svg+xml"><link rel="icon" href="/fav-32.png" sizes="32x32"></head></html>';
    const routes: Record<string, Route> = {
      'https://mail.example.com/app/': { body: page },
      'https://mail.example.com/logo.svg': { body: svg, type: 'image/svg+xml' },
      'https://mail.example.com/fav-32.png': { body: png(32), type: 'image/png' },
    };
    const { ctx, stdout } = ctxWith({ fetch: fakeFetch(routes, []) });
    expect(await runCli(['install', 'mail'], ctx)).toBe(0);
    expect(fs.readFileSync(app('icons/hicolor/scalable/apps/vitrine-mail.svg'), 'utf8')).toBe(svg);
    expect(fs.readFileSync(app('icons/hicolor/32x32/apps/vitrine-mail.png'))).toEqual(Buffer.from(png(32)));
    expect(fs.readFileSync(app('applications/vitrine-mail.desktop'), 'utf8')).toContain('Icon=vitrine-mail\n');
    expect(stdout.text).toContain('+ 32×32 PNG from https://mail.example.com/fav-32.png (for the tray and window)');

    // No PNG anywhere: the SVG alone, with a warning about the tray and window.
    delete routes['https://mail.example.com/fav-32.png'];
    const again = ctxWith({ fetch: fakeFetch(routes, []) });
    expect(await runCli(['install', 'mail'], again.ctx)).toBe(0);
    expect(fs.existsSync(app('icons/hicolor/32x32/apps/vitrine-mail.png'))).toBe(false);
    expect(again.stdout.text).toContain('only an SVG icon was found');
  });

  it('reports config warnings on stderr', async () => {
    fs.appendFileSync(path.join(vh, 'config', 'config.toml'), '[theme]\nopacty = 0.5\n');
    const { ctx, stderr } = ctxWith();
    expect(await runCli(['install', 'lab'], ctx)).toBe(0);
    expect(stderr.text).toContain('1 config warning (the affected settings use their defaults); run `vitrine config` for details');
  });

  it('rejects unknown apps', async () => {
    const { ctx, stderr } = ctxWith();
    expect(await runCli(['install', 'nope'], ctx)).toBe(1);
    expect(stderr.text).toContain('Unknown app "nope"');
  });
});

describe('uninstall', () => {
  it('removes only its own files, and purges the profile with --yes', async () => {
    expect(await runCli(['install', 'lab', 'mail', '--offline'], ctxWith().ctx)).toBe(0);
    fs.writeFileSync(app('applications/vitrine-mail.desktop'), '[Desktop Entry]\nName=Hand-made\n');
    const profile = app('data/apps/lab');
    fs.mkdirSync(profile, { recursive: true });

    const { ctx, stdout } = ctxWith();
    expect(await runCli(['uninstall', 'lab', 'mail'], ctx)).toBe(0);
    expect(fs.existsSync(app('applications/vitrine-lab.desktop'))).toBe(false);
    expect(fs.existsSync(app('icons/hicolor/256x256/apps/vitrine-lab.png'))).toBe(false);
    expect(fs.existsSync(app('icons/hicolor/256x256/apps/vitrine-mail.png'))).toBe(false);
    expect(fs.readFileSync(app('applications/vitrine-mail.desktop'), 'utf8')).toContain('Hand-made');
    expect(stdout.text).toContain('kept');
    expect(fs.existsSync(profile)).toBe(true);

    const refuse = ctxWith();
    expect(await runCli(['uninstall', 'lab', '--purge'], refuse.ctx)).toBe(1);
    expect(refuse.stdout.text).toContain('add --yes');
    expect(fs.existsSync(profile)).toBe(true);

    expect(await runCli(['uninstall', 'lab', '--purge', '--yes'], ctxWith().ctx)).toBe(0);
    expect(fs.existsSync(profile)).toBe(false);
  });

  it('asks on a terminal', async () => {
    const profile = app('data/apps/mail');
    fs.mkdirSync(profile, { recursive: true });
    const questions: string[] = [];
    const { ctx } = ctxWith({
      stdinIsTTY: true,
      confirm: async (q) => {
        questions.push(q);
        return false;
      },
    });
    expect(await runCli(['uninstall', 'mail', '--purge'], ctx)).toBe(0);
    expect(questions[0]).toMatch(/^Delete .*data\/apps\/mail/);
    expect(fs.existsSync(profile)).toBe(true);
  });
});

describe('add', () => {
  const routes: Record<string, Route> = {
    'https://fastmail.example/': {
      body: '<head><title>Fastmail</title><link rel="manifest" href="/m.json"><style>.x{color:var(--colorNeutralForeground1)}</style></head><div class="fui-FluentProvider"></div>',
    },
    'https://fastmail.example/m.json': {
      body: JSON.stringify({ name: 'Fastmail', start_url: '/mail/', scope: '/', theme_color: '#0a4ea3', icons: [{ src: '/icon.png', sizes: '512x512', type: 'image/png' }] }),
    },
  };

  it('appends a drafted app to a new config created from the starter', async () => {
    fs.rmSync(path.join(vh, 'config', 'config.toml'));
    const { ctx, stdout } = ctxWith({ fetch: fakeFetch(routes, []) });
    expect(await runCli(['add', 'https://fastmail.example/', '--yes'], ctx)).toBe(0);
    const text = fs.readFileSync(path.join(vh, 'config', 'config.toml'), 'utf8');
    expect(text).toMatch(/^#:schema /);
    expect(text).toMatch(/\n\[apps\.fastmail\]\nname = "Fastmail"\nurl = "https:\/\/fastmail\.example\/mail\/"\n/);
    const { config, warnings } = loadConfig({ env: ctx.env });
    expect(warnings).toEqual([]);
    expect(config.apps.fastmail).toMatchObject({
      name: 'Fastmail',
      url: 'https://fastmail.example/mail/',
      domains: ['fastmail.example'],
      adapters: ['fluent'],
      themeColor: '#0a4ea3',
      icon: 'https://fastmail.example/icon.png',
      categories: ['Network', 'Email'],
    });
    expect(stdout.text).toContain('Added fastmail');
    expect(stdout.text).toContain('vitrine install fastmail');

    const dup = ctxWith({ fetch: fakeFetch(routes, []) });
    expect(await runCli(['add', 'https://fastmail.example/', '--yes'], dup.ctx)).toBe(1);
    expect(dup.stderr.text).toContain('already exists');
  });

  it('appends to an existing config, honouring --id and --name', async () => {
    const { ctx } = ctxWith({ fetch: fakeFetch(routes, []) });
    expect(await runCli(['add', 'fastmail.example', '--id', 'work-mail', '--name', 'Work Mail', '-y'], ctx)).toBe(0);
    const text = fs.readFileSync(path.join(vh, 'config', 'config.toml'), 'utf8');
    expect(text.startsWith('[apps.mail]\n')).toBe(true);
    expect(text).toContain('\n\n[apps.work-mail]\nname = "Work Mail"\n');
    expect(loadConfig({ env: ctx.env }).config.apps['work-mail']?.name).toBe('Work Mail');
  });

  it('writes nothing on --dry-run, or when the id is taken by a preset', async () => {
    const before = fs.readFileSync(path.join(vh, 'config', 'config.toml'), 'utf8');
    const dry = ctxWith({ fetch: fakeFetch(routes, []) });
    expect(await runCli(['add', 'https://fastmail.example/', '--dry-run'], dry.ctx)).toBe(0);
    expect(dry.stdout.text).toContain('[apps.fastmail]');
    expect(dry.stdout.text).toContain('Dry run');
    const taken = ctxWith({ fetch: fakeFetch(routes, []) });
    expect(await runCli(['add', 'https://fastmail.example/', '--id', 'outlook', '--yes'], taken.ctx)).toBe(1);
    expect(taken.stderr.text).toContain('--id');
    expect(fs.readFileSync(path.join(vh, 'config', 'config.toml'), 'utf8')).toBe(before);
  });

  it('asks before writing on a terminal', async () => {
    const before = fs.readFileSync(path.join(vh, 'config', 'config.toml'), 'utf8');
    const { ctx, stdout } = ctxWith({ fetch: fakeFetch(routes, []), stdinIsTTY: true, confirm: async () => false });
    expect(await runCli(['add', 'https://fastmail.example/'], ctx)).toBe(1);
    expect(stdout.text).toContain('Nothing written');
    expect(fs.readFileSync(path.join(vh, 'config', 'config.toml'), 'utf8')).toBe(before);
  });
});

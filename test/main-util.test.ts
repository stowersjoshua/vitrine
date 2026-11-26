import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { NiriWindow } from '../src/core/niri-ipc';
import {
  appArgv,
  clampOpacity,
  debounce,
  defaultScreenshotFile,
  errorPageUrl,
  matchShortcut,
  mimeTypeFor,
  NOTIFY_LIMITS,
  nextZoom,
  parseControlRequest,
  parseRunArgs,
  pickMainWindow,
  rateLimiter,
  redactUrl,
  resolveAssetPath,
  sanitizeFilename,
  screenshotTarget,
  shouldShowErrorPage,
  uniqueFilename,
  validateNotifyPayload,
  withTimeout,
  type KeyInput,
} from '../src/main/util';

describe('appArgv', () => {
  it('skips Electron and the script in development', () => {
    expect(appArgv(['/e/electron', '/r/dist/main/main.js', 'run', 'outlook'], true)).toEqual(['run', 'outlook']);
    expect(appArgv(['/e/electron', '--ozone-platform=wayland', '/r/dist/main/main.js', 'run', 'x', '--devtools'], true)).toEqual([
      'run',
      'x',
      '--devtools',
    ]);
    expect(appArgv(['/e/electron'], true)).toEqual([]);
  });
  it('skips only the binary when packaged', () => {
    expect(appArgv(['/opt/vitrine/vitrine', 'run', 'teams'], false)).toEqual(['run', 'teams']);
  });
});

describe('parseRunArgs', () => {
  it('parses run <id> with flags in any order', () => {
    expect(parseRunArgs(['run', 'outlook'])).toEqual({ kind: 'run', id: 'outlook', devtools: false });
    expect(parseRunArgs(['run', '--devtools', 'teams', '--url', 'https://teams.microsoft.com/x'])).toEqual({
      kind: 'run',
      id: 'teams',
      url: 'https://teams.microsoft.com/x',
      devtools: true,
    });
    expect(parseRunArgs(['run', 'gmail', '--url=https://mail.google.com/'])).toMatchObject({ kind: 'run', url: 'https://mail.google.com/' });
  });
  it('ignores Chromium switches', () => {
    expect(parseRunArgs(['--ozone-platform=wayland', 'run', 'outlook', '--original-process-start-time=123'])).toEqual({
      kind: 'run',
      id: 'outlook',
      devtools: false,
    });
  });
  it('accepts a bare id', () => {
    expect(parseRunArgs(['google-messages'])).toEqual({ kind: 'run', id: 'google-messages', devtools: false });
  });
  it('sends CLI commands and help to the CLI', () => {
    expect(parseRunArgs(['list'])).toEqual({ kind: 'cli', args: ['list'] });
    expect(parseRunArgs(['theme', '--css', 'outlook'])).toEqual({ kind: 'cli', args: ['theme', '--css', 'outlook'] });
    expect(parseRunArgs([])).toEqual({ kind: 'cli', args: [] });
    expect(parseRunArgs(['--help'])).toEqual({ kind: 'cli', args: ['--help'] });
    expect(parseRunArgs(['run', '--help'])).toEqual({ kind: 'cli', args: ['run', '--help'] });
    expect(parseRunArgs(['Not An Id'])).toMatchObject({ kind: 'cli' });
    expect(parseRunArgs(['--ozone-platform=wayland', 'doctor'])).toEqual({ kind: 'cli', args: ['doctor'] });
  });
  it('reports usage errors', () => {
    expect(parseRunArgs(['run'])).toMatchObject({ kind: 'error' });
    expect(parseRunArgs(['run', 'x', '--url'])).toMatchObject({ kind: 'error' });
    expect(parseRunArgs(['run', '../etc'])).toMatchObject({ kind: 'error' });
  });
});

describe('redactUrl', () => {
  it('keeps only scheme and host: no path, query, fragment or credentials (security review I1)', () => {
    expect(redactUrl('https://user:pw@outlook.office.com/mail/inbox?token=abc#x')).toBe('https://outlook.office.com/…');
    expect(redactUrl('https://outlook.office.com/mail/id/AAMkAGI2THVSAAA%3D')).toBe('https://outlook.office.com/…');
    expect(redactUrl('https://teams.microsoft.com/')).toBe('https://teams.microsoft.com/');
    expect(redactUrl('https://teams.microsoft.com/?tenant=x')).toBe('https://teams.microsoft.com/…');
  });
  it('hides long paths and opaque schemes', () => {
    expect(redactUrl(`https://a.example/${'x'.repeat(100)}`)).toBe('https://a.example/…');
    expect(redactUrl('https://a.example/%0Afake%20entry')).toBe('https://a.example/…');
    expect(redactUrl('data:text/html,<b>secret</b>')).toBe('data:…');
    expect(redactUrl('mailto:someone@example.com')).toBe('mailto:…');
    expect(redactUrl('nope')).toBe('<invalid url>');
    expect(redactUrl(undefined)).toBe('<none>');
  });
});

describe('files', () => {
  it('sanitizes download names', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('___.._etc_passwd');
    expect(sanitizeFilename('.bashrc')).toBe('_bashrc');
    expect(sanitizeFilename('a\u0000b\nc.pdf')).toBe('a_bc.pdf');
    expect(sanitizeFilename('')).toBe('download');
    expect(Buffer.byteLength(sanitizeFilename(`${'é'.repeat(300)}.pdf`))).toBeLessThanOrEqual(200);
    expect(sanitizeFilename(`${'é'.repeat(300)}.pdf`).endsWith('.pdf')).toBe(true);
  });
  it('makes unique names', () => {
    const taken = new Set(['/d/report.pdf', '/d/report (1).pdf', '/d/a.tar.gz']);
    const exists = (p: string) => taken.has(p);
    expect(uniqueFilename('/d', 'new.txt', exists)).toBe(path.join('/d', 'new.txt'));
    expect(uniqueFilename('/d', 'report.pdf', exists)).toBe(path.join('/d', 'report (2).pdf'));
    expect(uniqueFilename('/d', 'a.tar.gz', exists)).toBe(path.join('/d', 'a (1).tar.gz'));
  });
  it('knows common MIME types', () => {
    expect(mimeTypeFor('/x/index.html')).toBe('text/html; charset=utf-8');
    expect(mimeTypeFor('/x/logo.SVG')).toBe('image/svg+xml');
    expect(mimeTypeFor('/x/app.js')).toBe('text/javascript; charset=utf-8');
    expect(mimeTypeFor('/x/blob')).toBe('application/octet-stream');
  });
});

describe('resolveAssetPath', () => {
  const root = '/srv/assets/lab';
  it('maps paths under the root', () => {
    expect(resolveAssetPath(root, '/index.html')).toBe('/srv/assets/lab/index.html');
    expect(resolveAssetPath(root, '/css/a%20b.css')).toBe('/srv/assets/lab/css/a b.css');
    expect(resolveAssetPath(root, '/')).toBe('/srv/assets/lab/index.html');
    expect(resolveAssetPath(root, '/sub/')).toBe('/srv/assets/lab/sub/index.html');
    expect(resolveAssetPath(root, '')).toBe('/srv/assets/lab/index.html');
  });
  it.each([
    '/../pages/offline.html',
    '/%2e%2e/%2e%2e/etc/passwd',
    '/a/../../b',
    '/..%2f..%2fetc%2fpasswd',
    '/a%5c..%5cb',
    '/a%00.html',
    '/.git/config',
    '/%E0%A4%A',
  ])('refuses %s', (p) => {
    expect(resolveAssetPath(root, p)).toBeNull();
  });
});

describe('validateNotifyPayload', () => {
  const base = { id: 'n1', title: 'Hello' };
  it('accepts and normalizes a minimal payload', () => {
    expect(validateNotifyPayload(base)).toEqual({ id: 'n1', title: 'Hello', body: '', silent: false, requireInteraction: false, source: 'window' });
  });
  it('keeps valid optional fields', () => {
    const p = validateNotifyPayload({ ...base, body: 'b', tag: 't', silent: true, requireInteraction: true, source: 'sw', icon: 'https://x.example/i.png' });
    expect(p).toMatchObject({ body: 'b', tag: 't', silent: true, requireInteraction: true, source: 'sw', icon: 'https://x.example/i.png' });
    expect(validateNotifyPayload({ ...base, icon: 'data:image/png;base64,AAAA' })?.icon).toBe('data:image/png;base64,AAAA');
  });
  it('drops unsafe icons and truncates long text', () => {
    expect(validateNotifyPayload({ ...base, icon: 'file:///etc/passwd' })?.icon).toBeUndefined();
    expect(validateNotifyPayload({ ...base, icon: 'javascript:alert(1)' })?.icon).toBeUndefined();
    expect(validateNotifyPayload({ ...base, icon: 'data:text/html;base64,AAAA' })?.icon).toBeUndefined();
    expect(validateNotifyPayload({ ...base, title: 'x'.repeat(1000) })?.title.length).toBe(NOTIFY_LIMITS.title);
    expect(validateNotifyPayload({ ...base, body: 'x'.repeat(5000) })?.body.length).toBe(NOTIFY_LIMITS.body);
  });
  it.each([null, 'x', [], { title: 'x' }, { id: 'n1' }, { id: 'bad id!', title: 'x' }, { id: 'n1', title: 3 }])('rejects %j', (raw) => {
    expect(validateNotifyPayload(raw)).toBeNull();
  });
});

describe('pickMainWindow', () => {
  const w = (id: number, over: Partial<NiriWindow>): NiriWindow => ({
    id,
    title: null,
    app_id: 'vitrine-teams',
    pid: 100,
    workspace_id: 1,
    is_focused: false,
    ...over,
  });
  it('prefers the window with our title, then the oldest', () => {
    const list = [w(7, { title: 'Sign in' }), w(3, { title: 'Chat' }), w(9, { app_id: 'firefox', pid: 5, title: 'Chat' })];
    expect(pickMainWindow(list, { pid: 100, appId: 'vitrine-teams', title: 'Chat' })?.id).toBe(3);
    expect(pickMainWindow(list, { pid: 100, appId: 'vitrine-teams', title: 'Nope' })?.id).toBe(3);
    expect(pickMainWindow([w(7, {}), w(5, {})], { pid: 100, appId: 'vitrine-teams' })?.id).toBe(5);
  });
  it('falls back to app-id, then pid', () => {
    expect(pickMainWindow([w(4, { pid: 999 })], { pid: 100, appId: 'vitrine-teams' })?.id).toBe(4);
    expect(pickMainWindow([w(4, { app_id: 'something' })], { pid: 100, appId: 'vitrine-teams' })?.id).toBe(4);
    expect(pickMainWindow([w(4, { app_id: 'x', pid: 1 })], { pid: 100, appId: 'vitrine-teams' })).toBeUndefined();
  });
});

describe('zoom and opacity', () => {
  it('steps through Chrome zoom levels', () => {
    expect(nextZoom(1, 1)).toBe(1.1);
    expect(nextZoom(1, -1)).toBe(0.9);
    expect(nextZoom(1.05, 1)).toBe(1.1);
    expect(nextZoom(5, 1)).toBe(5);
    expect(nextZoom(0.25, -1)).toBe(0.25);
    expect(nextZoom(Number.NaN, 1)).toBe(1.1);
  });
  it('clamps opacity', () => {
    expect(clampOpacity(0.5)).toBe(0.5);
    expect(clampOpacity(0.78 + 0.05)).toBe(0.83);
    expect(clampOpacity(2)).toBe(1);
    expect(clampOpacity(0)).toBe(0.15);
    expect(clampOpacity('0.4')).toBe(0.4);
    expect(clampOpacity('x')).toBeNull();
    expect(clampOpacity(undefined)).toBeNull();
  });
});

describe('parseControlRequest', () => {
  it('accepts known commands', () => {
    expect(parseControlRequest('{"cmd":"status"}')).toEqual({ ok: true, request: { cmd: 'status' } });
    expect(parseControlRequest('{"cmd":"set-opacity","args":{"opacity":0.5}}')).toEqual({
      ok: true,
      request: { cmd: 'set-opacity', args: { opacity: 0.5 } },
    });
    expect(parseControlRequest('{"cmd":"dnd"}')).toMatchObject({ ok: true });
    expect(parseControlRequest('{"cmd":"screenshot","args":{"path":"/tmp/a.png"}}')).toMatchObject({ ok: true });
  });
  it.each(['nope', '[]', '{}', '{"cmd":"rm -rf"}', '{"cmd":"status","args":[1]}', '{"cmd":7}'])('rejects %s', (line) => {
    expect(parseControlRequest(line).ok).toBe(false);
  });
});

describe('error page', () => {
  it('skips aborted loads, unknown schemes and non-http failures', () => {
    expect(shouldShowErrorPage(-3, 'https://a.example/')).toBe(false);
    expect(shouldShowErrorPage(-302, 'msteams:/l/x')).toBe(false);
    expect(shouldShowErrorPage(-105, 'vitrine://app/offline.html')).toBe(false);
    expect(shouldShowErrorPage(-105, 'https://outlook.office.com/mail/')).toBe(true);
    expect(shouldShowErrorPage(-106, 'http://localhost:3000/')).toBe(true);
  });
  it('builds the offline URL with encoded parameters', () => {
    const u = new URL(errorPageUrl('https://a.example/x?y=1&z=2', -105, 'ERR_NAME_NOT_RESOLVED', 'Out & look'));
    expect(u.protocol).toBe('vitrine:');
    expect(u.host).toBe('app');
    expect(u.pathname).toBe('/offline.html');
    expect(u.searchParams.get('url')).toBe('https://a.example/x?y=1&z=2');
    expect(u.searchParams.get('code')).toBe('-105');
    expect(u.searchParams.get('app')).toBe('Out & look');
  });
});

describe('matchShortcut', () => {
  const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({
    type: 'keyDown',
    key: k,
    code: '',
    control: false,
    shift: false,
    alt: false,
    meta: false,
    ...mods,
  });
  it('maps the documented shortcuts in the main window', () => {
    expect(matchShortcut(key('F5'), 'main')).toBe('reload');
    expect(matchShortcut(key('r', { control: true, alt: true }), 'main')).toBe('reload');
    expect(matchShortcut(key('F5', { shift: true }), 'main')).toBe('reload-hard');
    expect(matchShortcut(key('F5', { control: true }), 'main')).toBe('reload-hard');
    expect(matchShortcut(key('F12'), 'main')).toBe('devtools');
    expect(matchShortcut(key('i', { control: true, alt: true }), 'main')).toBe('devtools');
    expect(matchShortcut(key('=', { control: true, code: 'Equal' }), 'main')).toBe('zoom-in');
    expect(matchShortcut(key('+', { control: true, shift: true, code: 'Equal' }), 'main')).toBe('zoom-in');
    expect(matchShortcut(key('-', { control: true, code: 'Minus' }), 'main')).toBe('zoom-out');
    expect(matchShortcut(key('0', { control: true, code: 'Digit0' }), 'main')).toBe('zoom-reset');
    expect(matchShortcut(key('ArrowLeft', { alt: true }), 'main')).toBe('back');
    expect(matchShortcut(key('ArrowRight', { alt: true }), 'main')).toBe('forward');
    expect(matchShortcut(key('g', { control: true, alt: true }), 'main')).toBe('toggle-glass');
    expect(matchShortcut(key('ArrowUp', { control: true, alt: true }), 'main')).toBe('opacity-up');
    expect(matchShortcut(key('ArrowDown', { control: true, alt: true }), 'main')).toBe('opacity-down');
    expect(matchShortcut(key('k', { control: true, alt: true }), 'main')).toBe('inspect');
    expect(matchShortcut(key('c', { control: true, alt: true }), 'main')).toBe('copy-url');
    expect(matchShortcut(key('o', { control: true, alt: true }), 'main')).toBe('open-browser');
    expect(matchShortcut(key('d', { control: true, alt: true }), 'main')).toBe('toggle-dnd');
    expect(matchShortcut(key('S', { control: true, alt: true }), 'main')).toBe('screenshot');
  });
  it("never takes the web apps' own keys", () => {
    // Outlook: Ctrl+R reply, Ctrl+Shift+R reply all, Ctrl+Q mark as read, Ctrl+W close item.
    // Teams: Ctrl+Shift+O camera, Ctrl+Shift+K raise hand, Ctrl+Shift+C call, Ctrl+Shift+G/I.
    for (const k of ['r', 'q', 'w', 'c', 'k', 'o', 'g', 'i']) {
      expect(matchShortcut(key(k, { control: true }), 'main')).toBeNull();
      expect(matchShortcut(key(k.toUpperCase(), { control: true, shift: true }), 'main')).toBeNull();
    }
    // The old opacity keys (Ctrl+Alt+= / -) and Ctrl+Alt+Shift combos are free too.
    expect(matchShortcut(key('=', { control: true, alt: true, code: 'Equal' }), 'main')).toBeNull();
    expect(matchShortcut(key('-', { control: true, alt: true, code: 'Minus' }), 'main')).toBeNull();
    expect(matchShortcut(key('G', { control: true, alt: true, shift: true }), 'main')).toBeNull();
    expect(matchShortcut(key('F5', { alt: true }), 'main')).toBeNull();
    expect(matchShortcut(key('F12', { shift: true }), 'main')).toBeNull();
  });
  it('leaves everything else to the page', () => {
    expect(matchShortcut(key('r'), 'main')).toBeNull();
    expect(matchShortcut(key('x', { control: true, alt: true }), 'main')).toBeNull();
    expect(matchShortcut(key('constructor', { control: true, alt: true }), 'main')).toBeNull();
    expect(matchShortcut(key('F5', { meta: true }), 'main')).toBeNull();
    expect(matchShortcut({ ...key('F5'), type: 'keyUp' }, 'main')).toBeNull();
    expect(matchShortcut({ ...key('r', { control: true, alt: true }), isComposing: true }, 'main')).toBeNull();
    expect(matchShortcut(key('Escape'), 'main')).toBeNull();
  });
  it('has no quit or close shortcut', () => {
    for (const role of ['main', 'popup', 'aux'] as const) {
      expect(matchShortcut(key('q', { control: true }), role)).toBeNull();
      expect(matchShortcut(key('w', { control: true }), role)).toBeNull();
      expect(matchShortcut(key('F4', { alt: true }), role)).toBeNull();
    }
  });
  it('limits popups and the About window', () => {
    expect(matchShortcut(key('g', { control: true, alt: true }), 'popup')).toBeNull();
    expect(matchShortcut(key('s', { control: true, alt: true }), 'popup')).toBeNull();
    expect(matchShortcut(key('F5'), 'popup')).toBe('reload');
    expect(matchShortcut(key('c', { control: true, alt: true }), 'popup')).toBe('copy-url');
    expect(matchShortcut(key('Escape'), 'aux')).toBe('escape');
    expect(matchShortcut(key('F5'), 'aux')).toBeNull();
    expect(matchShortcut(key('F12'), 'aux')).toBe('devtools');
  });
});

describe('screenshot paths', () => {
  it('names default captures <id>-<ISO>.png', () => {
    expect(defaultScreenshotFile('/s', 'outlook', new Date('2026-11-26T03:04:05.678Z'))).toBe('/s/outlook-2026-11-26T03-04-05-678Z.png');
  });
  it('accepts absolute and ~ paths, refuses relative ones', () => {
    expect(screenshotTarget(undefined, '/home/u')).toEqual({ ok: true, file: null });
    expect(screenshotTarget(null, '/home/u')).toEqual({ ok: true, file: null });
    expect(screenshotTarget('/tmp/a.png', '/home/u')).toEqual({ ok: true, file: '/tmp/a.png' });
    expect(screenshotTarget('/tmp/x/../a.png', '/home/u')).toEqual({ ok: true, file: '/tmp/a.png' });
    expect(screenshotTarget('~/shots/a.png', '/home/u')).toEqual({ ok: true, file: '/home/u/shots/a.png' });
    for (const bad of ['a.png', '', '   ', 7, {}, '/tmp/', '~', '~/', '/tmp/a\u0000.png']) expect(screenshotTarget(bad, '/home/u').ok).toBe(false);
  });
});

describe('misc', () => {
  it('debounces', async () => {
    vi.useFakeTimers();
    try {
      const fn = vi.fn();
      const d = debounce(fn, 150);
      d();
      d();
      vi.advanceTimersByTime(149);
      d();
      vi.advanceTimersByTime(150);
      expect(fn).toHaveBeenCalledTimes(1);
      d();
      d.cancel();
      vi.advanceTimersByTime(500);
      expect(fn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it('rate-limits in a sliding window', () => {
    let t = 0;
    const ok = rateLimiter(2, 1000, () => t);
    expect([ok(), ok(), ok()]).toEqual([true, true, false]);
    t = 1001;
    expect(ok()).toBe(true);
  });
  it('times out slow promises', async () => {
    await expect(withTimeout(new Promise(() => undefined), 10, 'slow')).rejects.toThrow('slow');
    await expect(withTimeout(Promise.resolve(3), 1000)).resolves.toBe(3);
  });
});

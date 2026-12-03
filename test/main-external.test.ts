/**
 * The Electron wiring of the security fixes, with `electron` mocked: external launches need
 * a user gesture (review M2), about:blank popups need an app-origin opener (M1), the
 * notification bridge only answers the app's own origins (M1) and is rate-limited with
 * coalescing (L3).
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => {
  const handlers = new Map<string, (e: unknown, ...args: unknown[]) => void>();
  const shown: Array<{ title: string; body: string }> = [];
  class FakeNotification {
    static isSupported() {
      return true;
    }
    readonly listeners = new Map<string, () => void>();
    constructor(readonly opts: { title: string; body: string }) {}
    on(ev: string, fn: () => void) {
      this.listeners.set(ev, fn);
      return this;
    }
    show() {
      shown.push({ title: this.opts.title, body: this.opts.body });
    }
    close() {}
  }
  return {
    handlers,
    shown,
    shell: { openExternal: vi.fn(() => Promise.resolve()) },
    ipcMain: { on: vi.fn((ch: string, fn: (e: unknown, ...a: unknown[]) => void) => handlers.set(ch, fn)) },
    BrowserWindow: { fromWebContents: vi.fn(() => null) },
    protocol: { registerSchemesAsPrivileged: vi.fn() },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createFromBuffer: () => ({ isEmpty: () => true }) },
    Notification: FakeNotification,
  };
});
vi.mock('electron', () => electron);

import { attachNavigation, isPopup, openExternal } from '../src/main/navigation';
import { Notifications } from '../src/main/notifications';
import type { AppContext } from '../src/main/context';

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), once: vi.fn(), file: undefined, debugEnabled: false };

let nextId = 1;
class FakeWebContents extends EventEmitter {
  readonly id = nextId++;
  url = 'https://teams.microsoft.com/v2/';
  openHandler: ((d: { url: string; referrer?: { url: string } }) => { action: string }) | null = null;
  readonly sent: Array<{ ch: string; msg: unknown }> = [];
  readonly mainFrame = {
    frameTreeNodeId: 1,
    send: (ch: string, msg: unknown) => this.sent.push({ ch, msg }),
  };
  getURL() {
    return this.url;
  }
  getTitle() {
    return '';
  }
  isDestroyed() {
    return false;
  }
  close() {}
  setWindowOpenHandler(fn: FakeWebContents['openHandler']) {
    this.openHandler = fn;
  }
  click() {
    this.emit('input-event', {}, { type: 'mouseDown' });
  }
}

function fakeCtx(wc: FakeWebContents): AppContext {
  return {
    id: 'teams',
    spec: {
      id: 'teams',
      name: 'Teams',
      domains: ['teams.microsoft.com', '*.teams.microsoft.com'],
      authDomains: ['login.microsoftonline.com'],
      permissions: ['notifications'],
      spellcheck: [],
    },
    log,
    dnd: false,
    lastActivation: 0,
    notificationCounts: { window: 0, serviceWorker: 0, suppressed: 0, throttled: 0 },
    liveWindow: () => ({ webContents: wc, isDestroyed: () => false }),
    aboutWin: null,
    session: { fetch: vi.fn() },
  } as unknown as AppContext;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-26T12:00:00Z'));
  electron.shell.openExternal.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Move the clock past the external-open rate limits so tests don't share a budget. */
function nextMinute() {
  vi.setSystemTime(Date.now() + 61_000);
}

describe('openExternal (M2)', () => {
  it('needs a recent click or key press for non-web schemes, one launch per gesture', () => {
    nextMinute();
    const wc = new FakeWebContents();
    const ctx = fakeCtx(wc);
    attachNavigation(ctx, wc as never, 'main', { loadInMain: vi.fn(), onPopup: vi.fn() });
    expect(openExternal(ctx, 'zoommtg://zoom.us/join?confno=1', 'link', { wc: wc as never })).toBe(false);
    wc.click();
    expect(openExternal(ctx, 'zoommtg://zoom.us/join?confno=1', 'link', { wc: wc as never })).toBe(true);
    expect(openExternal(ctx, 'zoommtg://zoom.us/join?confno=1', 'link', { wc: wc as never })).toBe(false);
    wc.click();
    vi.setSystemTime(Date.now() + 11_000);
    expect(openExternal(ctx, 'tel:+15550100', 'link', { wc: wc as never })).toBe(false);
    expect(electron.shell.openExternal).toHaveBeenCalledTimes(1);
  });

  it('a gesture in another window does not count', () => {
    nextMinute();
    const a = new FakeWebContents();
    const b = new FakeWebContents();
    const ctx = fakeCtx(a);
    attachNavigation(ctx, a as never, 'main', { loadInMain: vi.fn(), onPopup: vi.fn() });
    attachNavigation(ctx, b as never, 'popup', { loadInMain: vi.fn(), onPopup: vi.fn() });
    a.click();
    expect(openExternal(ctx, 'mailto:a@b.example', 'link', { wc: b as never })).toBe(false);
    expect(openExternal(ctx, 'mailto:a@b.example', 'link', { wc: a as never })).toBe(true);
  });

  it('still refuses schemes outside the allow-list, gesture or not', () => {
    nextMinute();
    const wc = new FakeWebContents();
    const ctx = fakeCtx(wc);
    attachNavigation(ctx, wc as never, 'main', { loadInMain: vi.fn(), onPopup: vi.fn() });
    wc.click();
    for (const url of ['smb://host/share', 'ssh://host', 'file:///etc/passwd', 'steam://run/1']) {
      expect(openExternal(ctx, url, 'link', { wc: wc as never }), url).toBe(false);
    }
    expect(electron.shell.openExternal).not.toHaveBeenCalled();
  });

  it('web links without a gesture are held to 2 a minute; Vitrine’s own UI needs no page gesture', () => {
    nextMinute();
    const wc = new FakeWebContents();
    const ctx = fakeCtx(wc);
    attachNavigation(ctx, wc as never, 'main', { loadInMain: vi.fn(), onPopup: vi.fn() });
    const results = [1, 2, 3].map((i) => openExternal(ctx, `https://example.com/${i}`, 'redirect', { wc: wc as never }));
    expect(results).toEqual([true, true, false]);
    expect(openExternal(ctx, 'mailto:a@b.example', 'context menu')).toBe(true); // no wc: the user's own click on Vitrine UI
  });

  it('a page navigating its main frame to a custom scheme without a click opens nothing', () => {
    nextMinute();
    const wc = new FakeWebContents();
    const ctx = fakeCtx(wc);
    attachNavigation(ctx, wc as never, 'main', { loadInMain: vi.fn(), onPopup: vi.fn() });
    const ev = { url: 'zoommtg://zoom.us/join?confno=1', isMainFrame: true, preventDefault: vi.fn() };
    for (let i = 0; i < 20; i++) wc.emit('will-navigate', ev);
    expect(ev.preventDefault).toHaveBeenCalledTimes(20);
    expect(electron.shell.openExternal).not.toHaveBeenCalled();
  });
});

describe('popups (M1)', () => {
  it('denies an about:blank popup whose referrer is a third-party frame', () => {
    const wc = new FakeWebContents();
    const ctx = fakeCtx(wc);
    attachNavigation(ctx, wc as never, 'main', { loadInMain: vi.fn(), onPopup: vi.fn() });
    expect(wc.openHandler!({ url: 'about:blank', referrer: { url: 'https://ads.example/frame' } }).action).toBe('deny');
    expect(wc.openHandler!({ url: 'about:blank', referrer: { url: 'https://teams.microsoft.com/v2/' } }).action).toBe('allow');
    expect(wc.openHandler!({ url: 'blob:https://evil.example/x', referrer: { url: '' } }).action).toBe('deny');
  });

  it('closes an about:blank popup at once unless its opener frame is on an app origin', () => {
    const wc = new FakeWebContents();
    const ctx = fakeCtx(wc);
    const onPopup = vi.fn();
    attachNavigation(ctx, wc as never, 'main', { loadInMain: vi.fn(), onPopup });
    const child = (origin: string | null) => {
      const cwc = new FakeWebContents();
      return { webContents: Object.assign(cwc, { opener: origin === null ? null : { origin } }), destroy: vi.fn() };
    };
    const evil = child('https://ads.example');
    wc.emit('did-create-window', evil, { url: 'about:blank' });
    expect(evil.destroy).toHaveBeenCalled();
    expect(onPopup).not.toHaveBeenCalled();
    const orphan = child(null);
    wc.emit('did-create-window', orphan, { url: 'about:blank' });
    expect(orphan.destroy).toHaveBeenCalled();
    const ours = child('https://teams.microsoft.com');
    wc.emit('did-create-window', ours, { url: 'about:blank' });
    expect(ours.destroy).not.toHaveBeenCalled();
    expect(onPopup).toHaveBeenCalledWith(ours);
    expect(isPopup(ours.webContents as never)).toBe(true);
    // an OAuth popup is decided by its URL, whoever opened it
    const oauth = child(null);
    wc.emit('did-create-window', oauth, { url: 'https://login.microsoftonline.com/authorize' });
    expect(oauth.destroy).not.toHaveBeenCalled();
  });
});

describe('notification bridge (M1, L3)', () => {
  function setup() {
    electron.handlers.clear();
    electron.shown.length = 0;
    const wc = new FakeWebContents();
    const ctx = fakeCtx(wc);
    const n = new Notifications(ctx, { focus: async () => undefined });
    n.install();
    const frame = { frameTreeNodeId: 1, detached: false, parent: null, origin: 'https://teams.microsoft.com', url: 'https://teams.microsoft.com/v2/' };
    const notify = (id: string, over: Partial<typeof frame> = {}) =>
      electron.handlers.get('vitrine:notify')!({ sender: wc, senderFrame: { ...frame, ...over } }, { id, title: `t${id}`, body: 'b' });
    return { wc, ctx, n, notify, frame };
  }
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  it('tells the preload the domains only for our top-level frames', () => {
    const { wc, frame } = setup();
    const ask = (sender: unknown, senderFrame: unknown) => {
      const e: { sender: unknown; senderFrame: unknown; returnValue?: unknown } = { sender, senderFrame };
      electron.handlers.get('vitrine:bridge-policy')!(e);
      return e.returnValue;
    };
    expect(ask(wc, frame)).toEqual({ domains: ['teams.microsoft.com', '*.teams.microsoft.com'], badge: null });
    expect(ask(wc, { ...frame, parent: {} })).toEqual({ domains: [], badge: null });
    expect(ask(new FakeWebContents(), frame)).toEqual({ domains: [], badge: null });
  });

  it('passes the badge element to the app frame and takes its count back from the main frame only', () => {
    const { wc, ctx, frame } = setup();
    Object.assign(ctx.spec, { badgeSelector: '[data-folder-name="inbox"]', badgeAttribute: 'title' });
    const counts: Array<number | null | undefined> = [];
    (ctx as unknown as { setElementUnread: (n: number | null | undefined) => void }).setElementUnread = (n) => counts.push(n);
    const e: { sender: unknown; senderFrame: unknown; returnValue?: unknown } = { sender: wc, senderFrame: frame };
    electron.handlers.get('vitrine:bridge-policy')!(e);
    expect(e.returnValue).toEqual({ domains: ['teams.microsoft.com', '*.teams.microsoft.com'], badge: { selector: '[data-folder-name="inbox"]', attribute: 'title' } });
    const badge = (senderFrame: unknown, text: unknown, sender: unknown = wc) => electron.handlers.get('vitrine:badge')!({ sender, senderFrame }, text);
    badge(frame, 'Inbox - 12,345 items (1,234 unread)');
    badge(frame, 'Inbox - 3 items (0 unread)');
    badge(frame, null);
    badge({ ...frame, frameTreeNodeId: 2 }, 'Inbox (9 unread)'); // a subframe
    badge({ ...frame, origin: 'https://evil.example', url: 'https://evil.example/' }, 'Inbox (9 unread)');
    badge(frame, 'Inbox (9 unread)', new FakeWebContents()); // another window
    badge(frame, 'x'.repeat(300));
    expect(counts).toEqual([1234, null, undefined]);
  });

  it('drops notifications from a top-level page that is not the app’s', async () => {
    const { notify } = setup();
    notify('a1', { origin: 'https://evil.example', url: 'https://evil.example/cb' });
    notify('a2', { origin: 'https://login.microsoftonline.com', url: 'https://login.microsoftonline.com/x' });
    await flush();
    expect(electron.shown).toEqual([]);
    notify('a3');
    await flush();
    expect(electron.shown.map((s) => s.title)).toEqual(['ta3']);
  });

  it('shows 10 per 10 s and coalesces the rest into one "+N more"', async () => {
    const { wc, notify, n } = setup();
    for (let i = 0; i < 25; i++) notify(`n${i}`);
    await flush();
    expect(electron.shown).toHaveLength(10);
    // the held-back ones that were replaced were closed for the page
    const closed = wc.sent.filter((s) => (s.msg as { type: string }).type === 'close').map((s) => (s.msg as { id: string }).id);
    expect(closed).toHaveLength(14);
    await vi.advanceTimersByTimeAsync(10_001);
    await flush();
    expect(electron.shown).toHaveLength(11);
    expect(electron.shown[10]).toEqual({ title: 'tn24', body: 'b\n(+14 more)' });
    n.dispose();
  });
});

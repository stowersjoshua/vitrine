/**
 * The preload's main-world Notification shim, run against a minimal fake window.
 * `electron` is mocked: importing the preload runs its setup against the mocks.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { on: vi.fn(), send: vi.fn(), sendSync: vi.fn(), invoke: vi.fn(() => Promise.resolve({ css: '', version: 0 })) },
  webFrame: { insertCSS: vi.fn(() => 'key'), removeInsertedCSS: vi.fn(), executeJavaScript: vi.fn(() => Promise.resolve()) },
}));
vi.mock('electron', () => electronMock);

import { SUBFRAME_ATTR as BASE_SUBFRAME_ATTR } from '../src/core/theme/base';
import { notificationShim, readBadgeText, SUBFRAME_ATTR } from '../src/preload/preload';

// Snapshot what the preload did at import, before any per-test mock reset.
const atImport = {
  invoke: electronMock.ipcRenderer.invoke.mock.calls.map((c: unknown[]) => c[0]),
  on: electronMock.ipcRenderer.on.mock.calls.map((c: unknown[]) => c[0]),
  exposed: electronMock.contextBridge.exposeInMainWorld.mock.calls.length,
  cssUpdate: electronMock.ipcRenderer.on.mock.calls.find((c: unknown[]) => c[0] === 'vitrine:css-update')?.[1] as
    | ((event: unknown, payload: unknown) => void)
    | undefined,
};

type Listener = (type: string) => void;

function fakeWindow(permission = 'granted') {
  const calls: { options: Record<string, unknown>; onEvent: Listener; id: string }[] = [];
  const closed: string[] = [];
  let focusCalls = 0;
  let n = 0;
  class ServiceWorkerRegistration {}
  const w: Record<string, unknown> = {
    EventTarget,
    Event,
    URL,
    Promise,
    location: { href: 'https://chat.example.com/app/' },
    setTimeout: (fn: () => void) => setTimeout(fn, 0),
    ServiceWorkerRegistration,
    __vitrine: {
      notify(options: Record<string, unknown>, onEvent: Listener) {
        const id = `id${++n}`;
        calls.push({ options, onEvent, id });
        return id;
      },
      closeNotification(id: string) {
        closed.push(id);
      },
      focus() {
        focusCalls++;
      },
    },
  };
  notificationShim(w, permission);
  return { w, calls, closed, focusCalls: () => focusCalls, SWR: ServiceWorkerRegistration };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('preload setup', () => {
  it('asks for the CSS and listens for updates; no bridge outside a main frame', () => {
    // Under vitest there is no window, so isMainFrame() is false and only the CSS half runs.
    expect(atImport.invoke).toEqual(['vitrine:css']);
    expect(atImport.on).toEqual(['vitrine:css-update']);
    expect(atImport.exposed).toBe(0);
  });
  it('applies the first CSS without throwing when there is no window (no ack outside a main frame)', async () => {
    // The mocked invoke resolved with { css: '', version: 0 } at import; applyCss ran on it.
    // It used to compare `window === window.top`, an unhandled ReferenceError here.
    await new Promise((r) => setTimeout(r, 0));
    const sent = electronMock.ipcRenderer.send.mock.calls.map((c: unknown[]) => c[0]);
    expect(sent).not.toContain('vitrine:css-applied');
  });
  it('acks the first CSS once, from the main frame only (window.ts shows the window on it)', () => {
    const p = process as unknown as { isMainFrame?: boolean };
    const acks = () => electronMock.ipcRenderer.send.mock.calls.filter((c: unknown[]) => c[0] === 'vitrine:css-applied');
    expect(atImport.cssUpdate).toBeTypeOf('function');
    try {
      p.isMainFrame = false;
      atImport.cssUpdate!({}, { css: 'html{}', version: 5 });
      expect(acks()).toEqual([]);
      p.isMainFrame = true;
      atImport.cssUpdate!({}, { css: 'html{}', version: 6 });
      atImport.cssUpdate!({}, { css: 'html{}', version: 7 });
      expect(acks()).toEqual([['vitrine:css-applied', 6]]);
    } finally {
      delete p.isMainFrame;
    }
  });
  it('marks sub-frames with the attribute the base CSS keys on', () => {
    expect(SUBFRAME_ATTR).toBe(BASE_SUBFRAME_ATTR);
  });
});

describe('notificationShim', () => {
  let env: ReturnType<typeof fakeWindow>;
  beforeEach(() => {
    env = fakeWindow();
  });

  it('replaces window.Notification with a compatible class', () => {
    const N = env.w.Notification as { permission: string; maxActions: number; requestPermission(cb?: (p: string) => void): Promise<string> };
    expect(typeof N).toBe('function');
    expect(N.permission).toBe('granted');
    expect(N.maxActions).toBe(0);
    return expect(N.requestPermission()).resolves.toBe('granted');
  });

  it('sends title, body, resolved icon and tag through the bridge', () => {
    const N = env.w.Notification as new (t: string, o?: object) => Record<string, unknown>;
    const n = new N('Ada', { body: 'hi', icon: '/avatar.png', tag: 'chat-1', data: { chat: 1 }, requireInteraction: true });
    expect(env.calls).toHaveLength(1);
    expect(env.calls[0]!.options).toMatchObject({
      title: 'Ada',
      body: 'hi',
      icon: 'https://chat.example.com/avatar.png',
      tag: 'chat-1',
      requireInteraction: true,
      source: 'window',
    });
    expect(n.title).toBe('Ada');
    expect(n.data).toEqual({ chat: 1 });
    expect(Object.prototype.toString.call(n)).toBe('[object Notification]');
  });

  it('delivers click to onclick and listeners, with the notification as target, then asks to focus', () => {
    const N = env.w.Notification as new (t: string) => EventTarget & { onclick: unknown };
    const n = new N('x');
    const seen: string[] = [];
    n.onclick = (ev: Event) => seen.push(`onclick:${ev.target === n}`);
    n.addEventListener('click', () => seen.push('listener'));
    env.calls[0]!.onEvent('click');
    expect(seen).toEqual(['onclick:true', 'listener']);
    expect(env.focusCalls()).toBe(1);
  });

  it('does not ask to focus when the page cancels the click', () => {
    const N = env.w.Notification as new (t: string) => EventTarget & { onclick: unknown };
    const n = new N('x');
    n.onclick = (ev: Event) => ev.preventDefault();
    env.calls[0]!.onEvent('click');
    expect(env.focusCalls()).toBe(0);
  });

  it('fires show and close once', () => {
    const N = env.w.Notification as new (t: string) => EventTarget & { onshow: unknown; onclose: unknown };
    const n = new N('x');
    let shows = 0;
    let closes = 0;
    n.onshow = () => shows++;
    n.onclose = () => closes++;
    env.calls[0]!.onEvent('show');
    env.calls[0]!.onEvent('close');
    env.calls[0]!.onEvent('close');
    expect([shows, closes]).toEqual([1, 1]);
  });

  it('close() tells the bridge and fires close', async () => {
    const N = env.w.Notification as new (t: string) => EventTarget & { close(): void; onclose: unknown };
    const n = new N('x');
    let closes = 0;
    n.onclose = () => closes++;
    n.close();
    await tick();
    env.calls[0]!.onEvent('close'); // the main process confirms; must not double-fire
    expect(env.closed).toEqual(['id1']);
    expect(closes).toBe(1);
  });

  it('reports denied permission and errors without calling the bridge', async () => {
    const denied = fakeWindow('denied');
    const N = denied.w.Notification as (new (t: string) => EventTarget & { onerror: unknown }) & { permission: string };
    expect(N.permission).toBe('denied');
    const n = new N('x');
    let errors = 0;
    n.onerror = () => errors++;
    await tick();
    expect(errors).toBe(1);
    expect(denied.calls).toHaveLength(0);
  });

  it('throws like the real constructor without a title', () => {
    const N = env.w.Notification as new (...a: unknown[]) => unknown;
    expect(() => new N()).toThrow(TypeError);
    expect(() => new N('x', 'not options')).toThrow(TypeError);
  });

  it('routes ServiceWorkerRegistration.showNotification through the bridge', async () => {
    const reg = new env.SWR() as unknown as {
      showNotification(t: string, o?: object): Promise<void>;
      getNotifications(f?: { tag?: string }): Promise<{ tag: string }[]>;
    };
    await expect(reg.showNotification('From SW', { tag: 'a' })).resolves.toBeUndefined();
    await reg.showNotification('Other', { tag: 'b' });
    expect(env.calls.map((c) => c.options.source)).toEqual(['sw', 'sw']);
    expect((await reg.getNotifications()).length).toBe(2);
    expect((await reg.getNotifications({ tag: 'a' })).map((n) => n.tag)).toEqual(['a']);
    env.calls[0]!.onEvent('close');
    expect((await reg.getNotifications()).length).toBe(1);
    // A later window notification is attributed to the window again.
    new (env.w.Notification as new (t: string) => unknown)('win');
    expect(env.calls[2]!.options.source).toBe('window');
  });

  it('is idempotent and inert without a bridge', () => {
    const before = env.w.Notification;
    notificationShim(env.w, 'granted');
    expect(env.w.Notification).toBe(before);
    const bare: Record<string, unknown> = { EventTarget, Event, URL, Promise };
    notificationShim(bare, 'granted');
    expect(bare.Notification).toBeUndefined();
  });

  it('survives stringification (it is injected as source text)', () => {
    const src = `(${notificationShim.toString()})`;
    // eslint-disable-next-line no-new-func
    const fn = new Function(`return ${src}`)() as typeof notificationShim;
    const w: Record<string, unknown> = {
      EventTarget,
      Event,
      URL,
      Promise,
      location: { href: 'https://a.example/' },
      setTimeout,
      __vitrine: { notify: () => 'x', closeNotification() {}, focus() {} },
    };
    fn(w, 'granted');
    expect(typeof w.Notification).toBe('function');
  });
});

describe('readBadgeText', () => {
  const el = (attrs: Record<string, string>, text: string) => ({ getAttribute: (n: string) => attrs[n] ?? null, textContent: text });
  const doc = (found: unknown) => ({ querySelector: () => found }) as unknown as Pick<Document, 'querySelector'>;
  it('reads the attribute, or the text, collapsed and capped', () => {
    const e = el({ title: 'Inbox - 12,345 items  (1,234 unread)' }, ' Inbox 1234 unread ');
    expect(readBadgeText(doc(e), { selector: 'x', attribute: 'title' })).toBe('Inbox - 12,345 items (1,234 unread)');
    expect(readBadgeText(doc(e), { selector: 'x' })).toBe('Inbox 1234 unread');
    expect(readBadgeText(doc(el({}, 'a'.repeat(400))), { selector: 'x' })!.length).toBe(256);
  });
  it('is null when the element is missing or the selector is invalid', () => {
    expect(readBadgeText(doc(null), { selector: 'x' })).toBeNull();
    const throwing = { querySelector: () => { throw new Error('bad selector'); } } as unknown as Pick<Document, 'querySelector'>;
    expect(readBadgeText(throwing, { selector: '[[' })).toBeNull();
    expect(readBadgeText(undefined, { selector: 'x' })).toBeNull();
  });
});

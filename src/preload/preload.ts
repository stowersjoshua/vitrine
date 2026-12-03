/**
 * Vitrine preload. Sandboxed, contextIsolation on, no Node in pages.
 *
 * Runs in **every frame** (webPreferences.nodeIntegrationInSubFrames) and again for every new
 * document, because the theme CSS has to reach iframes too (Teams renders its main view in
 * iframes; webContents.insertCSS only reaches the top document).
 *
 * Everything here must be self-contained: a sandboxed preload can `require('electron')` and
 * little else, so nothing from src/core is imported at runtime.
 *
 * 1. Theme CSS (all frames): ask main for the CSS (`vitrine:css`), insert it as a *user*
 *    stylesheet (`webFrame.insertCSS(css, { cssOrigin: 'user' })`, so its !important
 *    declarations beat the site's), and swap it on `vitrine:css-update`.
 *
 * 2. Sub-frames: mark `<html>` with `data-vitrine-subframe` (SUBFRAME_ATTR in
 *    src/core/theme/base.ts), so an iframe's root stays clear instead of painting a second
 *    glass-0 layer over the one its parent already painted.
 *
 * 3. Notifications (main frame only, and only when the top-level document is on one of the
 *    app's domains or is a vitrine: page; main sends the domain list over
 *    `vitrine:bridge-policy` and drops bridge messages from any other origin anyway): expose
 *    a minimal bridge as `window.__vitrine`
 *    ({ notify, closeNotification, focus }) and install a main-world shim (via
 *    webFrame.executeJavaScript, which page CSP and Trusted Types don't apply to) that
 *    replaces `window.Notification` and `ServiceWorkerRegistration.prototype.showNotification`
 *    so every notification goes through the main process (which can focus the window on niri
 *    and doesn't drop service-worker notifications).
 *
 * 4. Vitrine's own pages (main frame, `location.protocol === 'vitrine:'` only) also get
 *    `__vitrine.openExternal(url)`, for the offline page's "Open in browser". Main validates
 *    the sender and the URL again (navigation.ts installExternalBridge). Remote pages never
 *    get it.
 */
import { contextBridge, ipcRenderer, webFrame } from 'electron';

const CH = {
  css: 'vitrine:css',
  cssUpdate: 'vitrine:css-update',
  cssApplied: 'vitrine:css-applied',
  notify: 'vitrine:notify',
  notifyClose: 'vitrine:notify-close',
  notifyEvent: 'vitrine:notify-event',
  notifyPermission: 'vitrine:notify-permission',
  bridgePolicy: 'vitrine:bridge-policy',
  focus: 'vitrine:focus',
  openExternal: 'vitrine:open-external',
  badge: 'vitrine:badge',
} as const;

/** = SUBFRAME_ATTR in src/core/theme/base.ts (inlined: a sandboxed preload can't import it). */
export const SUBFRAME_ATTR = 'data-vitrine-subframe';

// ---------------------------------------------------------------------------------------
// Sub-frames
// ---------------------------------------------------------------------------------------

/**
 * Put SUBFRAME_ATTR on `<html>`. The preload runs before the parser has created `<html>`, and
 * document.open() or a script can replace it later, so watch the document's own children
 * (a cheap observer: it never sees anything below the root element).
 */
function markSubframe(): void {
  const mark = (): void => {
    const el = document.documentElement;
    if (el && !el.hasAttribute(SUBFRAME_ATTR)) el.setAttribute(SUBFRAME_ATTR, '');
  };
  mark();
  new MutationObserver(mark).observe(document, { childList: true });
}

// ---------------------------------------------------------------------------------------
// Theme CSS
// ---------------------------------------------------------------------------------------

let cssKey: string | null = null;
let cssVersion = -1;

function applyCss(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  const { css, version } = payload as { css?: unknown; version?: unknown };
  if (typeof css !== 'string' || typeof version !== 'number' || version <= cssVersion) return;
  cssVersion = version;
  const previous = cssKey;
  cssKey = null;
  // Insert the new sheet before removing the old one, so nothing flashes in between.
  try {
    if (css !== '') cssKey = webFrame.insertCSS(css, { cssOrigin: 'user' });
  } catch {
    /* the frame is going away */
  }
  if (previous !== null) {
    try {
      webFrame.removeInsertedCSS(previous);
    } catch {
      /* ignore */
    }
  }
  // Tell main the top frame is themed, so the window can be shown without a flash.
  // isMainFrame(), not `window === window.top`: it never throws (no window in tests).
  if (!cssAcked && isMainFrame()) {
    cssAcked = true;
    ipcRenderer.send(CH.cssApplied, version);
  }
}

let cssAcked = false;

function setupCss(): void {
  ipcRenderer.on(CH.cssUpdate, (_event, payload: unknown) => applyCss(payload));
  ipcRenderer.invoke(CH.css).then(applyCss, () => undefined);
}

// ---------------------------------------------------------------------------------------
// Notifications: the isolated-world half of the bridge
// ---------------------------------------------------------------------------------------

type NotifyEventType = 'show' | 'click' | 'close' | 'error';
const EVENT_TYPES: readonly string[] = ['show', 'click', 'close', 'error'];
const MAX_CALLBACKS = 100;
const callbacks = new Map<string, (type: NotifyEventType) => void>();
let seq = 0;

function clip(v: unknown, max: number): string | undefined {
  return typeof v === 'string' ? v.slice(0, max) : undefined;
}

const bridge = {
  /** Show a notification. Returns its id, or null when the options are unusable. */
  notify(options: unknown, onEvent: unknown): string | null {
    if (!options || typeof options !== 'object') return null;
    const o = options as Record<string, unknown>;
    if (typeof o.title !== 'string') return null;
    const id = `n${Date.now().toString(36)}${(seq++).toString(36)}`;
    const payload = {
      id,
      title: o.title.slice(0, 200),
      body: clip(o.body, 1000) ?? '',
      icon: clip(o.icon, 1024 * 1024),
      tag: clip(o.tag, 128),
      silent: o.silent === true,
      requireInteraction: o.requireInteraction === true,
      source: o.source === 'sw' ? 'sw' : 'window',
    };
    if (typeof onEvent === 'function') {
      callbacks.set(id, onEvent as (type: NotifyEventType) => void);
      while (callbacks.size > MAX_CALLBACKS) {
        const oldest = callbacks.keys().next().value;
        if (oldest === undefined) break;
        callbacks.delete(oldest);
      }
    }
    ipcRenderer.send(CH.notify, payload);
    return id;
  },
  closeNotification(id: unknown): void {
    if (typeof id === 'string' && id.length <= 64) ipcRenderer.send(CH.notifyClose, id);
  },
  /** Ask main to raise the window; main only honours it right after a notification click. */
  focus(): void {
    ipcRenderer.send(CH.focus);
  },
};

/**
 * Does `host` match a domain pattern? The same rules as hostMatches() in src/core/links.ts
 * (inlined: a sandboxed preload can't import it): "example.com" exactly, "*.example.com" any
 * subdomain, ".example.com" both; case-insensitive, trailing dots ignored.
 */
export function hostMatchesPattern(host: string, pattern: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\.+$/, '');
  const h = norm(host);
  const p = norm(pattern);
  if (h === '' || p === '') return false;
  if (p.startsWith('*.')) {
    const suffix = p.slice(1);
    return suffix.length > 1 && h.length > suffix.length && h.endsWith(suffix);
  }
  if (p.startsWith('.')) {
    const base = p.slice(1);
    return base !== '' && (h === base || h.endsWith(p));
  }
  return h === p;
}

/**
 * May this top-level document get the bridge? Vitrine's own pages, and http(s) pages on one
 * of the app's domains. Not identity providers, not pages a sign-in flow was redirected to,
 * not about:blank, data: or blob: documents.
 */
export function bridgeAllowedFor(loc: { protocol?: string; hostname?: string } | undefined, domains: readonly string[]): boolean {
  if (!loc) return false;
  if (loc.protocol === 'vitrine:') return true;
  if (loc.protocol !== 'https:' && loc.protocol !== 'http:') return false;
  const host = loc.hostname ?? '';
  return domains.some((d) => typeof d === 'string' && hostMatchesPattern(host, d));
}

interface BadgeSource {
  selector: string;
  attribute?: string;
}

interface BridgePolicy {
  domains: string[];
  badge: BadgeSource | null;
}

let policyCache: BridgePolicy | null = null;

/** The app's domains and unread-count element, from main (nothing on any failure: no bridge). */
function bridgePolicy(): BridgePolicy {
  if (policyCache) return policyCache;
  let out: BridgePolicy = { domains: [], badge: null };
  try {
    const r = ipcRenderer.sendSync(CH.bridgePolicy) as { domains?: unknown; badge?: unknown } | null;
    const domains = r && Array.isArray(r.domains) ? r.domains.filter((d): d is string => typeof d === 'string') : [];
    const b = r && r.badge && typeof r.badge === 'object' ? (r.badge as { selector?: unknown; attribute?: unknown }) : null;
    const badge =
      b && typeof b.selector === 'string' && b.selector !== ''
        ? typeof b.attribute === 'string' && b.attribute !== ''
          ? { selector: b.selector, attribute: b.attribute }
          : { selector: b.selector }
        : null;
    out = { domains, badge };
  } catch {
    /* no bridge */
  }
  policyCache = out;
  return out;
}

function bridgeDomains(): string[] {
  return bridgePolicy().domains;
}

/**
 * The unread text of the app's badge element: its `attribute` (or its text), trimmed and
 * capped, or null when the element is not on the page. Exported for tests.
 */
export function readBadgeText(doc: Pick<Document, 'querySelector'> | undefined, source: BadgeSource): string | null {
  if (!doc) return null;
  let el: Element | null = null;
  try {
    el = doc.querySelector(source.selector);
  } catch {
    return null; // an invalid selector
  }
  if (!el) return null;
  const raw = source.attribute ? el.getAttribute(source.attribute) : el.textContent;
  return (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 256);
}

/**
 * Report the badge element's text to main whenever it changes (checked at most once a second,
 * after DOM changes, and every 30 s). Only the app's own top-level pages run this.
 */
function setupBadgeWatch(source: BadgeSource): void {
  let last: string | null | undefined;
  let pending = false;
  const check = () => {
    pending = false;
    const text = readBadgeText(document, source);
    if (text === last) return;
    last = text;
    ipcRenderer.send(CH.badge, text);
  };
  const schedule = () => {
    if (pending) return;
    pending = true;
    setTimeout(check, 1000);
  };
  const start = () => {
    check();
    new MutationObserver(schedule).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    setInterval(check, 30_000);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}

function setupBadge(): void {
  if (typeof document === 'undefined' || isVitrinePage()) return;
  const { badge, domains } = bridgePolicy();
  if (!badge) return;
  let loc: { protocol?: string; hostname?: string } | undefined;
  try {
    loc = { protocol: globalThis.location.protocol, hostname: globalThis.location.hostname };
  } catch {
    return;
  }
  if (!bridgeAllowedFor(loc, domains)) return;
  setupBadgeWatch(badge);
}

function isVitrinePage(): boolean {
  try {
    return globalThis.location?.protocol === 'vitrine:';
  } catch {
    return false;
  }
}

/** Only on vitrine: pages. Main checks the sender and isSafeExternal() again. */
function openExternal(url: unknown): void {
  if (typeof url === 'string' && url.length <= 8192) ipcRenderer.send(CH.openExternal, url);
}

function notificationPermission(): 'granted' | 'denied' {
  // Set by main via webPreferences.additionalArguments, so no round trip is needed.
  const argv: readonly string[] = Array.isArray(process.argv) ? process.argv : [];
  const arg = argv.find((a) => typeof a === 'string' && a.startsWith('--vitrine-notifications='));
  if (arg) return arg.endsWith('=granted') ? 'granted' : 'denied';
  try {
    return ipcRenderer.sendSync(CH.notifyPermission) === 'granted' ? 'granted' : 'denied';
  } catch {
    return 'denied';
  }
}

function setupNotifications(): void {
  // Only the app's own pages get the bridge and the shim. Anything else (an identity
  // provider, a page reached through a sign-in redirect) keeps Chromium's own Notification,
  // which the session's permission handler denies for origins that aren't the app's.
  if (!isVitrinePage()) {
    let loc: { protocol?: string; hostname?: string } | undefined;
    try {
      loc = globalThis.location ? { protocol: globalThis.location.protocol, hostname: globalThis.location.hostname } : undefined;
    } catch {
      loc = undefined;
    }
    if (!loc || (loc.protocol !== 'https:' && loc.protocol !== 'http:') || !bridgeAllowedFor(loc, bridgeDomains())) return;
  }
  ipcRenderer.on(CH.notifyEvent, (_event, msg: unknown) => {
    if (!msg || typeof msg !== 'object') return;
    const { id, type } = msg as { id?: unknown; type?: unknown };
    if (typeof id !== 'string' || typeof type !== 'string' || !EVENT_TYPES.includes(type)) return;
    const cb = callbacks.get(id);
    if (!cb) return;
    if (type === 'close' || type === 'error') callbacks.delete(id);
    try {
      cb(type as NotifyEventType);
    } catch {
      /* page code threw; the shim reports its own errors */
    }
  });
  contextBridge.exposeInMainWorld('__vitrine', isVitrinePage() ? { ...bridge, openExternal } : bridge);
  const permission = notificationPermission();
  const source = `(${notificationShim.toString()})(window, ${JSON.stringify(permission)});`;
  webFrame.executeJavaScript(source).catch(() => undefined);
}

// ---------------------------------------------------------------------------------------
// Notifications: the main-world shim (stringified; must not reference anything outside itself)
// ---------------------------------------------------------------------------------------

/**
 * Replace `window.Notification` and the ServiceWorkerRegistration notification methods with
 * versions that go through `window.__vitrine`. Exported for tests; at runtime it is injected
 * as source text into the page's main world, so it must be fully self-contained.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function notificationShim(w: any, permission: string): void {
  'use strict';
  if (!w || w.__vitrineNotificationShim) return;
  const bridge = w.__vitrine;
  if (!bridge || typeof bridge.notify !== 'function') return;
  try {
    Object.defineProperty(w, '__vitrineNotificationShim', { value: true });
  } catch {
    return;
  }
  const perm: 'granted' | 'denied' = permission === 'granted' ? 'granted' : 'denied';
  const BaseTarget = w.EventTarget;
  const Ev = w.Event;
  const P = w.Promise;
  const addListener = BaseTarget.prototype.addEventListener;
  let nextSource: 'window' | 'sw' = 'window';

  const toUrl = (u: unknown): string => {
    if (typeof u !== 'string' || u === '') return '';
    try {
      return new w.URL(u, w.location.href).href;
    } catch {
      return '';
    }
  };
  const later = (fn: () => void) => {
    try {
      w.setTimeout(fn, 0);
    } catch {
      /* no timers: drop */
    }
  };

  interface Fields {
    title: string;
    body: string;
    tag: string;
    icon: string;
    image: string;
    badge: string;
    dir: string;
    lang: string;
    data: unknown;
    silent: boolean | null;
    requireInteraction: boolean;
    renotify: boolean;
    timestamp: number;
  }

  class Notification extends BaseTarget {
    #f: Fields;
    #id: string | null = null;
    #closed = false;
    #handlers: Record<string, ((ev: unknown) => unknown) | null> = { click: null, close: null, show: null, error: null };
    #wired = new Set<string>();

    constructor(title: unknown, options?: unknown) {
      super();
      if (arguments.length < 1) {
        throw new TypeError("Failed to construct 'Notification': 1 argument required, but only 0 present.");
      }
      if (options !== undefined && options !== null && typeof options !== 'object') {
        throw new TypeError("Failed to construct 'Notification': The provided value is not of type 'NotificationOptions'.");
      }
      const o = (options ?? {}) as Record<string, unknown>;
      this.#f = {
        title: String(title),
        body: o.body == null ? '' : String(o.body),
        tag: o.tag == null ? '' : String(o.tag),
        icon: toUrl(o.icon),
        image: toUrl(o.image),
        badge: toUrl(o.badge),
        dir: typeof o.dir === 'string' ? o.dir : 'auto',
        lang: typeof o.lang === 'string' ? o.lang : '',
        data: o.data === undefined ? null : o.data,
        silent: o.silent == null ? null : Boolean(o.silent),
        requireInteraction: Boolean(o.requireInteraction),
        renotify: Boolean(o.renotify),
        timestamp: typeof o.timestamp === 'number' ? o.timestamp : Date.now(),
      };
      const source = nextSource;
      if (perm !== 'granted') {
        later(() => this.#fire('error'));
        return;
      }
      let id: unknown = null;
      try {
        id = bridge.notify(
          {
            title: this.#f.title,
            body: this.#f.body,
            icon: this.#f.icon,
            tag: this.#f.tag,
            silent: this.#f.silent === true,
            requireInteraction: this.#f.requireInteraction,
            source,
          },
          (type: string) => this.#fire(type),
        );
      } catch {
        id = null;
      }
      if (typeof id === 'string') this.#id = id;
      else later(() => this.#fire('error'));
    }

    #fire(type: string): void {
      if (type === 'close' || type === 'error') {
        if (this.#closed) return;
        this.#closed = true;
      }
      const ev = new Ev(type, { cancelable: type === 'click' });
      this.dispatchEvent(ev);
      if (type === 'click' && !ev.defaultPrevented) {
        // Notifications spec: an uncancelled click brings the page into focus.
        try {
          bridge.focus();
        } catch {
          /* ignore */
        }
      }
    }

    #setHandler(type: string, fn: unknown): void {
      this.#handlers[type] = typeof fn === 'function' ? (fn as (ev: unknown) => unknown) : null;
      if (this.#wired.has(type)) return;
      this.#wired.add(type);
      addListener.call(this, type, (ev: { preventDefault(): void }) => {
        const h = this.#handlers[type];
        if (h && h.call(this, ev) === false) ev.preventDefault();
      });
    }

    close(): void {
      if (this.#closed) return;
      if (this.#id !== null) {
        try {
          bridge.closeNotification(this.#id);
        } catch {
          /* ignore */
        }
      }
      later(() => this.#fire('close'));
    }

    get title() { return this.#f.title; }
    get body() { return this.#f.body; }
    get tag() { return this.#f.tag; }
    get icon() { return this.#f.icon; }
    get image() { return this.#f.image; }
    get badge() { return this.#f.badge; }
    get dir() { return this.#f.dir; }
    get lang() { return this.#f.lang; }
    get data() { return this.#f.data; }
    get silent() { return this.#f.silent; }
    get requireInteraction() { return this.#f.requireInteraction; }
    get renotify() { return this.#f.renotify; }
    get timestamp() { return this.#f.timestamp; }
    get actions() { return []; }
    get vibrate() { return []; }
    get onclick() { return this.#handlers.click; }
    set onclick(fn: unknown) { this.#setHandler('click', fn); }
    get onclose() { return this.#handlers.close; }
    set onclose(fn: unknown) { this.#setHandler('close', fn); }
    get onshow() { return this.#handlers.show; }
    set onshow(fn: unknown) { this.#setHandler('show', fn); }
    get onerror() { return this.#handlers.error; }
    set onerror(fn: unknown) { this.#setHandler('error', fn); }

    static get permission(): string {
      return perm;
    }
    static get maxActions(): number {
      return 0;
    }
    static requestPermission(callback?: unknown): Promise<string> {
      const p = P.resolve(perm);
      if (typeof callback === 'function') p.then(callback);
      return p;
    }
  }
  try {
    Object.defineProperty(Notification.prototype, Symbol.toStringTag, { value: 'Notification', configurable: true });
  } catch {
    /* ignore */
  }
  Object.defineProperty(w, 'Notification', { value: Notification, writable: true, configurable: true, enumerable: false });

  // Service-worker notifications: Electron silently drops them (electron#13041), so show them
  // as ordinary notifications. Their clicks can't reach the worker's notificationclick
  // handler; main still focuses the window.
  const SWR = w.ServiceWorkerRegistration;
  if (SWR && SWR.prototype) {
    const shown = new Set<Notification>();
    const showNotification = function showNotification(title: unknown, options?: unknown): Promise<void> {
      if (perm !== 'granted') {
        return P.reject(new TypeError('No notification permission has been granted for this origin.'));
      }
      let n: Notification;
      nextSource = 'sw';
      try {
        n = new Notification(title, options);
      } catch (err) {
        return P.reject(err);
      } finally {
        nextSource = 'window';
      }
      shown.add(n);
      const forget = () => shown.delete(n);
      n.addEventListener('close', forget);
      n.addEventListener('error', forget);
      return P.resolve();
    };
    const getNotifications = function getNotifications(filter?: { tag?: unknown }): Promise<Notification[]> {
      const tag = filter && filter.tag != null ? String(filter.tag) : '';
      return P.resolve(Array.from(shown).filter((n) => tag === '' || n.tag === tag));
    };
    for (const [name, fn] of [
      ['showNotification', showNotification],
      ['getNotifications', getNotifications],
    ] as const) {
      try {
        Object.defineProperty(SWR.prototype, name, { value: fn, writable: true, configurable: true, enumerable: true });
      } catch {
        /* ignore */
      }
    }
  }
}

// ---------------------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------------------

function isMainFrame(): boolean {
  const p = process as unknown as { isMainFrame?: unknown };
  if (typeof p.isMainFrame === 'boolean') return p.isMainFrame;
  try {
    return window.top === window;
  } catch {
    return false; // cross-origin top, or no window at all (tests)
  }
}

const mainFrame = isMainFrame();
try {
  setupCss();
} catch {
  /* never break the page */
}
try {
  if (mainFrame) setupNotifications();
  else if (typeof document !== 'undefined') markSubframe();
} catch {
  /* never break the page */
}
try {
  if (mainFrame) setupBadge();
} catch {
  /* never break the page */
}

/**
 * Navigation and permission policy on top of core/links.ts decideLink(), with the things a
 * window needs that a single URL can't tell:
 *
 * 1. **Vitrine's own pages.** decideLink() blocks `vitrine:` for every app except the Theme
 *    Lab, which keeps remote pages away from them. The offline and About pages
 *    (`vitrine://app/…`) are loaded by the main process with loadURL (no will-navigate), and
 *    may link among themselves; anything else stays blocked.
 *
 * 2. **Federated sign-in.** An app's sign-in can bounce through hosts nobody listed: a
 *    company ADFS or PingFederate behind login.microsoftonline.com, for example. Once a window
 *    is on an identity-provider page (auth-domains, COMMON_AUTH_DOMAINS or a tenant host),
 *    https navigations and redirects stay in the window until it lands back on one of the
 *    app's own domains. Without this, a federated tenant's login would be thrown out to the
 *    browser. Because an IdP will also redirect to whatever `redirect_uri` an OAuth client
 *    registered (including an attacker's), the leniency is bounded: it ends on the app's
 *    domains, after {@link AUTH_FLOW_LIMITS}.maxOffListPages pages on unlisted hosts, or
 *    {@link AUTH_FLOW_LIMITS}.ttlMs after the flow began or the user last clicked or typed in
 *    the window, whichever is later (so a sign-in page left open overnight still works once
 *    you use it, but one nobody touches can't keep the leniency alive). Pages reached this way
 *    are not app origins: they get no bridge and no permissions.
 *
 * 3. **Permissions.** {@link decidePermission}: only the app's own origins, only in the main
 *    window (popups on the app's origins get a few harmless ones), never identity providers.
 *
 * 4. **External launches.** {@link externalLaunchPolicy}: non-web schemes need a recent user
 *    gesture; everything shares one rate limit.
 *
 * Pure (no electron), unit-tested in test/main-navpolicy.test.ts.
 */
import type { LinkDecision } from '../core/types';
import { decideLink, hostMatchesAny, isAppOrigin, isAuthHost, LAB_APP_ID, VITRINE_SCHEME, type LinkKind, type LinkPolicyApp } from '../core/links';

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isHttp(u: URL): boolean {
  return u.protocol === 'http:' || u.protocol === 'https:';
}

export interface NavigationInput {
  url: string;
  kind: LinkKind;
  app: LinkPolicyApp;
  /** URL of the document doing the navigating (the window's current main-frame URL). */
  currentUrl: string;
  /** Whether the window is inside a sign-in flow ({@link AuthFlowTracker.active}). */
  inAuthFlow: boolean;
}

export function decideNavigation(input: NavigationInput): LinkDecision {
  const u = parse(input.url);
  if (!u) return 'block';
  if (u.protocol === VITRINE_SCHEME && input.app.id !== LAB_APP_ID) {
    const fromVitrine = input.currentUrl.toLowerCase().startsWith(VITRINE_SCHEME);
    return fromVitrine && input.kind === 'navigate' && u.hostname === 'app' ? 'internal' : 'block';
  }
  const d = decideLink(u, input.app, input.kind);
  if (d === 'external' && input.kind === 'navigate' && input.inAuthFlow && u.protocol === 'https:') return 'internal';
  return d;
}

/** Bounds on the federated sign-in leniency. */
export const AUTH_FLOW_LIMITS = Object.freeze({
  /** Pages on hosts that are neither the app's nor an identity provider, per flow. */
  maxOffListPages: 6,
  /**
   * A flow lapses this long after it began, or after the last click, key press or tap in the
   * window if that came later. Input revives a lapsed flow (within the page budget); a known
   * identity provider reached after a lapse begins a new flow.
   */
  ttlMs: 10 * 60_000,
});

export interface AuthFlowOptions {
  maxOffListPages?: number;
  ttlMs?: number;
  now?: () => number;
}

/**
 * Tracks whether a window is in a sign-in flow. Feed it main-frame events:
 * `start` (did-start-navigation, cross-document), `redirect` (will-redirect, after allowing
 * it) and `commit` (did-navigate), and `touch` on user input (a click, key press or tap).
 */
export class AuthFlowTracker {
  /** The committed main-frame document is part of a sign-in flow (an IdP, or a host reached from one). */
  private onIdp = false;
  /** The navigation in progress started on, or redirected through, an identity provider. */
  private chain = false;
  /** When the current flow began (0: no flow). */
  private startedAt = 0;
  /** Last click, key press or tap in the window (0: none). */
  private lastInput = 0;
  /** Pages committed on unlisted hosts during this flow. */
  private offList = 0;
  private readonly maxOffList: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(
    private readonly app: () => LinkPolicyApp,
    opts: AuthFlowOptions = {},
  ) {
    this.maxOffList = opts.maxOffListPages ?? AUTH_FLOW_LIMITS.maxOffListPages;
    this.ttlMs = opts.ttlMs ?? AUTH_FLOW_LIMITS.ttlMs;
    this.now = opts.now ?? (() => Date.now());
  }

  /** In a flow, and the flow is still within its time and page budget. */
  get active(): boolean {
    if (!(this.onIdp || this.chain)) return false;
    if (this.lapsed()) return false;
    return this.offList < this.maxOffList;
  }

  /**
   * The user clicked, typed or tapped in the window. A sign-in page in use doesn't time out:
   * the clock restarts (the page budget doesn't). Only real input reaches this, never the page.
   */
  touch(): void {
    this.lastInput = this.now();
  }

  /** More than ttlMs since the flow began, and since the last input. */
  private lapsed(): boolean {
    return this.startedAt !== 0 && this.now() - Math.max(this.startedAt, this.lastInput) > this.ttlMs;
  }

  private end(): void {
    this.onIdp = false;
    this.chain = false;
    this.startedAt = 0;
    this.offList = 0;
  }

  /** On a known identity provider: continue the flow, or begin a new one if there is none or it lapsed. */
  private enter(): void {
    if (this.startedAt === 0 || this.lapsed()) {
      this.startedAt = this.now();
      this.offList = 0;
    }
  }

  private isIdp(url: string): boolean {
    const u = parse(url);
    return !!u && isHttp(u) && isAuthHost(u.hostname, this.app());
  }

  start(url: string): void {
    const idp = this.isIdp(url);
    this.chain = this.onIdp || idp;
    if (idp) this.enter();
  }

  redirect(url: string): void {
    if (this.isIdp(url)) {
      this.chain = true;
      this.enter();
    }
  }

  commit(url: string): void {
    const wasInFlow = this.onIdp || this.chain;
    this.chain = false;
    const u = parse(url);
    if (!u || !isHttp(u)) return; // vitrine:, about:, data: pages keep the current state
    if (hostMatchesAny(u.hostname, this.app().domains)) {
      this.end();
    } else if (isAuthHost(u.hostname, this.app())) {
      this.onIdp = true;
      this.enter();
    } else if (wasInFlow) {
      // Reached only through the sign-in leniency (a federated IdP): still in the flow, but
      // it counts against the flow's budget.
      this.onIdp = true;
      this.offList++;
    }
  }
}

// ---------------------------------------------------------------------------------------
// Popups whose content takes the opener's origin
// ---------------------------------------------------------------------------------------

/**
 * An about:blank (or blob:) popup runs with its opener's origin. Keep it only when the
 * opener frame is on one of the app's origins; a third-party iframe must not be able to
 * promote itself to a top-level app window. `openerOrigin` is WebFrameMain.origin of the
 * opener (undefined when there is no opener, e.g. `noopener`).
 */
export function popupOpenerAllowed(url: string, openerOrigin: string | undefined, app: LinkPolicyApp): boolean {
  const u = parse(url === '' ? 'about:blank' : url);
  if (!u) return false;
  if (u.protocol !== 'about:' && u.protocol !== 'blob:') return true; // decided by its URL
  return isAppOrigin(openerOrigin, app);
}

// ---------------------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------------------

/** Where a permission request comes from. */
export type PermissionWindow = 'main' | 'popup' | 'worker' | 'other';

export interface PermissionQuery {
  permission: string;
  app: LinkPolicyApp & { permissions: readonly string[] };
  /** Which of our windows asked: the main window, a popup, a worker (no web contents), anything else. */
  window: PermissionWindow;
  /** Origin (or URL) of the requesting document or worker. */
  requestingOrigin: string | undefined;
  /** Origin of the requesting window's top-level document (undefined for workers). */
  topOrigin: string | undefined;
  /** The request comes from the window's top-level frame. */
  isMainFrame: boolean;
}

/**
 * Permissions a cross-origin iframe inside the app may use when the app page delegated them
 * (`<iframe allow="fullscreen; clipboard-write">`, which Chromium enforces before asking):
 * an embedded video going full screen, a widget's copy button.
 */
const DELEGABLE = new Set(['fullscreen', 'clipboard-sanitized-write']);

/** Permissions a pop-out window on the app's own origin may use. Calls stay in the main window. */
const POPUP_OK = new Set(['fullscreen', 'clipboard-sanitized-write']);

/**
 * Grant `permission`? Only if the app lists it, and:
 *  - the main window: the requesting document is on an app origin (https, or the Lab's
 *    vitrine:), and so is the window's top-level document; cross-origin iframes inside the
 *    app get only {@link DELEGABLE} ones;
 *  - a popup on an app origin: only {@link POPUP_OK};
 *  - a worker (no web contents): an app origin;
 *  - anything else (About window, unknown web contents): nothing.
 * Identity providers, pages reached through the sign-in leniency, `about:blank`/`data:`
 * documents not on an app origin, and every other origin get nothing.
 *
 * `openExternal` is never granted here: Vitrine opens those links itself (navigation.ts).
 */
export function decidePermission(q: PermissionQuery): boolean {
  if (q.permission === 'openExternal') return false;
  if (!q.app.permissions.includes(q.permission)) return false;
  const app = q.app;
  const appOrigin = (o: string | undefined) => isAppOrigin(o, app, { allowHttp: false }) || isLoopbackHttpApp(o, app);
  switch (q.window) {
    case 'worker':
      return appOrigin(q.requestingOrigin);
    case 'main':
      if (!appOrigin(q.topOrigin)) return false;
      if (appOrigin(q.requestingOrigin)) return true;
      return !q.isMainFrame && DELEGABLE.has(q.permission);
    case 'popup':
      return POPUP_OK.has(q.permission) && appOrigin(q.topOrigin) && appOrigin(q.requestingOrigin);
    default:
      return false;
  }
}

/** http://localhost and friends are secure contexts; a local dev app on them may ask. */
function isLoopbackHttpApp(origin: string | undefined, app: LinkPolicyApp): boolean {
  const u = origin ? parse(origin) : null;
  if (!u || u.protocol !== 'http:') return false;
  const h = u.hostname.toLowerCase();
  const loopback = h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(h);
  return loopback && hostMatchesAny(h, app.domains);
}

/**
 * The origin a permission request really comes from. Electron gives media requests a
 * `securityOrigin`; other requests only the frame's last URL, which is `about:blank`,
 * `about:srcdoc` (or empty) for documents that inherit their creator's origin. For the
 * top-level frame that origin is the window's own (`topOrigin`, from WebFrameMain.origin).
 * For an inheriting iframe, `frameOrigins` are the WebFrameMain.origin values of the window's
 * frames showing that URL: if they all agree, that is the origin; otherwise it is unknown and
 * the request is treated as coming from a stranger.
 */
export function requestOrigin(
  details: { securityOrigin?: string | undefined; requestingUrl?: string | undefined; isMainFrame?: boolean },
  topOrigin: string | undefined,
  frameOrigins: readonly string[] = [],
): string | undefined {
  if (details.securityOrigin && details.securityOrigin !== 'null') return details.securityOrigin;
  const url = details.requestingUrl ?? '';
  const u = url === '' ? null : parse(url);
  if (!u || u.protocol === 'about:' || u.protocol === 'data:') {
    if (details.isMainFrame) return topOrigin;
    const distinct = [...new Set(frameOrigins)];
    return distinct.length === 1 && distinct[0] !== 'null' ? distinct[0] : undefined;
  }
  if (u.protocol === VITRINE_SCHEME) return `${VITRINE_SCHEME}//${u.host}`;
  return u.origin === 'null' ? undefined : u.origin;
}

// ---------------------------------------------------------------------------------------
// User activation and external launches
// ---------------------------------------------------------------------------------------

/** A launch of a non-web scheme needs a user gesture this recent (Chrome's is 5 s). */
export const ACTIVATION_WINDOW_MS = 10_000;

/** A popup younger than this, never clicked or typed in, is a hand-off page (see below). */
export const HANDOFF_POPUP_MS = 20_000;

export interface HandoffQuery {
  role: 'main' | 'popup' | 'aux';
  /** The page the popup is showing (it stays there: the external navigation was cancelled). */
  currentUrl: string;
  /** Has the user clicked, typed or tapped in this popup since it opened? */
  touched: boolean;
  /** How long ago the popup opened. */
  ageMs: number;
}

/**
 * After a popup's navigation was handed to the browser, should the popup close? Yes when it
 * never showed anything (the `w = open(''); w.location = url` pattern), or when it is a hand-off
 * page: young and never touched, so the page sent itself on rather than the user following a
 * link (Teams' "Verifying link" safe-links page does this about a second after opening). A link
 * the user clicks inside a popup, or anything an older popup does (sign-in windows, pop-out
 * chats), leaves it open.
 */
export function closeAfterHandoff(q: HandoffQuery): boolean {
  if (q.role === 'main') return false;
  if (q.currentUrl === '' || q.currentUrl === 'about:blank') return true;
  return q.role === 'popup' && !q.touched && q.ageMs < HANDOFF_POPUP_MS;
}

/**
 * Recent user input per window (mouse down, key down, touch, tap), as seen by the main
 * process before the page gets it. A page can't fake one.
 */
export class ActivationTracker<K> {
  private readonly last = new Map<K, number>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  note(key: K): void {
    this.last.set(key, this.now());
  }

  forget(key: K): void {
    this.last.delete(key);
  }

  /** Was there user input in the last `windowMs`? */
  recent(key: K, windowMs = ACTIVATION_WINDOW_MS): boolean {
    const t = this.last.get(key);
    return t !== undefined && this.now() - t <= windowMs;
  }

  /** Like {@link recent}, and uses the activation up: one gesture, one launch. */
  consume(key: K, windowMs = ACTIVATION_WINDOW_MS): boolean {
    if (!this.recent(key, windowMs)) return false;
    this.last.delete(key);
    return true;
  }
}

/** Input event types that count as a user activation (Electron `input-event` types). */
export const ACTIVATING_INPUT = new Set(['mouseDown', 'rawKeyDown', 'keyDown', 'touchStart', 'gestureTap', 'pointerDown']);

/** Does opening this URL externally need a user gesture? Everything but http(s) does. */
export function launchNeedsGesture(url: string): boolean {
  const u = parse(url);
  return !u || !isHttp(u);
}

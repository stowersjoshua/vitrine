/**
 * Real sign-in flows replayed through Vitrine's navigation and permission policy: the URL
 * sequences a browser goes through when you sign in to Outlook, Teams, Google Messages, Gmail
 * and Google Calendar, with the federated (ADFS, Okta, Duo), personal-account, MFA
 * registration, password-reset, popup and iframe variants.
 *
 * Nothing is re-implemented here: each flow drives attachNavigation() (src/main/navigation.ts)
 * on a fake webContents that emits Electron 45's events in their documented order
 * (did-start-navigation → will-navigate, for page-initiated main-frame navigations only →
 * will-redirect… → did-navigate), so decideLink, decideNavigation and AuthFlowTracker run
 * exactly as in the app. Permissions go through configurePermissions() (src/main/session.ts)
 * and installScreenShare() on a fake session, and the notification bridge through
 * bridgeAllowedFor() / bridgeOriginAllowed().
 *
 * At every main-window commit the replay also checks the security invariant: the page gets
 * permissions and the bridge exactly when it is on one of the app's own domains, never on a
 * sign-in page or a page the sign-in leniency let in.
 *
 * URL shapes come from the live services where they can be fetched signed out (the 302 chains
 * of outlook.office.com → outlook.cloud.microsoft, mail.google.com, calendar.google.com,
 * accounts.google.com/ServiceLogin, aka.ms/mfasetup, account.activedirectory.windowsazure.com,
 * microsoft.com/devicelogin; the Messages sign-in link; the MSAL settings in the OWA and Teams
 * bundles) and from Microsoft's published identity endpoints; tokens are shortened.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => {
  class FakeNotification {
    static isSupported() {
      return true;
    }
    on() {
      return this;
    }
    show() {}
    close() {}
  }
  return {
    shell: { openExternal: vi.fn((_url: string) => Promise.resolve()) },
    ipcMain: { on: vi.fn() },
    ipcRenderer: { on: vi.fn(), send: vi.fn(), sendSync: vi.fn(() => null), invoke: vi.fn(() => new Promise(() => undefined)) },
    contextBridge: { exposeInMainWorld: vi.fn() },
    webFrame: { insertCSS: vi.fn() },
    app: { getPath: vi.fn(() => '') },
    BrowserWindow: { fromWebContents: vi.fn(() => null) },
    webContents: { fromFrame: vi.fn() },
    desktopCapturer: { getSources: vi.fn(() => Promise.resolve([{ id: 'screen:0:0', name: 'Entire screen' }])) },
    protocol: { registerSchemesAsPrivileged: vi.fn() },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createFromBuffer: () => ({ isEmpty: () => true }) },
    Notification: FakeNotification,
  };
});
vi.mock('electron', () => electron);

import { decideLink, GOOGLE_COUNTRY_DOMAINS, isAppOrigin, isAuthHost } from '../src/core/links';
import type { AppContext } from '../src/main/context';
import { attachNavigation, isPopup, type WindowRole } from '../src/main/navigation';
import { AUTH_FLOW_LIMITS } from '../src/main/navpolicy';
import { bridgeOriginAllowed } from '../src/main/notifications';
import { installScreenShare } from '../src/main/screenshare';
import { configurePermissions } from '../src/main/session';
import { bridgeAllowedFor } from '../src/preload/preload';
import { getPreset } from '../src/presets';

// ---------------------------------------------------------------------------------------
// A fake app: context, session, windows that emit Electron's navigation events
// ---------------------------------------------------------------------------------------

const logLines: string[] = [];
const say =
  (level: string) =>
  (...args: unknown[]) =>
    void logLines.push(`${level}: ${args.map(String).join(' ')}`);
const log = {
  debug: say('debug'),
  info: say('info'),
  warn: say('warn'),
  error: say('error'),
  once: (_key: string, level: string, msg: string) => void logLines.push(`${level}: ${msg}`),
  file: undefined,
  debugEnabled: false,
};

type RequestHandler = (wc: unknown, permission: string, callback: (ok: boolean) => void, details: Record<string, unknown>) => void;
type CheckHandler = (wc: unknown, permission: string, requestingOrigin: string, details: Record<string, unknown>) => boolean;
type DisplayHandler = (request: Record<string, unknown>, callback: (streams: unknown) => void) => void;

class FakeSession {
  request: RequestHandler | null = null;
  check: CheckHandler | null = null;
  display: DisplayHandler | null = null;
  setPermissionRequestHandler(fn: RequestHandler) {
    this.request = fn;
  }
  setPermissionCheckHandler(fn: CheckHandler) {
    this.check = fn;
  }
  setDisplayMediaRequestHandler(fn: DisplayHandler) {
    this.display = fn;
  }
}

interface FakeFrame {
  frameTreeNodeId: number;
  url: string;
  origin: string;
  detached: boolean;
  parent: FakeFrame | null;
  top: FakeFrame | null;
  readonly framesInSubtree: FakeFrame[];
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'null';
  }
}

let nextId = 1;
class FakeWebContents extends EventEmitter {
  readonly id = nextId++;
  url = '';
  opener: { origin: string } | null = null;
  openHandler: ((d: Record<string, unknown>) => { action: string }) | null = null;
  readonly subframes: FakeFrame[] = [];
  readonly mainFrame: FakeFrame;
  constructor() {
    super();
    const subframes = this.subframes;
    const main: FakeFrame = {
      frameTreeNodeId: 1,
      url: '',
      origin: 'null',
      detached: false,
      parent: null,
      top: null,
      get framesInSubtree() {
        return [main, ...subframes];
      },
    };
    this.mainFrame = main;
  }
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
}

interface App {
  ctx: AppContext;
  session: FakeSession;
  spec: { id: string; domains: string[]; authDomains: string[]; permissions: string[] };
}

function makeApp(id: string): App {
  const p = getPreset(id)!;
  const spec = { ...p, id, domains: [...p.domains!], authDomains: [...(p.authDomains ?? [])], permissions: [...(p.permissions ?? [])], spellcheck: [] };
  const session = new FakeSession();
  const app: App = { ctx: undefined as unknown as AppContext, session, spec };
  let main: FakeWebContents | null = null;
  app.ctx = {
    id,
    spec,
    log,
    session,
    dnd: false,
    lastActivation: 0,
    aboutWin: null,
    notificationCounts: { window: 0, serviceWorker: 0, suppressed: 0, throttled: 0 },
    liveWindow: () => (main ? { webContents: main, isDestroyed: () => false } : null),
    setMain: (wc: FakeWebContents) => {
      main = wc;
    },
  } as unknown as AppContext;
  return app;
}

type NavResult = { ok: true; url: string } | { ok: false; url: string; how: 'external' | 'blocked' };

class Win {
  readonly popups: Win[] = [];
  readonly loadedInMain: string[] = [];
  constructor(
    readonly app: App,
    readonly role: WindowRole,
    readonly wc = new FakeWebContents(),
  ) {
    attachNavigation(app.ctx, wc as never, role, {
      loadInMain: (url) => void this.loadedInMain.push(url),
      onPopup: (child) => void this.popups.push(new Win(app, 'popup', child.webContents as unknown as FakeWebContents)),
    });
  }

  /** A click or key press in the window (Electron `input-event`). */
  input(): void {
    this.wc.emit('input-event', {}, { type: 'keyDown' });
  }

  /**
   * One navigation, as Electron reports it. `load`: started by Vitrine (loadURL), so no
   * will-navigate; `go`: started by the page (link, form post, location change) in the main
   * frame; `frame`: an iframe navigates.
   */
  navigate(kind: 'load' | 'go' | 'frame', url: string, redirects: readonly string[] = []): NavResult {
    const isMainFrame = kind !== 'frame';
    const mark = logLines.length;
    const event = (u: string) => {
      const e = { url: u, isMainFrame, isSameDocument: false, prevented: false, preventDefault: () => void (e.prevented = true) };
      return e;
    };
    this.wc.emit('did-start-navigation', event(url));
    if (kind !== 'load') {
      const e = event(url);
      this.wc.emit('will-frame-navigate', e);
      if (isMainFrame) this.wc.emit('will-navigate', e);
      if (e.prevented) return this.stopped(url, mark);
    }
    for (const hop of redirects) {
      const e = event(hop);
      this.wc.emit('will-redirect', e);
      if (e.prevented) return this.stopped(hop, mark);
      this.wc.emit('did-redirect-navigation', event(hop));
    }
    const final = redirects.at(-1) ?? url;
    if (isMainFrame) {
      this.wc.url = final;
      this.wc.mainFrame.url = final;
      this.wc.mainFrame.origin = originOf(final);
      this.wc.emit('did-navigate', {}, final, 200, 'OK');
    } else {
      const main = this.wc.mainFrame;
      this.wc.subframes.push({ frameTreeNodeId: 100 + this.wc.subframes.length, url: final, origin: originOf(final), detached: false, parent: main, top: main, framesInSubtree: [] });
      this.wc.emit('did-frame-navigate', {}, final, 200, 'OK', false, 1, 1);
    }
    return { ok: true, url: final };
  }

  private stopped(url: string, mark: number): NavResult {
    const external = logLines.slice(mark).some((l) => l.includes('externally'));
    return { ok: false, url, how: external ? 'external' : 'blocked' };
  }

  /** window.open() from the page; `allow`ed popups are created and get their own navigation policy. */
  open(url: string, opts: { referrer?: string; openerOrigin?: string | null } = {}): { action: string; popup?: Win } {
    const referrer = opts.referrer ?? this.wc.url;
    const res = this.wc.openHandler!({ url, frameName: '', features: 'width=483,height=600', disposition: 'new-window', referrer: { url: referrer, policy: 'strict-origin-when-cross-origin' } });
    if (res.action !== 'allow') return { action: res.action };
    const child = new FakeWebContents();
    child.opener = opts.openerOrigin === null ? null : { origin: opts.openerOrigin ?? originOf(referrer) };
    let destroyed = false;
    const before = this.popups.length;
    this.wc.emit('did-create-window', { webContents: child, destroy: () => void (destroyed = true) }, { url, frameName: '', disposition: 'new-window' });
    if (destroyed || this.popups.length === before) return { action: 'closed' };
    const popup = this.popups.at(-1)!;
    if (url === 'about:blank') {
      // Chromium commits the blank document without a browser-side navigation; it has the opener's origin.
      child.url = 'about:blank';
      child.mainFrame.url = 'about:blank';
      child.mainFrame.origin = child.opener?.origin ?? 'null';
    } else {
      const r = popup.navigate('go', url);
      if (!r.ok) return { action: `popup ${r.how}` };
    }
    return { action: 'allow', popup };
  }
}

function mainWindow(id: string): Win {
  const app = makeApp(id);
  const win = new Win(app, 'main');
  (app.ctx as unknown as { setMain(wc: FakeWebContents): void }).setMain(win.wc);
  configurePermissions(app.ctx);
  installScreenShare(app.ctx);
  return win;
}

/** A permission request (camera, notifications…) from the window's top frame or a sub-frame. */
function request(win: Win, permission: string, details: { requestingUrl?: string; securityOrigin?: string; isMainFrame?: boolean } = {}): boolean {
  let granted: boolean | undefined;
  win.app.session.request!(win.wc, permission, (ok) => void (granted = ok), { isMainFrame: true, requestingUrl: win.wc.url, ...details });
  if (granted === undefined) throw new Error('permission handler did not answer');
  return granted;
}

/** A permission check (Notification.permission, navigator.permissions.query). */
function check(win: Win, permission: string, details: { requestingUrl?: string; isMainFrame?: boolean } = {}): boolean {
  const url = details.requestingUrl ?? win.wc.url;
  return win.app.session.check!(win.wc, permission, originOf(url), { isMainFrame: true, requestingUrl: url, ...details });
}

/** getDisplayMedia() from the window's top frame or a sub-frame; resolves to whether a source was shared. */
async function shareScreen(win: Win, frameUrl?: string): Promise<boolean> {
  const main = win.wc.mainFrame;
  const frame = frameUrl ? { url: frameUrl, origin: originOf(frameUrl), detached: false, parent: main, top: main } : main;
  electron.webContents.fromFrame.mockReturnValue(win.wc);
  const shared = await new Promise<boolean>((resolve) => {
    win.app.session.display!({ frame, securityOrigin: frame.origin, videoRequested: true, audioRequested: false, userGesture: true }, (streams) => resolve(streams !== null));
  });
  for (let i = 0; i < 10; i++) await Promise.resolve(); // let the handler settle (one portal request at a time)
  return shared;
}

// ---------------------------------------------------------------------------------------
// Flow steps
// ---------------------------------------------------------------------------------------

type Step = { kind: 'load' | 'go' | 'frame'; url: string; redirects: string[] } | { kind: 'input' } | { kind: 'wait'; ms: number };

/** Vitrine loads the URL (app start, reload); then the server redirects. */
const load = (url: string, ...redirects: string[]): Step => ({ kind: 'load', url, redirects });
/** The page navigates its window (link, form post, script); then the server redirects. */
const go = (url: string, ...redirects: string[]): Step => ({ kind: 'go', url, redirects });
/** An iframe navigates. */
const frame = (url: string, ...redirects: string[]): Step => ({ kind: 'frame', url, redirects });
/** The user types or clicks in the window. */
const TYPE: Step = { kind: 'input' };
/** Time passes (the user fetches their phone, goes to lunch…). */
const wait = (minutes: number): Step => ({ kind: 'wait', ms: minutes * 60_000 });

/**
 * Replays the steps and returns what went wrong: a step blocked or sent to the browser, or a
 * page that got (or was refused) permissions or the bridge against the rules.
 */
function replay(win: Win, steps: readonly Step[]): string[] {
  const problems: string[] = [];
  const spec = win.app.spec;
  for (const [i, step] of steps.entries()) {
    if (step.kind === 'input') {
      win.input();
      continue;
    }
    if (step.kind === 'wait') {
      vi.advanceTimersByTime(step.ms);
      continue;
    }
    const r = win.navigate(step.kind, step.url, step.redirects);
    if (!r.ok) {
      problems.push(`step ${i + 1}: ${r.how === 'external' ? 'sent to the browser' : 'blocked'} at ${r.url}`);
      return problems; // the navigation stopped there; the rest of the flow can't happen
    }
    if (step.kind === 'frame' || win.role !== 'main') continue;
    const onApp = isAppOrigin(r.url, spec, { allowHttp: false });
    const host = new URL(r.url).host;
    const permission = spec.permissions[0]!;
    if (check(win, permission) !== onApp) problems.push(`step ${i + 1}: ${permission} ${onApp ? 'refused to the app on' : 'granted to'} ${host}`);
    if (bridgeAllowedFor(new URL(r.url), spec.domains) !== onApp) problems.push(`step ${i + 1}: bridge ${onApp ? 'missing on' : 'exposed to'} ${host}`);
  }
  return problems;
}

const startClock = Date.UTC(2026, 10, 27, 7, 0, 0);
let testIndex = 0;
beforeEach(() => {
  vi.useFakeTimers();
  // A fresh hour per test, so the shared external-open rate limits never carry over.
  vi.setSystemTime(startClock + testIndex++ * 3_600_000);
  electron.shell.openExternal.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------------------

const AAD = 'https://login.microsoftonline.com';
const AAD_PASSWORD = `${AAD}/common/login`;
/** After the Authenticator push (approved on the phone; the page polls on the same host). */
const AAD_MFA = `${AAD}/common/SAS/ProcessAuth`;
/** "Stay signed in?" */
const AAD_KMSI = `${AAD}/kmsi`;
/** WS-Federation response from a federated IdP, auto-posted back. */
const AAD_WSFED = `${AAD}/login.srf`;

const OWA = 'https://outlook.office.com/mail/';
/** outlook.office.com/mail/ answers 302 → outlook.cloud.microsoft/mail/ (live). */
const OWA_CLOUD = 'https://outlook.cloud.microsoft/mail/';
const OWA_AUTHORIZE = `${AAD}/common/oauth2/v2.0/authorize?client_id=9199bf20-a13f-4107-85dc-02114787ef48&scope=https%3A%2F%2Foutlook.office.com%2F.default%20openid%20profile%20offline_access&redirect_uri=https%3A%2F%2Foutlook.cloud.microsoft%2Fmail%2F&client-request-id=0f2c6a3e&response_mode=fragment&response_type=code&x-client-SKU=msal.js.browser&code_challenge_method=S256&nonce=0194&state=eyJpZCI6IjAxOTQi`;
const OWA_SIGNED_IN = `${OWA_CLOUD}#code=0.AXYAx4&client_info=eyJ1aWQiOiI&state=eyJpZCI6IjAxOTQi`;
const OWA_V1_AUTHORIZE = `${AAD}/common/oauth2/authorize?client_id=00000002-0000-0ff1-ce00-000000000000&redirect_uri=https%3a%2f%2foutlook.office.com%2fowa%2f&resource=00000002-0000-0ff1-ce00-000000000000&response_mode=form_post&response_type=code+id_token&scope=openid&msafed=1&msaredir=1&client-request-id=5b1d&protectedtoken=true&nonce=6381&state=Dcu7DYAgEADQ`;

const ADFS = 'https://sts.contoso.com/adfs/ls/?client-request-id=7c1e&wa=wsignin1.0&wtrealm=urn%3afederation%3aMicrosoftOnline&wctx=LoginOptions%3D3%26estsredirect%3d2%26estsrequest%3drQQIARAA&cbcxt=&username=ada%40contoso.com&mkt=&lc=';
const OKTA_WSFED = 'https://contoso.okta.com/app/office365/exk1a2b3c4d5e6f7g8h9/sso/wsfed/passive?username=ada%40contoso.com&wa=wsignin1.0&wtrealm=urn%3afederation%3aMicrosoftOnline&wctx=estsredirect%3d2%26estsrequest%3drQQIARAA';
const OKTA_SIGNIN = 'https://contoso.okta.com/login/login.htm?fromURI=%2Fapp%2Foffice365%2Fexk1a2b3c4d5e6f7g8h9%2Fsso%2Fwsfed%2Fpassive%3Fwa%3Dwsignin1.0';
const OKTA_VERIFY = 'https://contoso.okta.com/signin/verify/okta_verify/push';
const DUO = 'https://api-1a2b3c4d.duosecurity.com';

const MSA_AUTHORIZE = 'https://login.live.com/oauth20_authorize.srf?client_id=9199bf20-a13f-4107-85dc-02114787ef48&scope=https%3A%2F%2Foutlook.office.com%2F.default%20openid&redirect_uri=https%3A%2F%2Foutlook.live.com%2Fmail%2F&response_type=code&response_mode=fragment&username=ada%40outlook.com&login_hint=ada%40outlook.com';
const MSA_POST = 'https://login.live.com/ppsecure/post.srf?username=ada%40outlook.com&contextid=4C0F2E&opid=E1D3A1&bk=1795699&uaid=d84546af';

const TEAMS = 'https://teams.microsoft.com/v2/';
const TEAMS_AUTHORIZE = (redirect: string) =>
  `${AAD}/organizations/oauth2/v2.0/authorize?client_id=5e3ce6c0-2b1f-4285-8d4b-75ee78787346&scope=https%3A%2F%2Fapi.spaces.skype.com%2F.default%20openid%20profile%20offline_access&redirect_uri=${encodeURIComponent(redirect)}&client-request-id=7b4f&response_mode=fragment&response_type=code&x-client-SKU=msal.js.browser&code_challenge_method=S256&nonce=0195&state=eyJpZCI6IjAxOTUi`;
const TEAMS_MEETING = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_ZTNkYjM0Mz%40thread.v2/0?context=%7b%22Tid%22%3a%2272f988bf%22%2c%22Oid%22%3a%22d1f0c3%22%7d';
const TEAMS_LAUNCHER = 'https://teams.microsoft.com/dl/launcher/launcher.html?url=%2F_%23%2Fl%2Fmeetup-join%2F19%3Ameeting_ZTNkYjM0Mz%40thread.v2%2F0&type=meetup-join&deeplinkId=4a0b&directDl=true&msLaunch=true&enableMobilePage=true&suppressPrompt=true';
const SHAREPOINT_FILE = 'https://contoso.sharepoint.com/:w:/r/sites/Team/_layouts/15/Doc.aspx?sourcedoc=%7B1A2B3C4D%7D&file=Plan.docx&action=default';

const MESSAGES = 'https://messages.google.com/web/conversations';
/** The "Sign in" link on messages.google.com/web/authentication (target=_top), and its live 302. */
const MESSAGES_SIGNIN = 'https://accounts.google.com/ServiceLogin?passive=1209600&osid=1&continue=https://messages.google.com/web/u/0/postSignIn&followup=https://messages.google.com/web/authentication&ec=GAZA-AM';
const MESSAGES_IDENTIFIER = 'https://accounts.google.com/v3/signin/identifier?continue=https://messages.google.com/web/u/0/postSignIn&ec=GAZA-AM&followup=https://messages.google.com/web/authentication&osid=1&passive=1209600&flowName=GlifWebSignIn&flowEntry=ServiceLogin&dsh=S-1104078801:1795699764507117';
const G_PWD = 'https://accounts.google.com/v3/signin/challenge/pwd?TL=AKOx4s3Q&checkConnection=youtube%3A408&checkedDomains=youtube&flowName=GlifWebSignIn&flowEntry=ServiceLogin';
/** 2-Step Verification: "Check your phone" (Google prompt), or an authenticator code. */
const G_PROMPT = 'https://accounts.google.com/v3/signin/challenge/az?TL=AKOx4s3Q&checkConnection=youtube%3A408&flowName=GlifWebSignIn';
const G_TOTP = 'https://accounts.google.com/v3/signin/challenge/totp?TL=AKOx4s3Q&flowName=GlifWebSignIn';
const G_CHECKCOOKIE = 'https://accounts.google.com/CheckCookie?checkedDomains=youtube&checkConnection=youtube%3A408&pstMsg=1&chtml=LoginDoneHtml&continue=https%3A%2F%2Fmessages.google.com%2Fweb%2Fu%2F0%2FpostSignIn';
/** The cookie hops after a Google sign-in: YouTube, then the user's country domain. */
const G_SETSID_YOUTUBE = 'https://accounts.youtube.com/accounts/SetSID?ssdc=1&sidt=ALWU2cv&continue=https%3A%2F%2Faccounts.google.co.uk%2Faccounts%2FSetSID';
const G_SETSID_COUNTRY = (tld: string) => `https://accounts.google.${tld}/accounts/SetSID?ssdc=1&sidt=ALWU2cv&continue=https%3A%2F%2Fmessages.google.com%2Fweb%2Fu%2F0%2FpostSignIn`;
/** messages.google.com/web/u/0/postSignIn answers 302 → /web/postSignIn (live). */
const MESSAGES_BACK = ['https://messages.google.com/web/u/0/postSignIn', 'https://messages.google.com/web/postSignIn'];

const GMAIL = 'https://mail.google.com/mail/u/0/#inbox';
const GMAIL_SIGNIN = [
  'https://accounts.google.com/ServiceLogin?service=mail&passive=1209600&osid=1&continue=https://mail.google.com/mail/u/0/&followup=https://mail.google.com/mail/u/0/&emr=1',
  'https://accounts.google.com/v3/signin/identifier?continue=https://mail.google.com/mail/u/0/&emr=1&followup=https://mail.google.com/mail/u/0/&osid=1&passive=1209600&service=mail&flowName=GlifWebSignIn&flowEntry=ServiceLogin',
];
const GMAIL_BACK = ['https://mail.google.com/accounts/SetOSID?authuser=0&continue=https%3A%2F%2Fmail.google.com%2Fmail%2Fu%2F0%2F', 'https://mail.google.com/mail/u/0/'];
const CALENDAR = 'https://calendar.google.com/calendar/r';
const CALENDAR_SIGNIN = [
  'https://calendar.google.com/calendar/u/0/r',
  'https://accounts.google.com/ServiceLogin?service=cl&passive=1209600&osid=1&continue=https://calendar.google.com/calendar/u/0/r&followup=https://calendar.google.com/calendar/u/0/r&emr=1',
  'https://accounts.google.com/v3/signin/identifier?continue=https://calendar.google.com/calendar/u/0/r&emr=1&followup=https://calendar.google.com/calendar/u/0/r&osid=1&passive=1209600&service=cl&flowName=GlifWebSignIn&flowEntry=ServiceLogin',
];

// ---------------------------------------------------------------------------------------
// The flows
// ---------------------------------------------------------------------------------------

interface Flow {
  name: string;
  app: string;
  steps: Step[];
}

/** Microsoft work account sign-in after the email is known: password, Authenticator push, "Stay signed in?". */
const AAD_PASSWORD_MFA_KMSI: Step[] = [TYPE, go(AAD_PASSWORD), wait(0.5), go(AAD_MFA), TYPE, go(AAD_KMSI)];

const MICROSOFT_FLOWS: Flow[] = [
  {
    name: 'work account: outlook.office.com → outlook.cloud.microsoft → password, Authenticator push, KMSI → back',
    app: 'outlook',
    steps: [load(OWA, OWA_CLOUD), go(OWA_AUTHORIZE), ...AAD_PASSWORD_MFA_KMSI, go(OWA_SIGNED_IN)],
  },
  {
    name: 'work account, classic OWA: form_post back to outlook.office.com/owa/ → /mail/',
    app: 'outlook',
    steps: [load('https://outlook.office.com/owa/', OWA_V1_AUTHORIZE), ...AAD_PASSWORD_MFA_KMSI, go('https://outlook.office.com/owa/', OWA, OWA_CLOUD)],
  },
  {
    name: 'work account straight on outlook.cloud.microsoft (form_post response)',
    app: 'outlook',
    steps: [load(OWA_CLOUD), go(OWA_AUTHORIZE.replace('response_mode=fragment', 'response_mode=form_post')), ...AAD_PASSWORD_MFA_KMSI, go(OWA_CLOUD)],
  },
  {
    name: 'passkey sign-in through login.microsoft.com',
    app: 'outlook',
    steps: [load(OWA, OWA_CLOUD), go(OWA_AUTHORIZE), TYPE, go('https://login.microsoft.com/common/fido/get?uiflavor=Web&client-request-id=0f2c6a3e'), TYPE, go(AAD_PASSWORD), TYPE, go(AAD_KMSI), go(OWA_SIGNED_IN)],
  },
  {
    name: 'MFA registration interrupt: proofup.aspx → mysignins.microsoft.com (live chain), 5 minutes to set up the phone',
    app: 'outlook',
    steps: [
      load(OWA, OWA_CLOUD),
      go(OWA_AUTHORIZE),
      TYPE,
      go(AAD_PASSWORD), // "More information required"
      TYPE,
      go('https://account.activedirectory.windowsazure.com/proofup.aspx?proofup=1&whfu=1&culture=en-US', 'https://mysignins.microsoft.com/api/post/registerMfaMethods?isGatewayIAMUXRedirect=true', 'https://mysignins.microsoft.com/register?csrf_token=Zm9v'),
      // the registration SPA gets its own token: a round trip through the IdP
      go(`${AAD}/common/oauth2/v2.0/authorize?client_id=19db86c3-b2b9-44cc-b339-36da233a3be2&redirect_uri=https%3A%2F%2Fmysignins.microsoft.com&response_mode=fragment&response_type=code&prompt=none`, 'https://mysignins.microsoft.com/register#code=0.AXYA'),
      wait(5),
      TYPE,
      go(`${AAD}/common/SAS/ProcessAuth?registration=done`),
      TYPE,
      go(AAD_KMSI),
      go(OWA_SIGNED_IN),
    ],
  },
  {
    name: 'aka.ms/mfasetup linked from the sign-in page (aka.ms → mysignins, live 301) and back',
    app: 'outlook',
    steps: [load(OWA, OWA_CLOUD), go(OWA_AUTHORIZE), TYPE, go(AAD_PASSWORD), TYPE, go('https://aka.ms/mfasetup', 'https://mysignins.microsoft.com/security-info'), TYPE, go(OWA_AUTHORIZE), ...AAD_PASSWORD_MFA_KMSI, go(OWA_SIGNED_IN)],
  },
  {
    name: 'device-bound sign-in hop (device.login.microsoftonline.com) and seamless SSO',
    app: 'outlook',
    steps: [
      load(OWA, OWA_CLOUD),
      go(OWA_AUTHORIZE, `https://device.login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=9199bf20&sso_nonce=AwABEgEAAAAC`, `${AAD}/common/oauth2/v2.0/authorize?client_id=9199bf20&sso_reload=true`),
      frame('https://autologon.microsoftazuread-sso.com/contoso.com/winauth/sso?client-request-id=0f2c6a3e'),
      ...AAD_PASSWORD_MFA_KMSI,
      go(OWA_SIGNED_IN),
    ],
  },
  {
    name: 'forgot my password: passwordreset.microsoftonline.com (several postbacks) → back to sign-in',
    app: 'outlook',
    steps: [
      load(OWA, OWA_CLOUD),
      go(OWA_AUTHORIZE),
      TYPE,
      go(AAD_PASSWORD), // wrong password
      go('https://passwordreset.microsoftonline.com/?ru=https%3a%2f%2flogin.microsoftonline.com%2fcommon%2freprocess%3fctx%3drQQIARAA&mkt=en-US&hosted=0&device_platform=Linux'),
      ...[1, 2, 3, 4, 5, 6, 7].flatMap(() => [TYPE, go('https://passwordreset.microsoftonline.com/')]),
      go(`${AAD}/common/reprocess?ctx=rQQIARAA`),
      ...AAD_PASSWORD_MFA_KMSI,
      go(OWA_SIGNED_IN),
    ],
  },
  {
    name: 'federated tenant: ADFS on the company domain (password, then an MFA adapter page) → back',
    app: 'outlook',
    steps: [load(OWA, OWA_CLOUD), go(OWA_AUTHORIZE), TYPE, go(ADFS), TYPE, go(ADFS), TYPE, go(ADFS), go(AAD_WSFED), TYPE, go(AAD_KMSI), go(OWA_SIGNED_IN)],
  },
  {
    name: 'federated via Okta: WS-Fed app → sign-in → Okta Verify push → WS-Fed response',
    app: 'outlook',
    steps: [load(OWA, OWA_CLOUD), go(OWA_AUTHORIZE), TYPE, go(OKTA_WSFED, OKTA_SIGNIN), TYPE, go(OKTA_VERIFY), wait(0.5), go(OKTA_WSFED), go(AAD_WSFED), TYPE, go(AAD_KMSI), go(OWA_SIGNED_IN)],
  },
  {
    name: 'federated via Okta on a custom domain (sso.contoso.com, not listed anywhere)',
    app: 'outlook',
    steps: [load(OWA, OWA_CLOUD), go(OWA_AUTHORIZE), TYPE, go(OKTA_WSFED.replace('contoso.okta.com', 'sso.contoso.com'), OKTA_SIGNIN.replace('contoso.okta.com', 'sso.contoso.com')), TYPE, go(OKTA_VERIFY.replace('contoso.okta.com', 'sso.contoso.com')), go(OKTA_WSFED.replace('contoso.okta.com', 'sso.contoso.com')), go(AAD_WSFED), TYPE, go(AAD_KMSI), go(OWA_SIGNED_IN)],
  },
  {
    name: 'federated ADFS with Duo Universal Prompt (main-frame redirect to duosecurity.com)',
    app: 'outlook',
    steps: [
      load(OWA, OWA_CLOUD),
      go(OWA_AUTHORIZE),
      TYPE,
      go(ADFS),
      TYPE,
      go(ADFS, `${DUO}/oauth/v1/authorize?response_type=code&client_id=DIXXXXXXXXXXXXXXXXXX&request=eyJhbGciOiJIUzUxMiJ9`, `${DUO}/frame/frameless/v4/auth?sid=frameless-8f1c&tx=eyJ0eXAiOiJKV1Qi`),
      wait(0.5), // push approved in Duo Mobile
      go(`${DUO}/frame/v4/oidc/exit`, `${ADFS}&duo_code=c0de&state=5ta7e`),
      go(AAD_WSFED),
      TYPE,
      go(AAD_KMSI),
      go(OWA_SIGNED_IN),
    ],
  },
  {
    name: 'federated ADFS with the traditional Duo prompt in an iframe',
    app: 'outlook',
    steps: [
      load(OWA, OWA_CLOUD),
      go(OWA_AUTHORIZE),
      TYPE,
      go(ADFS),
      TYPE,
      go(ADFS), // the MFA page embeds Duo
      frame(`${DUO}/frame/web/v1/auth?tx=TX%7Cb3J0eA&parent=https%3A%2F%2Fsts.contoso.com%2Fadfs%2Fls%2F&v=2.8`, `${DUO}/frame/prompt?sid=8f1c`),
      TYPE,
      frame(`${DUO}/frame/prompt?sid=8f1c&device=phone1&factor=Duo+Push`),
      wait(0.5),
      go(ADFS), // the page posts Duo's signed response to ADFS
      go(AAD_WSFED),
      TYPE,
      go(AAD_KMSI),
      go(OWA_SIGNED_IN),
    ],
  },
  {
    name: 'federated via Okta Classic with Duo in an iframe',
    app: 'outlook',
    steps: [load(OWA, OWA_CLOUD), go(OWA_AUTHORIZE), TYPE, go(OKTA_WSFED, OKTA_SIGNIN), TYPE, go('https://contoso.okta.com/signin/verify/duo/web'), frame(`${DUO}/frame/web/v1/auth?tx=TX%7Cb3J0eA&parent=https%3A%2F%2Fcontoso.okta.com%2Fsignin%2Fverify%2Fduo%2Fweb&v=2.6`), wait(0.5), go(OKTA_WSFED), go(AAD_WSFED), TYPE, go(AAD_KMSI), go(OWA_SIGNED_IN)],
  },
  {
    name: 'personal Microsoft account: login.live.com → account.live.com proofs and identity check → outlook.live.com',
    app: 'outlook',
    steps: [
      load(OWA, OWA_CLOUD),
      go(OWA_AUTHORIZE),
      TYPE,
      go(MSA_AUTHORIZE), // the address is a Microsoft account: home realm discovery hands over to login.live.com
      TYPE,
      go(MSA_POST, 'https://account.live.com/proofs/Add?apt=2&wa=wsignin1.0&uaid=d84546af&mkt=en-US'),
      TYPE,
      go('https://account.live.com/proofs/Add?apt=2&wa=wsignin1.0&uaid=d84546af&mkt=en-US'),
      go('https://account.live.com/identity/confirm?mkt=en-US&uaid=d84546af'),
      TYPE,
      go(MSA_POST),
      TYPE,
      go(MSA_POST), // "Stay signed in?"
      go('https://outlook.live.com/mail/#code=M.C5_BAY.2&state=eyJpZCI6IjAxOTQi', 'https://outlook.live.com/mail/0/'),
    ],
  },
  {
    name: 'personal Microsoft account starting on outlook.live.com (consumers endpoint → login.live.com)',
    app: 'outlook',
    steps: [
      load('https://outlook.live.com/mail/'),
      go(`${AAD}/consumers/oauth2/v2.0/authorize?client_id=9199bf20-a13f-4107-85dc-02114787ef48&redirect_uri=https%3A%2F%2Foutlook.live.com%2Fmail%2F&response_mode=fragment&response_type=code`, MSA_AUTHORIZE),
      TYPE,
      go(MSA_POST),
      TYPE,
      go(MSA_POST),
      go('https://outlook.live.com/mail/#code=M.C5_BAY.2', 'https://outlook.live.com/mail/0/'),
    ],
  },
  {
    name: 'Outlook Calendar: same flow, calendar paths',
    app: 'outlook-calendar',
    steps: [load('https://outlook.office.com/calendar/', 'https://outlook.cloud.microsoft/calendar/'), go(OWA_AUTHORIZE.replace('%2Fmail%2F', '%2Fcalendar%2F')), ...AAD_PASSWORD_MFA_KMSI, go('https://outlook.cloud.microsoft/calendar/#code=0.AXYAx4')],
  },
  {
    name: 'Teams (new): teams.microsoft.com/v2 → MSAL redirect sign-in → back',
    app: 'teams',
    steps: [load(TEAMS), go(TEAMS_AUTHORIZE('https://teams.microsoft.com/v2')), ...AAD_PASSWORD_MFA_KMSI, go('https://teams.microsoft.com/v2/#code=0.AXYAx4&state=eyJpZCI6IjAxOTUi')],
  },
  {
    name: 'Teams on teams.cloud.microsoft',
    app: 'teams',
    steps: [load('https://teams.cloud.microsoft/'), go(TEAMS_AUTHORIZE('https://teams.cloud.microsoft/v2')), ...AAD_PASSWORD_MFA_KMSI, go('https://teams.cloud.microsoft/v2/#code=0.AXYAx4')],
  },
  {
    name: 'Teams, federated ADFS',
    app: 'teams',
    steps: [load(TEAMS), go(TEAMS_AUTHORIZE('https://teams.microsoft.com/v2')), TYPE, go(ADFS), TYPE, go(ADFS), go(AAD_WSFED), TYPE, go(AAD_KMSI, 'https://teams.microsoft.com/v2/#code=0.AXYAx4')],
  },
  {
    name: 'Teams with a personal account (teams.live.com)',
    app: 'teams',
    steps: [load('https://teams.live.com/v2/'), go(`${AAD}/consumers/oauth2/v2.0/authorize?client_id=4b3e8f46-56d3-427f-b1e2-d239b2ea6bca&redirect_uri=https%3A%2F%2Fteams.live.com%2Fv2`, 'https://login.live.com/oauth20_authorize.srf?client_id=4b3e8f46&redirect_uri=https%3A%2F%2Fteams.live.com%2Fv2'), TYPE, go(MSA_POST), TYPE, go(MSA_POST, 'https://teams.live.com/v2/#code=M.C5_BAY.2')],
  },
];

/** A Google sign-in after the identifier page: password, then 2-Step Verification. */
const GOOGLE_PASSWORD_2SV: Step[] = [TYPE, go(G_PWD), TYPE, go(G_PROMPT), wait(1)];

const GOOGLE_FLOWS: Flow[] = [
  {
    name: 'Google Messages: "Sign in" → identifier → password → 2SV prompt → CheckCookie, SetSID on YouTube and google.co.uk → back',
    app: 'google-messages',
    steps: [load(MESSAGES), go(MESSAGES_SIGNIN, MESSAGES_IDENTIFIER), ...GOOGLE_PASSWORD_2SV, go(G_CHECKCOOKIE, G_SETSID_YOUTUBE, G_SETSID_COUNTRY('co.uk'), ...MESSAGES_BACK)],
  },
  {
    name: 'Google Messages: the 2SV prompt approved on the phone 12 minutes later (no input in the window meanwhile)',
    app: 'google-messages',
    steps: [load(MESSAGES), go(MESSAGES_SIGNIN, MESSAGES_IDENTIFIER), TYPE, go(G_PWD), TYPE, go(G_PROMPT), wait(12), go(G_CHECKCOOKIE, G_SETSID_YOUTUBE, G_SETSID_COUNTRY('com.au'), ...MESSAGES_BACK)],
  },
  {
    name: 'Google Messages: the SetSID page commits on accounts.google.de before going on',
    app: 'google-messages',
    steps: [load(MESSAGES), go(MESSAGES_SIGNIN, MESSAGES_IDENTIFIER), ...GOOGLE_PASSWORD_2SV, go(G_CHECKCOOKIE, G_SETSID_YOUTUBE, G_SETSID_COUNTRY('de')), go(MESSAGES_BACK[0]!, MESSAGES_BACK[1]!)],
  },
  {
    name: 'Google Messages: recovery-info interstitial on gds.google.com',
    app: 'google-messages',
    steps: [load(MESSAGES), go(MESSAGES_SIGNIN, MESSAGES_IDENTIFIER), ...GOOGLE_PASSWORD_2SV, go(G_CHECKCOOKIE, 'https://gds.google.com/web/recoveryoptions?continue=https%3A%2F%2Fmessages.google.com%2Fweb%2Fu%2F0%2FpostSignIn&hl=en'), TYPE, go('https://gds.google.com/web/recoveryoptions?done=1', G_CHECKCOOKIE, G_SETSID_YOUTUBE, ...MESSAGES_BACK)],
  },
  {
    name: 'Google Messages: 2SV enrollment enforced by a Workspace admin (myaccount.google.com, reached from the flow)',
    app: 'google-messages',
    steps: [
      load(MESSAGES),
      go(MESSAGES_SIGNIN, MESSAGES_IDENTIFIER),
      TYPE,
      go(G_PWD, 'https://myaccount.google.com/signinoptions/two-step-verification/enroll-welcome?continue=https%3A%2F%2Fmessages.google.com%2Fweb%2Fu%2F0%2FpostSignIn'),
      TYPE,
      go('https://myaccount.google.com/signinoptions/two-step-verification/enroll?continue=https%3A%2F%2Fmessages.google.com%2Fweb%2Fu%2F0%2FpostSignIn'),
      wait(4),
      TYPE,
      go(G_CHECKCOOKIE, G_SETSID_YOUTUBE, ...MESSAGES_BACK),
    ],
  },
  {
    name: 'Gmail: mail.google.com → ServiceLogin → identifier (live chain) → authenticator code → SetOSID → inbox',
    app: 'gmail',
    steps: [load(GMAIL, ...GMAIL_SIGNIN), TYPE, go(G_PWD), TYPE, go(G_TOTP), TYPE, go(G_CHECKCOOKIE.replace('messages.google.com%2Fweb%2Fu%2F0%2FpostSignIn', 'mail.google.com%2Fmail%2Fu%2F0%2F'), G_SETSID_YOUTUBE, G_SETSID_COUNTRY('co.in'), ...GMAIL_BACK)],
  },
  {
    name: 'Gmail, Workspace with SAML SSO through Microsoft Entra',
    app: 'gmail',
    steps: [
      load(GMAIL, ...GMAIL_SIGNIN),
      TYPE,
      go('https://accounts.google.com/samlredirect?domain=contoso.com&continue=https%3A%2F%2Fmail.google.com%2Fmail%2Fu%2F0%2F', `${AAD}/72f988bf-86f1-41af-91ab-2d7cd011db47/saml2?SAMLRequest=fZJNb4Mw&RelayState=https%3A%2F%2Fmail.google.com`),
      ...AAD_PASSWORD_MFA_KMSI,
      go('https://accounts.google.com/samlrp/acs?rpid=8f4a', 'https://accounts.google.com/CheckCookie?continue=https%3A%2F%2Fmail.google.com%2Fmail%2Fu%2F0%2F', ...GMAIL_BACK),
    ],
  },
  {
    name: 'Google Calendar: /calendar/r → /calendar/u/0/r → ServiceLogin → identifier (live chain) → back',
    app: 'google-calendar',
    steps: [load(CALENDAR, ...CALENDAR_SIGNIN), ...GOOGLE_PASSWORD_2SV, go(G_CHECKCOOKIE, G_SETSID_YOUTUBE, G_SETSID_COUNTRY('co.jp'), 'https://calendar.google.com/calendar/u/0/r')],
  },
];

/** A sign-in page left open: the app started (say, at login) and the user got to it later. */
const LEFT_OPEN_FLOWS: Flow[] = [
  {
    name: 'Outlook, federated: the Microsoft sign-in page waited 45 minutes, then email → ADFS',
    app: 'outlook',
    steps: [load(OWA, OWA_CLOUD), go(OWA_AUTHORIZE), wait(45), TYPE, go(ADFS), TYPE, go(ADFS), go(AAD_WSFED), TYPE, go(AAD_KMSI), go(OWA_SIGNED_IN)],
  },
  {
    name: 'Outlook, federated: forwarded to ADFS overnight (login_hint), password typed 8 hours later',
    app: 'outlook',
    steps: [load(OWA, OWA_CLOUD), go(`${OWA_AUTHORIZE}&login_hint=ada%40contoso.com&domain_hint=contoso.com`, ADFS), wait(8 * 60), TYPE, go(ADFS), go(AAD_WSFED), TYPE, go(AAD_KMSI), go(OWA_SIGNED_IN)],
  },
  {
    name: 'Teams, federated via Okta custom domain: the user stepped away for 20 minutes on the Okta page',
    app: 'teams',
    steps: [load(TEAMS), go(TEAMS_AUTHORIZE('https://teams.microsoft.com/v2')), TYPE, go(OKTA_WSFED.replace('contoso.okta.com', 'login.contoso.com'), OKTA_SIGNIN.replace('contoso.okta.com', 'login.contoso.com')), wait(20), TYPE, go(OKTA_VERIFY.replace('contoso.okta.com', 'login.contoso.com')), wait(1), go(AAD_WSFED), TYPE, go(AAD_KMSI, 'https://teams.microsoft.com/v2/#code=0.AXYAx4')],
  },
  {
    name: 'Google Messages: the sign-in page waited 2 hours',
    app: 'google-messages',
    steps: [load(MESSAGES), go(MESSAGES_SIGNIN, MESSAGES_IDENTIFIER), wait(120), ...GOOGLE_PASSWORD_2SV, go(G_CHECKCOOKIE, G_SETSID_YOUTUBE, G_SETSID_COUNTRY('fr'), ...MESSAGES_BACK)],
  },
];

describe('sign-in flows stay in the app window, and only the app gets permissions', () => {
  describe.each([
    ['Microsoft (Outlook, Teams)', MICROSOFT_FLOWS],
    ['Google (Messages, Gmail, Calendar)', GOOGLE_FLOWS],
    ['sign-in pages left open', LEFT_OPEN_FLOWS],
  ])('%s', (_group, flows) => {
    it.each(flows)('$app: $name', ({ app, steps }) => {
      const w = mainWindow(app);
      expect(replay(w, steps)).toEqual([]);
      // signed in, on the app, nothing went to the browser
      expect(isAppOrigin(w.wc.url, w.app.spec), w.wc.url).toBe(true);
      expect(electron.shell.openExternal).not.toHaveBeenCalled();
      // and the flow is over: an ordinary link goes to the browser again
      expect(w.navigate('go', 'https://www.example.com/article')).toMatchObject({ ok: false, how: 'external' });
    });
  });
});

// ---------------------------------------------------------------------------------------
// Popups and iframes
// ---------------------------------------------------------------------------------------

describe('Teams: sign-in popups, SSO iframes, meeting links', () => {
  const popupSignIn = (redirect: string, signIn: readonly Step[]): Step[] => [go(TEAMS_AUTHORIZE(redirect)), ...signIn, go(`${redirect}#code=0.AXYAx4&state=eyJpZCI6IjAxOTUi`)];
  const FEDERATED: Step[] = [TYPE, go(ADFS), TYPE, go(ADFS), go(AAD_WSFED), TYPE, go(AAD_KMSI)];

  it.each([
    ['teams.microsoft.com, cloud-only account', TEAMS, 'https://teams.microsoft.com/v2/', AAD_PASSWORD_MFA_KMSI],
    ['teams.cloud.microsoft', 'https://teams.cloud.microsoft/v2/', 'https://teams.cloud.microsoft/v2/', AAD_PASSWORD_MFA_KMSI],
    ['federated ADFS inside the popup', TEAMS, 'https://teams.microsoft.com/v2/', FEDERATED],
  ])('MSAL popup (about:blank, then login.microsoftonline.com): %s', (_name, start, redirect, signIn) => {
    const w = mainWindow('teams');
    expect(replay(w, [load(start)])).toEqual([]);
    const { action, popup } = w.open('about:blank');
    expect(action).toBe('allow');
    expect(isPopup(popup!.wc as never)).toBe(true);
    expect(replay(popup!, popupSignIn(redirect, signIn))).toEqual([]);
    expect(isAppOrigin(popup!.wc.url, w.app.spec)).toBe(true); // MSAL reads the code and closes it
    expect(electron.shell.openExternal).not.toHaveBeenCalled();
  });

  it('a popup opened straight on login.microsoftonline.com (no about:blank step)', () => {
    const w = mainWindow('teams');
    replay(w, [load(TEAMS)]);
    const { action, popup } = w.open(TEAMS_AUTHORIZE('https://teams.microsoft.com/v2/'));
    expect(action).toBe('allow');
    expect(replay(popup!, [...AAD_PASSWORD_MFA_KMSI, go('https://teams.microsoft.com/v2/#code=0.AXYAx4')])).toEqual([]);
  });

  it('still refuses an about:blank popup from a third-party frame (the review’s M1 fix holds)', () => {
    const w = mainWindow('teams');
    replay(w, [load(TEAMS)]);
    expect(w.open('about:blank', { referrer: 'https://contoso.sharepoint.com/sites/Team/SitePages/Tab.aspx' }).action).toBe('deny');
    expect(w.open('about:blank', { referrer: '', openerOrigin: 'https://contoso.sharepoint.com' }).action).toBe('closed');
  });

  it('silent token renewal and Teams’ own frames navigate freely, and don’t put the main window in a sign-in flow', () => {
    const w = mainWindow('teams');
    expect(
      replay(w, [
        load(TEAMS),
        frame(`${TEAMS_AUTHORIZE('https://teams.microsoft.com/v2/silent')}&prompt=none`, 'https://teams.microsoft.com/v2/silent#code=0.AXYAx4'),
        frame(`${AAD}/common/oauth2/v2.0/authorize?client_id=5e3ce6c0&prompt=none&redirect_uri=https%3A%2F%2Fteams.microsoft.com%2Fv2%2Fsilent`, `${AAD}/common/reprocess?ctx=x`, 'https://sts.contoso.com/adfs/ls/?wa=wsignin1.0&prompt=none'),
        frame('https://statics.teams.cdn.office.net/evergreen-assets/safelinks/2/atp-safelinks.html'),
        frame('https://teams.public.onecdn.static.microsoft/teams-modular-packages/hashed-assets/iframe.html'),
        frame('https://emea.ng.msg.teams.microsoft.com/v1/users/ME/endpoints'),
        frame('https://local.third-party-cookie-service.office.net/v2/'),
      ]),
    ).toEqual([]);
    expect(w.wc.url).toBe(TEAMS);
    // the IdP iframes did not make the main window lenient
    expect(w.navigate('go', 'https://sts.contoso.com/adfs/ls/?wa=wsignin1.0')).toMatchObject({ ok: false, how: 'external' });
  });

  it('meeting join links stay in Teams (navigation, launcher page and pop-out)', () => {
    const w = mainWindow('teams');
    expect(replay(w, [load(TEAMS), go(TEAMS_MEETING, TEAMS_LAUNCHER), go('https://teams.microsoft.com/v2/?meetingjoin=true#/l/meetup-join/19:meeting_ZTNkYjM0Mz@thread.v2/0'), go('https://teams.microsoft.com/meet/2345678901234?p=AbCdEfGh')])).toEqual([]);
    expect(w.open(TEAMS_MEETING).action).toBe('allow');
    expect(decideLink('https://teams.live.com/meet/9876543210987?p=AbCd', w.app.spec, 'navigate')).toBe('internal');
  });

  it('SharePoint and OneDrive files open in the browser (acceptable: they are documents, not Teams)', () => {
    const w = mainWindow('teams');
    replay(w, [load(TEAMS)]);
    w.input();
    expect(w.open(SHAREPOINT_FILE).action).toBe('deny');
    expect(electron.shell.openExternal).toHaveBeenCalledWith(SHAREPOINT_FILE);
    expect(w.navigate('go', 'https://contoso-my.sharepoint.com/personal/ada_contoso_com/_layouts/15/onedrive.aspx')).toMatchObject({ ok: false, how: 'external' });
  });

  it('a Teams meeting link in Outlook opens in the browser (Outlook is not Teams)', () => {
    const w = mainWindow('outlook');
    replay(w, [load(OWA_CLOUD)]);
    w.input();
    expect(w.open(TEAMS_MEETING).action).toBe('deny');
    expect(electron.shell.openExternal).toHaveBeenCalledWith(TEAMS_MEETING);
  });
});

describe('Microsoft popups during sign-in', () => {
  it('"Forgot my password" opened as a popup from the sign-in page stays in Vitrine', () => {
    const w = mainWindow('outlook');
    replay(w, [load(OWA, OWA_CLOUD), go(OWA_AUTHORIZE), TYPE, go(AAD_PASSWORD)]);
    const reset = 'https://passwordreset.microsoftonline.com/?ru=https%3a%2f%2flogin.microsoftonline.com%2fcommon%2freprocess&mkt=en-US&hosted=0';
    const { action, popup } = w.open(reset);
    expect(action).toBe('allow');
    expect(replay(popup!, [TYPE, go('https://passwordreset.microsoftonline.com/'), TYPE, go('https://passwordreset.microsoftonline.com/')])).toEqual([]);
  });

  it('OWA’s MSAL popup (about:blank → login → /mail/oauthRedirect.html) for re-consent', () => {
    const w = mainWindow('outlook');
    replay(w, [load(OWA_CLOUD)]);
    const { action, popup } = w.open('about:blank');
    expect(action).toBe('allow');
    expect(replay(popup!, [go(OWA_AUTHORIZE.replace('%2Fmail%2F', '%2Fmail%2FoauthRedirect.html')), TYPE, go(AAD_PASSWORD), go('https://outlook.cloud.microsoft/mail/oauthRedirect.html#code=0.AXYA')])).toEqual([]);
  });

  it('links to general Microsoft sites still open in the browser, in and out of a sign-in', () => {
    const w = mainWindow('outlook');
    replay(w, [load(OWA, OWA_CLOUD), go(OWA_AUTHORIZE)]);
    // "Terms of use" / "Privacy & cookies" on the sign-in page are target=_blank
    expect(w.open('https://www.microsoft.com/en-US/servicesagreement/').action).toBe('deny');
    expect(electron.shell.openExternal).toHaveBeenCalledTimes(1);
    // once signed in, aka.ms and microsoft.com/devicelogin links in mail go to the browser
    expect(replay(w, [...AAD_PASSWORD_MFA_KMSI, go(OWA_SIGNED_IN)])).toEqual([]);
    expect(w.navigate('go', 'https://aka.ms/mfasetup', ['https://mysignins.microsoft.com/security-info'])).toMatchObject({ ok: false, how: 'external' });
    expect(w.navigate('go', 'https://microsoft.com/devicelogin')).toMatchObject({ ok: false, how: 'external' });
    expect(w.navigate('go', 'https://myaccount.microsoft.com/?ref=MeControl')).toMatchObject({ ok: false, how: 'external' });
  });
});

describe('Google: off-flow links', () => {
  it('myaccount.google.com is part of a sign-in only when the sign-in leads there; links to it open in the browser', () => {
    const w = mainWindow('gmail');
    replay(w, [load('https://mail.google.com/mail/u/0/')]);
    w.input();
    expect(w.open('https://myaccount.google.com/?utm_source=OGB&authuser=0').action).toBe('deny');
    expect(w.navigate('go', 'https://myaccount.google.com/security')).toMatchObject({ ok: false, how: 'external' });
    expect(w.navigate('go', 'https://www.google.co.uk/search?q=x')).toMatchObject({ ok: false, how: 'external' });
  });
});

// ---------------------------------------------------------------------------------------
// The bounds on the sign-in leniency still hold
// ---------------------------------------------------------------------------------------

describe('the sign-in leniency stays bounded', () => {
  const ATTACKER_APP = `${AAD}/common/oauth2/v2.0/authorize?client_id=0badc0de-0000-4000-8000-000000000000&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&response_type=code&prompt=none`;

  it('a page reached through an IdP redirect gets nothing, and loses the leniency after 10 minutes nobody touches it', () => {
    const w = mainWindow('teams');
    expect(replay(w, [load(TEAMS), go(ATTACKER_APP, 'https://evil.example/cb')])).toEqual([]); // invariants: no permission, no bridge
    expect(request(w, 'media', { securityOrigin: 'https://evil.example' })).toBe(false);
    vi.advanceTimersByTime(AUTH_FLOW_LIMITS.ttlMs + 1_000);
    expect(w.navigate('go', 'https://evil2.example/')).toMatchObject({ ok: false, how: 'external' });
    expect(w.navigate('go', 'https://evil.example/again')).toMatchObject({ ok: false, how: 'external' });
  });

  it('input keeps a flow alive but never refills its 6-page budget', () => {
    const w = mainWindow('teams');
    replay(w, [load(TEAMS), go(ATTACKER_APP, 'https://evil.example/cb')]); // page 1
    for (let i = 2; i <= AUTH_FLOW_LIMITS.maxOffListPages; i++) {
      vi.advanceTimersByTime(AUTH_FLOW_LIMITS.ttlMs + 1_000);
      w.input();
      expect(w.navigate('go', `https://evil.example/${i}`), `page ${i}`).toMatchObject({ ok: true });
    }
    w.input();
    expect(w.navigate('go', 'https://evil.example/7')).toMatchObject({ ok: false, how: 'external' });
    // and bouncing through the IdP again doesn't refill it while the flow is live
    w.input();
    expect(replay(w, [go(ATTACKER_APP)])).toEqual([]);
    expect(w.navigate('go', 'https://evil.example/8')).toMatchObject({ ok: false, how: 'external' });
  });

  it('input on an app page does not start a flow', () => {
    const w = mainWindow('outlook');
    replay(w, [load(OWA_CLOUD)]);
    w.input();
    expect(w.navigate('go', 'https://sts.contoso.com/adfs/ls/')).toMatchObject({ ok: false, how: 'external' });
  });
});

// ---------------------------------------------------------------------------------------
// Hosts
// ---------------------------------------------------------------------------------------

describe('identity hosts used by these flows', () => {
  it.each([
    'login.microsoftonline.com',
    'device.login.microsoftonline.com',
    'login.microsoft.com',
    'login.live.com',
    'account.live.com',
    'mysignins.microsoft.com',
    'account.activedirectory.windowsazure.com',
    'passwordreset.microsoftonline.com',
    'autologon.microsoftazuread-sso.com',
    // static sign-in assets: subresources, which the navigation policy never sees, but harmless if navigated
    'aadcdn.msauth.net',
    'aadcdn.msftauth.net',
    'logincdn.msftauth.net',
    'accounts.google.com',
    'accounts.youtube.com',
    'gds.google.com',
    'accounts.google.co.uk',
    'accounts.google.de',
    'accounts.google.com.au',
    'accounts.google.co.jp',
    'accounts.google.co.in',
    'accounts.google.com.br',
    'ACCOUNTS.GOOGLE.FR.',
    'contoso.okta.com',
    'contoso.okta-emea.com',
    'api-1a2b3c4d.duosecurity.com',
  ])('%s is a sign-in host', (host) => {
    expect(isAuthHost(host)).toBe(true);
  });

  it.each([
    'aka.ms',
    'www.microsoft.com',
    'microsoft.com',
    'myaccount.microsoft.com',
    'account.microsoft.com',
    'myaccount.google.com',
    'google.co.uk',
    'www.google.co.uk',
    'mail.google.co.uk',
    'accounts.google.co.uk.evil.example',
    'accounts.google.evil',
    'accounts.google.co.zz',
    'x.accounts.google.co.uk',
    'sts.contoso.com',
    'contoso.sharepoint.com',
  ])('%s is not', (host) => {
    expect(isAuthHost(host)).toBe(false);
  });

  it('the Google country list is Google’s own (google.com/supported_domains), without duplicates', () => {
    expect(GOOGLE_COUNTRY_DOMAINS.length).toBe(186);
    expect(new Set(GOOGLE_COUNTRY_DOMAINS).size).toBe(GOOGLE_COUNTRY_DOMAINS.length);
    for (const d of GOOGLE_COUNTRY_DOMAINS) expect(d, d).toMatch(/^(?:(?:co|com)\.)?[a-z]{2,3}$/);
  });

  it('Outlook and Teams presets include their cloud.microsoft hosts', () => {
    expect(getPreset('outlook')!.domains).toContain('outlook.cloud.microsoft');
    expect(getPreset('outlook-calendar')!.domains).toContain('outlook.cloud.microsoft');
    expect(getPreset('teams')!.domains).toContain('teams.cloud.microsoft');
  });
});

// ---------------------------------------------------------------------------------------
// Permissions once signed in
// ---------------------------------------------------------------------------------------

describe('permissions after sign-in', () => {
  const cases: Array<[app: string, page: string, permission: string, details: { securityOrigin?: string; requestingUrl?: string; isMainFrame?: boolean }, granted: boolean]> = [
    ['outlook', OWA_CLOUD, 'notifications', {}, true],
    ['outlook', OWA, 'notifications', {}, true],
    ['outlook', 'https://outlook.live.com/mail/0/', 'notifications', {}, true],
    ['outlook', 'https://outlook.office365.com/mail/', 'clipboard-sanitized-write', {}, true],
    ['outlook', `${AAD}/common/login`, 'notifications', {}, false],
    ['outlook', OWA_CLOUD, 'media', { securityOrigin: 'https://outlook.cloud.microsoft/' }, false], // not listed for Outlook
    ['outlook-calendar', 'https://outlook.cloud.microsoft/calendar/', 'notifications', {}, true],
    ['teams', TEAMS, 'media', { securityOrigin: 'https://teams.microsoft.com/' }, true],
    ['teams', TEAMS, 'display-capture', { securityOrigin: 'https://teams.microsoft.com/' }, true],
    ['teams', TEAMS, 'notifications', {}, true],
    ['teams', TEAMS, 'clipboard-read', {}, true],
    ['teams', TEAMS, 'speaker-selection', {}, true],
    ['teams', TEAMS, 'fullscreen', {}, true],
    ['teams', 'https://teams.cloud.microsoft/v2/', 'media', { securityOrigin: 'https://teams.cloud.microsoft/' }, true],
    ['teams', 'https://teams.cloud.microsoft/v2/', 'display-capture', {}, true],
    ['teams', 'https://teams.live.com/v2/', 'media', { securityOrigin: 'https://teams.live.com/' }, true],
    // a same-app frame and a *.teams.microsoft.com frame inside Teams
    ['teams', TEAMS, 'media', { securityOrigin: 'https://teams.microsoft.com/', requestingUrl: 'https://teams.microsoft.com/v2/calling.html', isMainFrame: false }, true],
    ['teams', TEAMS, 'media', { requestingUrl: 'https://emea.teams.microsoft.com/tab.html', isMainFrame: false }, true],
    // Teams' CDN frames and third-party tabs: only the delegable ones (H1 trade-off)
    ['teams', TEAMS, 'media', { securityOrigin: 'https://statics.teams.cdn.office.net', isMainFrame: false }, false],
    ['teams', TEAMS, 'fullscreen', { requestingUrl: 'https://statics.teams.cdn.office.net/evergreen-assets/x.html', isMainFrame: false }, true],
    // sign-in pages and their frames: nothing
    ['teams', `${AAD}/organizations/login`, 'media', { securityOrigin: AAD }, false],
    ['teams', TEAMS, 'media', { securityOrigin: AAD, isMainFrame: false }, false],
    ['google-messages', MESSAGES, 'notifications', {}, true],
    ['google-messages', MESSAGES, 'media', { securityOrigin: 'https://messages.google.com/' }, true],
    ['google-messages', G_PWD, 'notifications', {}, false],
    ['gmail', 'https://mail.google.com/mail/u/0/', 'notifications', {}, true],
    ['google-calendar', 'https://calendar.google.com/calendar/u/0/r', 'notifications', {}, true],
  ];

  it.each(cases)('%s on %s: %s → %s', (app, page, permission, details, granted) => {
    const w = mainWindow(app);
    expect(w.navigate('load', page)).toMatchObject({ ok: true });
    expect(request(w, permission, details)).toBe(granted);
    if (details.isMainFrame !== false) expect(check(w, permission)).toBe(granted);
  });

  it('screen sharing in Teams: the main window on teams.microsoft.com or teams.cloud.microsoft, not a pop-out or a sign-in frame', async () => {
    const w = mainWindow('teams');
    w.navigate('load', TEAMS);
    expect(await shareScreen(w)).toBe(true);
    w.navigate('load', 'https://teams.cloud.microsoft/v2/');
    expect(await shareScreen(w)).toBe(true);
    expect(await shareScreen(w, `${AAD}/common/oauth2/v2.0/authorize?prompt=none`)).toBe(false);
    const { popup } = w.open('https://teams.cloud.microsoft/v2/?popout=chat');
    expect(popup).toBeDefined();
    expect(await shareScreen(popup!)).toBe(false); // calls stay in the main window (H1 trade-off)
    expect(request(popup!, 'media', { securityOrigin: 'https://teams.cloud.microsoft/' })).toBe(false);
    expect(request(popup!, 'fullscreen')).toBe(true);
  });

  it('the notification bridge: Outlook’s own pages yes, the sign-in pages before them no', () => {
    const outlook = getPreset('outlook')!;
    const ctx = { spec: { id: 'outlook', domains: [...outlook.domains!], authDomains: [] as string[] } } as unknown as AppContext;
    for (const url of [OWA, OWA_CLOUD, 'https://outlook.live.com/mail/0/', 'https://outlook.office365.com/mail/']) {
      expect(bridgeAllowedFor(new URL(url), outlook.domains!), url).toBe(true);
      expect(bridgeOriginAllowed(ctx, originOf(url), url), url).toBe(true);
    }
    for (const url of [AAD_PASSWORD, MSA_POST, ADFS, OKTA_SIGNIN, 'https://mysignins.microsoft.com/register']) {
      expect(bridgeAllowedFor(new URL(url), outlook.domains!), url).toBe(false);
      expect(bridgeOriginAllowed(ctx, originOf(url), url), url).toBe(false);
    }
  });
});

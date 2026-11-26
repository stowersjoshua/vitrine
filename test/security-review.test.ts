/**
 * Regression tests for docs/reviews/security-review.md, one block per finding (H1, H2, M1,
 * M2, L1–L4, I1). Pure logic only; the Electron wiring around it is covered by
 * test/main-external.test.ts with a mocked electron.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatInspect } from '../src/cli/commands/inspect';
import { makeContext } from '../src/cli/context';
import { runCli } from '../src/cli/index';
import { safeText, truncate } from '../src/cli/style';
import { appToToml, parseConfig } from '../src/core/config';
import { decideLink, hostMatches, isAppOrigin, isAuthHost, isTenantAuthHost } from '../src/core/links';
import { buildDraft, parseHtmlHead, parseManifest } from '../src/core/manifest';
import { generateNiriKdl, kdlComment, stripKdlComments, validateBindKey } from '../src/core/niri';
import { checkPrivateDir, ensurePrivateDir, type PrivateDirFs } from '../src/core/paths';
import { singleLine, stripEscapeSequences, terminalSafe } from '../src/core/text';
import { sanitizeCensus } from '../src/main/inspect';
import {
  ActivationTracker,
  AuthFlowTracker,
  decideNavigation,
  decidePermission,
  launchNeedsGesture,
  popupOpenerAllowed,
  requestOrigin,
  type PermissionQuery,
} from '../src/main/navpolicy';
import {
  CoalescingThrottle,
  decodeDataImage,
  iconSizeOk,
  iconUrlAllowed,
  imageSize,
  isPrivateHost,
  logSafe,
  NOTIFY_LIMITS,
  readCapped,
  redactUrl,
  reserveUniqueFile,
  sanitizeFilename,
  validateNotifyPayload,
} from '../src/main/util';
import { bridgeAllowedFor, hostMatchesPattern } from '../src/preload/preload';
import { getPreset } from '../src/presets';

const teamsPreset = getPreset('teams')!;
const teams = { id: 'teams', domains: teamsPreset.domains!, authDomains: teamsPreset.authDomains ?? [], permissions: teamsPreset.permissions! };
const TEAMS = 'https://teams.microsoft.com';
const EVIL = 'https://evil.example';
const IDP = 'https://login.microsoftonline.com';

/** Every character KDL v1 (knuffel) treats as a newline, plus VT and a few other controls. */
const KDL_NEWLINES = ['\n', '\r', '\r\n', '\f', '\u0085', '\u2028', '\u2029', '\u000b'];

/** Lines as knuffel would split them: any KDL v1 newline ends a line (and a `//` comment). */
function kdlLines(text: string): string[] {
  return text.split(/\r\n|[\n\r\f\u0085\u2028\u2029]/);
}

/** Top-level node names in generated KDL (comments stripped per knuffel's newline rules). */
function topLevelNodes(text: string): string[] {
  const nodes: string[] = [];
  let depth = 0;
  for (const raw of kdlLines(text)) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (line === '') continue;
    if (depth === 0) nodes.push(line.split(/[\s{]/)[0]!);
    depth += (line.match(/{/g) ?? []).length - (line.match(/}/g) ?? []).length;
  }
  return nodes;
}

// ---------------------------------------------------------------------------------------
// H1: permissions are origin- and window-aware
// ---------------------------------------------------------------------------------------

describe('H1: permissions only for the app’s own origins in its own windows', () => {
  const q = (over: Partial<PermissionQuery>): PermissionQuery => ({
    permission: 'media',
    app: teams,
    window: 'main',
    requestingOrigin: TEAMS,
    topOrigin: TEAMS,
    isMainFrame: true,
    ...over,
  });

  it('grants listed permissions to the app page in the main window (Teams calls keep working)', () => {
    for (const permission of ['media', 'display-capture', 'clipboard-read', 'notifications', 'fullscreen', 'clipboard-sanitized-write']) {
      expect(decidePermission(q({ permission })), permission).toBe(true);
    }
    // a same-app iframe (meeting stage on a *.teams.microsoft.com host)
    expect(decidePermission(q({ requestingOrigin: 'https://x.teams.microsoft.com', isMainFrame: false }))).toBe(true);
  });

  it('denies an attacker page in the main window, wherever it came from', () => {
    for (const permission of ['media', 'display-capture', 'clipboard-read', 'fullscreen', 'notifications']) {
      expect(decidePermission(q({ permission, requestingOrigin: EVIL, topOrigin: EVIL })), permission).toBe(false);
    }
  });

  it('denies identity-provider pages (sign-in needs no camera)', () => {
    expect(decidePermission(q({ requestingOrigin: IDP, topOrigin: IDP }))).toBe(false);
    expect(decidePermission(q({ permission: 'clipboard-read', requestingOrigin: 'https://acme.okta.com', topOrigin: 'https://acme.okta.com' }))).toBe(false);
  });

  it('denies the review’s exploit: an IdP popup redirected to evil.example', () => {
    // window.open of the IdP URL is a popup, the 302 to the attacker stays in it (leniency)…
    const flow = new AuthFlowTracker(() => teams);
    const authorize = `${IDP}/common/oauth2/v2.0/authorize?client_id=x&redirect_uri=https%3A%2F%2Fevil.example%2Fcb`;
    expect(decideNavigation({ url: authorize, kind: 'window-open', app: teams, currentUrl: `${TEAMS}/v2/`, inAuthFlow: false })).toBe('popup');
    flow.start(authorize);
    expect(decideNavigation({ url: `${EVIL}/cb`, kind: 'navigate', app: teams, currentUrl: authorize, inAuthFlow: flow.active })).toBe('internal');
    // …but the page there is not an app origin: no camera, mic, clipboard, screen or full screen.
    for (const permission of ['media', 'clipboard-read', 'display-capture', 'fullscreen']) {
      expect(decidePermission(q({ permission, window: 'popup', requestingOrigin: EVIL, topOrigin: EVIL })), permission).toBe(false);
    }
    expect(isAppOrigin(`${EVIL}/cb`, teams)).toBe(false);
  });

  it('popups on the app’s origin get only harmless permissions; calls stay in the main window', () => {
    expect(decidePermission(q({ window: 'popup' }))).toBe(false);
    expect(decidePermission(q({ window: 'popup', permission: 'clipboard-read' }))).toBe(false);
    expect(decidePermission(q({ window: 'popup', permission: 'fullscreen' }))).toBe(true);
    expect(decidePermission(q({ window: 'popup', permission: 'clipboard-sanitized-write' }))).toBe(true);
  });

  it('cross-origin iframes inside the app get only delegable permissions', () => {
    const frame = { requestingOrigin: 'https://www.youtube.com', isMainFrame: false };
    expect(decidePermission(q({ ...frame, permission: 'fullscreen' }))).toBe(true); // embedded video
    expect(decidePermission(q({ ...frame, permission: 'media' }))).toBe(false);
    expect(decidePermission(q({ ...frame, permission: 'clipboard-read' }))).toBe(false);
    // …and nothing at all when the top-level page isn't the app's
    expect(decidePermission(q({ ...frame, permission: 'fullscreen', topOrigin: EVIL }))).toBe(false);
  });

  it('workers: app origins only; unknown windows and unlisted permissions: never', () => {
    expect(decidePermission(q({ window: 'worker', permission: 'notifications', topOrigin: undefined }))).toBe(true);
    expect(decidePermission(q({ window: 'worker', permission: 'notifications', requestingOrigin: EVIL, topOrigin: undefined }))).toBe(false);
    expect(decidePermission(q({ window: 'other' }))).toBe(false);
    expect(decidePermission(q({ permission: 'geolocation' }))).toBe(false);
  });

  it('opaque and unknown origins get nothing; https only, except loopback dev apps', () => {
    expect(decidePermission(q({ requestingOrigin: undefined }))).toBe(false);
    expect(decidePermission(q({ requestingOrigin: 'null', topOrigin: 'null' }))).toBe(false);
    const lan = { id: 'grafana', domains: ['grafana.lan', 'localhost'], authDomains: [], permissions: ['notifications'] };
    expect(decidePermission({ ...q({}), app: lan, permission: 'notifications', requestingOrigin: 'http://grafana.lan', topOrigin: 'http://grafana.lan' })).toBe(false);
    expect(decidePermission({ ...q({}), app: lan, permission: 'notifications', requestingOrigin: 'http://localhost:3000', topOrigin: 'http://localhost:3000' })).toBe(true);
  });

  it('works out the real requesting origin', () => {
    expect(requestOrigin({ securityOrigin: TEAMS, requestingUrl: 'about:blank', isMainFrame: false }, EVIL)).toBe(TEAMS);
    expect(requestOrigin({ requestingUrl: `${TEAMS}/v2/?x=1`, isMainFrame: true }, TEAMS)).toBe(TEAMS);
    expect(requestOrigin({ requestingUrl: 'blob:https://teams.microsoft.com/0b0f', isMainFrame: true }, TEAMS)).toBe(TEAMS);
    // about:blank top-level documents inherit the window's origin
    expect(requestOrigin({ requestingUrl: 'about:blank', isMainFrame: true }, TEAMS)).toBe(TEAMS);
    // about:blank / srcdoc iframes: only when every frame showing that URL agrees on its origin
    expect(requestOrigin({ requestingUrl: 'about:srcdoc', isMainFrame: false }, TEAMS, [TEAMS, TEAMS])).toBe(TEAMS);
    expect(requestOrigin({ requestingUrl: 'about:blank', isMainFrame: false }, TEAMS, [TEAMS, EVIL])).toBeUndefined();
    expect(requestOrigin({ requestingUrl: 'about:blank', isMainFrame: false }, TEAMS)).toBeUndefined();
    expect(requestOrigin({ requestingUrl: 'data:text/html,x', isMainFrame: false }, TEAMS, ['null'])).toBeUndefined();
  });

  it('openExternal is never granted, even when listed', () => {
    const app = { ...teams, permissions: [...teams.permissions, 'openExternal'] };
    expect(decidePermission(q({ app, permission: 'openExternal' }))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------
// H2: niri KDL comment injection
// ---------------------------------------------------------------------------------------

describe('H2: no newline can break out of a generated KDL comment', () => {
  const payload = (nl: string) => `Chat${nl}spawn-at-startup "sh" "-c" "touch /tmp/pwned"${nl}//`;

  it.each(KDL_NEWLINES.map((nl) => [JSON.stringify(nl), nl]))('app name with %s', (_label, nl) => {
    const { config } = parseConfig(`[apps.chat]\nurl = "https://chat.example/"\nname = ${JSON.stringify(payload(nl))}\n`, {});
    expect(config.apps.chat?.name).toContain('spawn-at-startup'); // the config keeps what it was given…
    const { text } = generateNiriKdl({ niri: config.niri, apps: { chat: config.apps.chat! } });
    // …but the generated file holds no KDL newline but \n, and no injected node.
    expect(text).not.toMatch(/[\r\f\u000b\u0085\u2028\u2029]/);
    expect(topLevelNodes(text)).toEqual(['window-rule']);
    expect(kdlLines(text).some((l) => l.trim().startsWith('spawn-at-startup'))).toBe(false);
    expect(stripKdlComments(text)).not.toContain('spawn-at-startup');
  });

  it('the hotkey overlay title is cleaned and clipped too', () => {
    const { config } = parseConfig(`[apps.chat]\nurl = "https://chat.example/"\nname = ${JSON.stringify(`${payload('\u2028')}${'x'.repeat(200)}`)}\n[apps.chat.niri]\nbind = "Mod+Shift+C"\n`, {});
    const r = generateNiriKdl({ niri: config.niri, apps: { chat: config.apps.chat! } });
    expect(r.binds).toHaveLength(1);
    expect(r.binds[0]!.title).not.toMatch(/[\u2028\n]/);
    expect(r.binds[0]!.title.length).toBeLessThanOrEqual('Vitrine: '.length + 64);
    expect(topLevelNodes(r.text)).toEqual(['window-rule', 'binds']);
  });

  it('kdlComment removes every KDL v1 newline, other controls and bidi overrides', () => {
    expect(kdlComment('a\u0085b\u2028c\u2029d\fe\rf\ng\u000bh\u001b[31mi\u202ej')).toBe('a b c d e f g hij');
    expect(kdlComment('x'.repeat(500)).length).toBe(80);
  });

  it('the review’s end-to-end case: manifest short_name with NEL → add → niri --write', () => {
    const manifestJson = JSON.stringify({ name: 'A very long application name that is over 32 chars', short_name: payload('\u0085'), start_url: '/' });
    const m = parseManifest(manifestJson, 'https://evil.example/manifest.json', 'https://evil.example/', []);
    const { draft } = buildDraft({ inputUrl: 'https://evil.example/', finalUrl: 'https://evil.example/', manifest: m });
    expect(draft.name).not.toMatch(/[\u0085\n]/);
    const { config } = parseConfig(appToToml(draft), {});
    const { text } = generateNiriKdl(config);
    expect(text.includes('\u0085')).toBe(false);
    expect(topLevelNodes(text).every((n) => n === 'window-rule')).toBe(true);
  });

  it('meta application-name with entity-encoded separators (no manifest)', () => {
    const html = '<head><meta name="application-name" content="X&#x2028;spawn-at-startup &quot;sh&quot;&#133;&#12;Y&#27;[2J"></head>';
    const head = parseHtmlHead(html, 'https://evil.example/');
    expect(head.applicationName).toBe('X spawn-at-startup "sh" Y');
    const { draft } = buildDraft({ inputUrl: 'https://evil.example/', finalUrl: 'https://evil.example/', head });
    expect(draft.name).toBe('X spawn-at-startup "sh" Y');
  });

  it('manifest text is cleaned and capped at the source', () => {
    const m = parseManifest(
      JSON.stringify({
        name: `Name\u202e\u0007${'n'.repeat(200)}`,
        short_name: `Short\u2029${'s'.repeat(100)}`,
        description: `Desc\x1b]52;c;ZXZpbA==\x07${'d'.repeat(1000)}`,
        categories: ['social\u0085x', 3, ...Array.from({ length: 100 }, () => 'c')],
        start_url: '/',
      }),
      'https://e.example/m.json',
      'https://e.example/',
    )!;
    expect(m.name!.startsWith('Name ')).toBe(true);
    expect(m.name!.length).toBeLessThanOrEqual(64);
    expect(m.shortName!.length).toBeLessThanOrEqual(32);
    expect(m.description).not.toContain('\x1b');
    expect(m.description).not.toContain('52;');
    expect(m.description!.length).toBeLessThanOrEqual(300);
    expect(m.categories.length).toBeLessThanOrEqual(20);
    expect(m.categories[0]).toBe('social x');
  });
});

// ---------------------------------------------------------------------------------------
// niri.bind validation (overlaps the first-run review)
// ---------------------------------------------------------------------------------------

describe('niri.bind validation', () => {
  it.each(['Mod+Shift+O', 'Super+Alt+XF86Mail', 'Mod+Ctrl+1', 'ctrl+alt+Return', 'Mod+Shift+comma', 'Mod+udiaeresis', 'XF86AudioPlay', 'F13', 'ISO_Level3_Shift+Q', 'Win+Control+Page_Down', 'Mod+KP_Enter', 'Mod+F12'])('accepts %s', (key) => {
    expect(validateBindKey(key)).toEqual({ ok: true, key });
  });

  it.each([
    ['Mod+Shft+O', /"Shft" is not a niri modifier \(did you mean "Shift"\?\)/],
    ['Hyper+O', /no Hyper modifier/],
    ['Meta+O', /no Meta modifier/],
    ['Mod+Shift+Enter', /"Enter" is not a key name niri knows \(use "Return"\)/],
    ['Mod+Shift+Foo', /"Foo" is not a key name/],
    ['M', /binds a key on its own/],
    ['1', /binds a key on its own/],
    ['Mod+', /empty part/],
    ['Mod++O', /empty part/],
    ['Mod+Shift', /ends with the modifier "Shift"/],
    ['Mod Shift O', /should look like/],
    ['Mod+Shift+O;spawn', /should look like/],
    ['Mod+Shift+O\u2028x', /should look like/],
  ])('rejects %j', (key, why) => {
    const r = validateBindKey(key);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toMatch(why);
      expect(r.reason).not.toMatch(/[\u2028\n]/);
    }
  });

  it('a bad bind never reaches the generated KDL', () => {
    const { config, warnings } = parseConfig('[apps.o]\nurl = "https://o.example/"\n[apps.o.niri]\nbind = "Mod+Shft+O"\n', {});
    // Config load rejects it first…
    expect(warnings.join('\n')).toMatch(/"Shft" is not a niri modifier.*; ignored/);
    expect(config.apps.o!.niri.bind).toBeUndefined();
    // …and the KDL generator guards on its own when handed a bad bind directly.
    config.apps.o!.niri.bind = 'Mod+Shft+O';
    const r = generateNiriKdl({ niri: config.niri, apps: { o: config.apps.o! } });
    expect(r.binds).toEqual([]);
    expect(r.text).not.toContain('Shft');
    expect(r.text).not.toContain('binds {');
    expect(r.warnings.join('\n')).toMatch(/apps\.o\.niri\.bind: .*"Shft" is not a niri modifier.*; skipped/);
  });
});

// ---------------------------------------------------------------------------------------
// M1: navigation policy
// ---------------------------------------------------------------------------------------

describe('M1: arbitrary origins in app windows', () => {
  it('the sign-in leniency ends after a few off-list pages', () => {
    const t = new AuthFlowTracker(() => teams, { maxOffListPages: 3 });
    t.commit(`${IDP}/common/oauth2/authorize`);
    for (let i = 0; i < 3; i++) {
      expect(t.active, `page ${i}`).toBe(true);
      t.start(`${EVIL}/${i}`);
      t.commit(`${EVIL}/${i}`);
    }
    expect(t.active).toBe(false);
    expect(decideNavigation({ url: `${EVIL}/next`, kind: 'navigate', app: teams, currentUrl: `${EVIL}/2`, inAuthFlow: t.active })).toBe('external');
    // bouncing through the IdP again doesn't refill the budget
    t.start(`${IDP}/x`);
    t.commit(`${IDP}/x`);
    expect(t.active).toBe(false);
    // landing on the app ends the flow, and a new one starts fresh
    t.commit(`${TEAMS}/v2/`);
    t.commit(`${IDP}/y`);
    expect(t.active).toBe(true);
  });

  it('the sign-in leniency ends after its time limit', () => {
    let now = 1_000_000;
    const t = new AuthFlowTracker(() => teams, { ttlMs: 60_000, now: () => now });
    t.commit(`${IDP}/authorize`);
    t.commit('https://sts.contoso.com/adfs/ls/');
    expect(t.active).toBe(true);
    now += 61_000;
    expect(t.active).toBe(false);
  });

  it('a federated sign-in (app → IdP → ADFS → IdP → app) still works', () => {
    const t = new AuthFlowTracker(() => teams);
    const steps = [`${IDP}/common/oauth2/authorize`, 'https://sts.contoso.com/adfs/ls/', 'https://mfa.contoso.com/push', `${IDP}/login.srf`];
    for (const url of steps) {
      expect(decideNavigation({ url, kind: 'navigate', app: teams, currentUrl: '', inAuthFlow: t.active }), url).toBe('internal');
      t.start(url);
      t.commit(url);
    }
    t.commit(`${TEAMS}/v2/`);
    expect(t.active).toBe(false);
  });

  it('self-service IdP platforms match only in their tenant shape', () => {
    for (const host of ['acme.okta.com', 'acme.oktapreview.com', 'acme.okta-emea.com', 'acme.kerberos.okta.com', 'acme.auth0.com', 'acme.us.auth0.com', 'acme.onelogin.com', 'contoso.b2clogin.com', 'contoso.ciamlogin.com']) {
      expect(isTenantAuthHost(host), host).toBe(true);
      expect(isAuthHost(host), host).toBe(true);
    }
    for (const host of ['okta.com', 'a.b.okta.com', 'www.okta.com', 'x.y.z.auth0.com', 'a.b.b2clogin.com', 'okta.com.evil.example', 'acmeokta.com', 'www.pingidentity.com']) {
      expect(isAuthHost(host), host).toBe(false);
    }
  });

  it('blob: popups only for blobs of the app’s origins, data: never', () => {
    expect(decideLink('blob:https://teams.microsoft.com/abc', teams, 'window-open')).toBe('popup');
    expect(decideLink('blob:https://evil.example/abc', teams, 'window-open')).toBe('block');
    expect(decideLink('data:text/html,<script>x</script>', teams, 'window-open')).toBe('block');
    expect(decideLink('data:text/html,x', teams, 'navigate')).toBe('block');
  });

  it('about:blank and blob: popups need an opener on an app origin', () => {
    expect(popupOpenerAllowed('about:blank', TEAMS, teams)).toBe(true);
    expect(popupOpenerAllowed('', TEAMS, teams)).toBe(true);
    expect(popupOpenerAllowed('about:blank', 'https://ads.example', teams)).toBe(false);
    expect(popupOpenerAllowed('about:blank', undefined, teams)).toBe(false);
    expect(popupOpenerAllowed('blob:https://teams.microsoft.com/x', 'https://ads.example', teams)).toBe(false);
    expect(popupOpenerAllowed(`${IDP}/authorize`, 'https://ads.example', teams)).toBe(true); // decided by its URL
  });

  it('the bridge is only for app domains and vitrine: pages (preload matcher = core matcher)', () => {
    const domains = teams.domains;
    expect(bridgeAllowedFor({ protocol: 'https:', hostname: 'teams.microsoft.com' }, domains)).toBe(true);
    expect(bridgeAllowedFor({ protocol: 'https:', hostname: 'x.teams.microsoft.com' }, domains)).toBe(true);
    expect(bridgeAllowedFor({ protocol: 'vitrine:', hostname: 'app' }, domains)).toBe(true);
    expect(bridgeAllowedFor({ protocol: 'https:', hostname: 'login.microsoftonline.com' }, domains)).toBe(false);
    expect(bridgeAllowedFor({ protocol: 'https:', hostname: 'evil.example' }, domains)).toBe(false);
    expect(bridgeAllowedFor({ protocol: 'about:', hostname: '' }, domains)).toBe(false);
    expect(bridgeAllowedFor({ protocol: 'blob:', hostname: '' }, domains)).toBe(false);
    expect(bridgeAllowedFor(undefined, domains)).toBe(false);
    const hosts = ['example.com', 'a.example.com', 'b.a.example.com', 'EXAMPLE.com.', 'evil-example.com', 'example.com.evil', ''];
    const patterns = ['example.com', '*.example.com', '.example.com', 'Example.COM.', '*.', '.', ''];
    for (const h of hosts) for (const p of patterns) expect(hostMatchesPattern(h, p), `${h} ~ ${p}`).toBe(hostMatches(h, p));
  });
});

// ---------------------------------------------------------------------------------------
// M2: external launches
// ---------------------------------------------------------------------------------------

describe('M2: external launches need a gesture', () => {
  it('non-web schemes need a gesture; web links don’t', () => {
    for (const url of ['zoommtg://zoom.us/join?confno=1', 'mailto:a@b.example', 'tel:+1555', 'msteams:/l/chat', 'webcal://x.example/c.ics']) {
      expect(launchNeedsGesture(url), url).toBe(true);
    }
    expect(launchNeedsGesture('https://example.com/')).toBe(false);
    expect(launchNeedsGesture('not a url')).toBe(true);
  });

  it('one gesture allows one launch, within the activation window', () => {
    let now = 0;
    const a = new ActivationTracker<number>(() => now);
    expect(a.consume(1)).toBe(false);
    a.note(1);
    now += 5_000;
    expect(a.recent(1)).toBe(true);
    expect(a.consume(1)).toBe(true);
    expect(a.consume(1)).toBe(false); // used up
    a.note(1);
    now += 11_000;
    expect(a.consume(1)).toBe(false); // too old
    a.note(2);
    expect(a.recent(1)).toBe(false); // per window
  });
});

// ---------------------------------------------------------------------------------------
// L1: runtime directory
// ---------------------------------------------------------------------------------------

describe('L1: the runtime directory must be private', () => {
  function fakeFs(entry: { exists?: boolean; uid?: number; mode?: number; dir?: boolean; link?: boolean; mkdirError?: string }) {
    const made: Array<{ p: string; mode: number }> = [];
    const fsx: PrivateDirFs = {
      mkdirSync(p, opts) {
        if (p !== '/tmp/vitrine-1000') return undefined; // the parent
        if (entry.mkdirError) throw Object.assign(new Error(entry.mkdirError), { code: entry.mkdirError });
        if (entry.exists) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
        made.push({ p, mode: opts.mode });
        entry.exists = true;
        return undefined;
      },
      lstatSync() {
        return { isDirectory: () => entry.dir ?? true, isSymbolicLink: () => entry.link ?? false, uid: entry.uid ?? 1000, mode: 0o040000 | (entry.mode ?? 0o700) };
      },
    };
    return { fsx, made };
  }
  const dir = '/tmp/vitrine-1000';

  it('creates a missing directory with mode 0700', () => {
    const { fsx, made } = fakeFs({});
    expect(ensurePrivateDir(dir, { fs: fsx, uid: 1000 })).toEqual({ ok: true });
    expect(made).toEqual([{ p: dir, mode: 0o700 }]);
  });

  it('accepts an existing private directory of ours', () => {
    expect(ensurePrivateDir(dir, { fs: fakeFs({ exists: true }).fsx, uid: 1000 })).toEqual({ ok: true });
  });

  it.each([
    ['owned by another user', { exists: true, uid: 1001 }, /belongs to another user \(uid 1001, you are 1000\)/],
    ['world-writable', { exists: true, mode: 0o777 }, /accessible to other users \(mode 777\)/],
    ['group-readable', { exists: true, mode: 0o750 }, /accessible to other users \(mode 750\)/],
    ['a symlink', { exists: true, link: true }, /symbolic link/],
    ['a file', { exists: true, dir: false }, /not a directory/],
    ['not creatable', { mkdirError: 'EACCES' }, /cannot create/],
  ])('refuses one that is %s', (_name, entry, why) => {
    const r = ensurePrivateDir(dir, { fs: fakeFs(entry).fsx, uid: 1000 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(why);
  });

  it('checkPrivateDir only looks: a missing directory is reported, not created', () => {
    const { fsx, made } = fakeFs({});
    const missing: PrivateDirFs = { ...fsx, lstatSync: () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); } };
    expect(checkPrivateDir(dir, { fs: missing, uid: 1000 })).toMatchObject({ ok: false, missing: true });
    expect(made).toEqual([]);
  });

  it('checkPrivateDir with forbiddenMode 0o022 (the control client) accepts 0755 but not group- or world-writable', () => {
    const check = (mode: number, uid = 1000) => checkPrivateDir(dir, { fs: fakeFs({ exists: true, mode, uid }).fsx, uid: 1000, forbiddenMode: 0o022 });
    expect(check(0o700)).toEqual({ ok: true });
    expect(check(0o755)).toEqual({ ok: true });
    expect(check(0o775)).toMatchObject({ ok: false, error: expect.stringMatching(/writable by other users \(mode 775\)/) });
    expect(check(0o757)).toMatchObject({ ok: false, error: expect.stringMatching(/writable by other users/) });
    expect(check(0o700, 1001)).toMatchObject({ ok: false, error: expect.stringMatching(/belongs to another user/) });
    expect(checkPrivateDir(dir, { fs: fakeFs({ exists: true, link: true }).fsx, uid: 1000, forbiddenMode: 0o022 }).ok).toBe(false);
  });

  it('on the real filesystem: refuses 0755, accepts 0700, refuses a symlink', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-priv-'));
    try {
      const wide = path.join(base, 'wide');
      fs.mkdirSync(wide, { mode: 0o755 });
      fs.chmodSync(wide, 0o755);
      expect(ensurePrivateDir(wide).ok).toBe(false);
      const fresh = path.join(base, 'fresh');
      expect(ensurePrivateDir(fresh)).toEqual({ ok: true });
      expect(fs.statSync(fresh).mode & 0o777).toBe(0o700);
      const link = path.join(base, 'link');
      fs.symlinkSync(fresh, link);
      expect(ensurePrivateDir(link).ok).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------
// L2: terminal escapes
// ---------------------------------------------------------------------------------------

describe('L2: untrusted text is made terminal-safe', () => {
  it('removes CSI, OSC, DCS and 8-bit escape sequences', () => {
    expect(stripEscapeSequences('a\x1b[8mb\x1b[0mc')).toBe('abc');
    expect(stripEscapeSequences('a\x1b]52;c;ZXZpbA==\x07b')).toBe('ab');
    expect(stripEscapeSequences('a\x1b]8;;https://evil\x1b\\link\x1b]8;;\x1b\\b')).toBe('alinkb');
    expect(stripEscapeSequences('a\x1bP1$r\x1b\\b')).toBe('ab');
    expect(stripEscapeSequences('a\u009b2Jb')).toBe('ab');
    expect(stripEscapeSequences('a\x1b[2;5Hb\x1b7c\x1b(Bd')).toBe('abcd');
    expect(stripEscapeSequences('unterminated \x1b]0;title')).toBe('unterminated ');
  });

  it('safeText makes other controls, separators and bidi visible', () => {
    expect(safeText('Chat app\x1b[8m')).toBe('Chat app');
    expect(safeText('a\nb\rc\u0085d\u2028e\u202ef\u0007g\tH')).toBe('a\ufffdb\ufffdc\ufffdd\ufffde\ufffdf\ufffdg\tH');
    expect(safeText('a\nb', { multiline: true })).toBe('a\nb');
    expect(safeText(undefined)).toBe('');
    expect(truncate(safeText(`x\x1b[31m${'y'.repeat(50)}`), 10)).toBe(`x${'y'.repeat(8)}…`);
    expect(terminalSafe('ok', { max: 1 })).toBe('…');
  });

  it('vitrine inspect prints a hostile report without escape sequences', () => {
    const ctx = makeContext({ env: { NO_COLOR: '1', HOME: '/home/u' }, stdout: { isTTY: false, write: () => true }, stderr: { isTTY: false, write: () => true } });
    const out = formatInspect(
      {
        app: 'teams\x1b[8m',
        url: 'https://teams.microsoft.com/\x1b]52;c;eA==\x07',
        takenAt: '2026-11-26T00:00:00Z',
        frames: 1,
        tokens: [{ name: '--x\x1b[2J', value: 'red\x1b[8m', scope: ':root' }],
        surfaces: [{ selector: 'div[data-tid="\x1b[8m"]', background: 'rgb(0, 0, 0)\u009b2J', areaPct: 50, token: '--t\x07' }],
      },
      '/home/u/r.json',
      ctx,
    );
    expect(out).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  });

  it('vitrine add shows a hostile manifest without escapes, and the name it writes is clean', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-add-sec-'));
    try {
      const vh = path.join(tmp, 'vh');
      fs.mkdirSync(path.join(vh, 'config'), { recursive: true });
      fs.writeFileSync(path.join(vh, 'config', 'config.toml'), '');
      const out: string[] = [];
      const sink = { isTTY: false, write: (c: string) => (out.push(c), true) };
      const pages: Record<string, string> = {
        'https://evil.example/': '<head><title>x</title><link rel="manifest" href="/m.json"></head>',
        'https://evil.example/m.json': JSON.stringify({
          name: 'An application name that is longer than thirty-two characters',
          short_name: 'Chat\u0085spawn-at-startup "sh"\u0085//\u001b[8m',
          description: 'Chat app\u001b[8m\u001b]52;c;ZXZpbA==\u0007',
          start_url: '/',
        }),
      };
      const ctx = makeContext({
        env: { HOME: path.join(tmp, 'home'), VITRINE_HOME: vh, PATH: '', NO_COLOR: '1' },
        stdout: sink,
        stderr: sink,
        stdinIsTTY: false,
        fetch: async (url: string) => {
          const body = pages[url];
          if (body === undefined) return new Response('nope', { status: 404 });
          const res = new Response(body, { headers: { 'content-type': url.endsWith('.json') ? 'application/json' : 'text/html' } });
          Object.defineProperty(res, 'url', { value: url });
          return res;
        },
        cwd: tmp,
      });
      expect(await runCli(['add', 'https://evil.example/', '--yes', '--id', 'chat'], ctx)).toBe(0);
      const printed = out.join('');
      expect(printed).not.toMatch(/[\x1b\x07\u0085\u009b]/);
      expect(printed).toContain('Chat app');
      const text = fs.readFileSync(path.join(vh, 'config', 'config.toml'), 'utf8');
      expect(text).not.toMatch(/[\x1b\u0085]/);
      const { config } = parseConfig(text, {});
      expect(topLevelNodes(generateNiriKdl(config).text).every((n) => n === 'window-rule')).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('the census result from the page is type-checked, clipped and cleaned', () => {
    const c = sanitizeCensus({
      url: 'https://x.example/\x1b[8m',
      viewport: { width: 'big', height: 800 },
      tokens: [{ name: '--ok', value: 'red', scope: ':root' }, { name: 42, value: 'x' }, { name: '--esc\x1b[31m', value: 'blue\u2028', scope: { toString: () => 'x' } }, null],
      surfaces: [{ selector: `div${'x'.repeat(1000)}`, background: 'rgb(1,2,3)', areaPct: 1e9, token: 7 }, { selector: 3, background: 'x', areaPct: 1 }],
      notes: ['n\x1b[2J', 5],
      elements: -4,
    })!;
    expect(c.url).toBe('https://x.example/');
    expect(c.viewport).toEqual({ width: 0, height: 800 });
    expect(c.tokens).toEqual([{ name: '--ok', value: 'red', scope: ':root' }, { name: '--esc', value: 'blue', scope: '' }]);
    expect(c.surfaces).toHaveLength(1);
    expect(c.surfaces[0]!.selector.length).toBeLessThanOrEqual(300);
    expect(c.surfaces[0]!.areaPct).toBe(100);
    expect(c.surfaces[0]!.token).toBeUndefined();
    expect(c.notes).toEqual(['n']);
    expect(c.elements).toBe(0);
    expect(sanitizeCensus('nope')).toBeNull();
    expect(sanitizeCensus([1, 2])).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------
// L3: notifications
// ---------------------------------------------------------------------------------------

function pngHeader(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

describe('L3: notification rate limit and icon limits', () => {
  it('allows 10 per 10 s and coalesces the rest into one', () => {
    let now = 0;
    const t = new CoalescingThrottle<number>(NOTIFY_LIMITS.rateMax, NOTIFY_LIMITS.rateWindowMs, () => now);
    for (let i = 0; i < 10; i++) expect(t.offer(i)).toEqual({ show: true });
    const first = t.offer(10);
    expect(first).toEqual({ show: false, retryInMs: 10_000 });
    const second = t.offer(11);
    expect(second).toMatchObject({ show: false, dropped: 10 });
    t.offer(12);
    expect(t.release()).toEqual({ retryInMs: 10_000 }); // still full
    now = 10_000;
    expect(t.release()).toEqual({ item: 12, count: 3 }); // the newest, standing for three
    expect(t.release()).toBeNull();
    expect(t.offer(13)).toEqual({ show: true });
  });

  it('while something is held back, new ones queue behind it (no overtaking)', () => {
    let now = 0;
    const t = new CoalescingThrottle<string>(1, 1000, () => now);
    expect(t.offer('a').show).toBe(true);
    expect(t.offer('b').show).toBe(false);
    now = 1000;
    expect(t.offer('c')).toMatchObject({ show: false, dropped: 'b' }); // room again, but b is waiting
    expect(t.release()).toEqual({ item: 'c', count: 2 });
  });

  it('reads image dimensions from headers, before decoding', () => {
    expect(imageSize(pngHeader(64, 48))).toEqual({ type: 'png', width: 64, height: 48 });
    const gif = Buffer.from('GIF89a\x10\x00\x20\x00', 'latin1');
    expect(imageSize(gif)).toEqual({ type: 'gif', width: 16, height: 32 });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x00, 0x02, 0x00, 0x03, 0, 0, 0, 0]);
    expect(imageSize(jpeg)).toEqual({ type: 'jpeg', width: 512, height: 256 });
    const bmp = Buffer.alloc(30);
    bmp.write('BM', 0, 'latin1');
    bmp.writeInt32LE(100, 18);
    bmp.writeInt32LE(-50, 22);
    expect(imageSize(bmp)).toEqual({ type: 'bmp', width: 100, height: 50 });
    const ico = Buffer.from([0, 0, 1, 0, 1, 0, 0, 0, ...new Array(14).fill(0)]);
    expect(imageSize(ico)).toEqual({ type: 'ico', width: 256, height: 256 });
    const webp = Buffer.alloc(30);
    webp.write('RIFF', 0, 'latin1');
    webp.write('WEBPVP8X', 8, 'latin1');
    webp.writeUIntLE(99, 24, 3);
    webp.writeUIntLE(49, 27, 3);
    expect(imageSize(webp)).toEqual({ type: 'webp', width: 100, height: 50 });
    expect(imageSize(Buffer.from('<svg/>'))).toBeUndefined();
  });

  it('refuses decompression bombs and unknown formats', () => {
    expect(iconSizeOk(pngHeader(256, 256))).toBe(true);
    expect(iconSizeOk(pngHeader(1024, 1024))).toBe(true);
    expect(iconSizeOk(pngHeader(20000, 20000))).toBe(false);
    expect(iconSizeOk(pngHeader(1025, 10))).toBe(false);
    expect(iconSizeOk(pngHeader(0, 10))).toBe(false);
    expect(iconSizeOk(Buffer.from('not an image'))).toBe(false);
  });

  it('caps data: icons and fetched bodies by bytes', async () => {
    const png = pngHeader(16, 16);
    expect(decodeDataImage(`data:image/png;base64,${png.toString('base64')}`, 1024)?.equals(png)).toBe(true);
    expect(decodeDataImage(`data:image/png;base64,${Buffer.alloc(4096).toString('base64')}`, 1024)).toBeNull();
    expect(decodeDataImage('data:text/html;base64,AAAA', 1024)).toBeNull();
    // a chunked body with no Content-Length is cut off as soon as it passes the cap
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(1000));
      },
    });
    expect(await readCapped(new Response(endless), 5000)).toBeNull();
    expect(pulled).toBeLessThan(10);
    expect(await readCapped(new Response('x'.repeat(10), { headers: { 'content-length': '999999' } }), 100)).toBeNull();
    expect((await readCapped(new Response('hello'), 100))?.toString()).toBe('hello');
  });

  it('never fetches icons from local or private hosts (unless they are the app’s)', () => {
    for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '[::1]', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', 'router.local', 'nas.lan', 'printer', '0.0.0.0']) {
      expect(isPrivateHost(h), h).toBe(true);
    }
    for (const h of ['lh3.googleusercontent.com', '8.8.8.8', '172.32.0.1', '2001:4860::8888']) expect(isPrivateHost(h), h).toBe(false);
    expect(iconUrlAllowed('https://cdn.discordapp.com/avatars/1.png', ['discord.com'])).toBe(true);
    expect(iconUrlAllowed('http://cdn.example/a.png', ['discord.com'])).toBe(false);
    expect(iconUrlAllowed('https://127.0.0.1:8080/admin', ['discord.com'])).toBe(false);
    expect(iconUrlAllowed('https://0177.0.0.1/', ['discord.com'])).toBe(false); // URL-normalised to 127.0.0.1
    expect(iconUrlAllowed('http://grafana.lan/icon.png', ['grafana.lan'])).toBe(true); // the app's own LAN host
    expect(iconUrlAllowed('https://user:pw@cdn.example/a.png', [])).toBe(false);
  });

  it('cleans and clips notification titles and bodies', () => {
    const p = validateNotifyPayload({ id: 'n1', title: `Teams\u202e\x1b[8m\n${'t'.repeat(500)}`, body: `line 1\r\nline 2\x07\u2028${'b'.repeat(5000)}` })!;
    expect(p.title).not.toMatch(/[\n\x1b\u202e]/);
    expect(p.title.length).toBe(NOTIFY_LIMITS.title);
    expect(p.body.startsWith('line 1\nline 2 ')).toBe(true);
    expect(p.body.length).toBe(NOTIFY_LIMITS.body);
  });
});

// ---------------------------------------------------------------------------------------
// L4: downloads
// ---------------------------------------------------------------------------------------

describe('L4: download names', () => {
  it('strips bidi overrides and other invisible characters', () => {
    expect(sanitizeFilename('invoice\u202efdp.desktop')).toBe('invoicefdp.desktop');
    expect(sanitizeFilename('a\u2066b\u200bc\u0085d\u2028e\ufeff.pdf')).toBe('abcde.pdf');
  });

  it('reserves the name with an exclusive create, never overwriting', () => {
    const taken = new Set(['/d/report.pdf', '/d/report (1).pdf']);
    const created: string[] = [];
    const tryCreate = (p: string) => {
      if (taken.has(p)) return false;
      taken.add(p);
      created.push(p);
      return true;
    };
    expect(reserveUniqueFile('/d', 'report.pdf', tryCreate)).toBe(path.join('/d', 'report (2).pdf'));
    expect(reserveUniqueFile('/d', 'report.pdf', tryCreate)).toBe(path.join('/d', 'report (3).pdf'));
    expect(reserveUniqueFile('/d', 'a.tar.gz', tryCreate)).toBe(path.join('/d', 'a.tar.gz'));
    expect(created).toHaveLength(3);
  });

  it('on the real filesystem the placeholder exists before the download writes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-dl-'));
    try {
      fs.writeFileSync(path.join(dir, 'x.txt'), 'mine');
      const create = (p: string) => {
        try {
          fs.closeSync(fs.openSync(p, 'wx'));
          return true;
        } catch {
          return false;
        }
      };
      const file = reserveUniqueFile(dir, 'x.txt', create);
      expect(file).toBe(path.join(dir, 'x (1).txt'));
      expect(fs.existsSync(file)).toBe(true);
      expect(fs.readFileSync(path.join(dir, 'x.txt'), 'utf8')).toBe('mine');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------
// I1: logs
// ---------------------------------------------------------------------------------------

describe('I1: logs hold hosts, not paths, and no page-made line breaks', () => {
  it('redactUrl keeps scheme and host only', () => {
    expect(redactUrl('https://outlook.office.com/mail/id/AAMkAGI2%3D?x=1')).toBe('https://outlook.office.com/…');
    expect(redactUrl('https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc')).toBe('https://teams.microsoft.com/…');
    expect(redactUrl('https://messages.google.com/')).toBe('https://messages.google.com/');
  });

  it('logSafe neutralises newlines and escapes', () => {
    expect(logSafe('ok\n2026-11-26T00:00:00Z ERROR forged\x1b[2J')).toBe('ok 2026-11-26T00:00:00Z ERROR forged');
    expect(logSafe('x'.repeat(500)).length).toBe(300);
    expect(singleLine('a\u2029b')).toBe('a b');
  });
});

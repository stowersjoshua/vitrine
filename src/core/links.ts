/**
 * Where should a link go? Host matching and the navigation policy shared by the Electron
 * `will-navigate` / `setWindowOpenHandler` hooks (src/main/navigation.ts).
 */
import type { AppSpec, LinkDecision } from './types';

/** `navigate`: the page is navigating its own window. `window-open`: window.open / target=_blank. */
export type LinkKind = 'navigate' | 'window-open';

/** The fields of an app that the link policy looks at. A full AppSpec fits. */
export type LinkPolicyApp = Pick<AppSpec, 'id' | 'domains' | 'authDomains'>;

/** Id of the built-in Theme Lab, the only app allowed to load `vitrine:` URLs. */
export const LAB_APP_ID = 'lab';
/** Scheme (with colon, as in `URL.protocol`) served by Vitrine itself for bundled pages. */
export const VITRINE_SCHEME = 'vitrine:';

/**
 * Identity providers that every app may navigate through (SSO redirects) and open as an
 * in-app popup (OAuth). Deliberately limited to hosts that only serve sign-in pages: a
 * general-purpose host here (github.com, facebook.com…) would make ordinary links to it open
 * inside the app instead of the browser. Company-specific IdPs (ADFS, Keycloak, `sso.example.com`)
 * go in an app's `auth-domains`.
 */
export const COMMON_AUTH_DOMAINS: readonly string[] = Object.freeze([
  // Microsoft Entra ID / Microsoft account
  '.login.microsoftonline.com', // login. + device.login.
  'login.microsoft.com',
  'login.windows.net',
  'login.live.com',
  'account.live.com',
  'signup.live.com',
  'aadcdn.msauth.net',
  '*.msauth.net',
  '*.msftauth.net',
  'autologon.microsoftazuread-sso.com', // seamless SSO
  'mysignins.microsoft.com', // MFA "more information required" registration
  'account.activedirectory.windowsazure.com', // legacy MFA setup
  'login.microsoftonline.us', // GCC High / DoD
  'login.partner.microsoftonline.cn', // 21Vianet
  '*.b2clogin.com', // Entra B2C
  '*.ciamlogin.com', // Entra External ID
  // Google
  'accounts.google.com',
  'accounts.youtube.com', // cookie hop during Google sign-in
  'gds.google.com', // sign-in interstitials (recovery info, passkey prompts)
  // Apple
  'appleid.apple.com',
  'idmsa.apple.com',
  // Third-party identity providers
  '*.okta.com',
  '*.oktapreview.com',
  '*.okta-emea.com',
  '*.okta-gov.com',
  '*.duosecurity.com',
  '*.onelogin.com',
  '*.auth0.com',
  '*.pingone.com',
  '*.pingone.eu',
  '*.pingone.asia',
  '*.pingone.ca',
  '*.pingidentity.com',
  'sso.jumpcloud.com',
  'console.jumpcloud.com',
  '*.idaptive.app', // CyberArk Identity
  '*.securid.com', // RSA SecurID Cloud
]);

/**
 * Schemes that are handed to the default handler (xdg-open). Anything decideLink calls
 * 'external' must still pass {@link isSafeExternal} before it reaches xdg-open.
 */
export const SAFE_EXTERNAL_SCHEMES: readonly string[] = Object.freeze([
  'http:',
  'https:',
  'mailto:',
  'tel:',
  'sms:',
  'callto:',
  'sip:',
  'sips:',
  'webcal:',
  'webcals:',
  'msteams:',
  'ms-outlook:',
  'ms-word:',
  'ms-excel:',
  'ms-powerpoint:',
  'ms-onenote:',
  'onenote:',
  'zoommtg:',
  'zoomus:',
  'slack:',
  'discord:',
  'whatsapp:',
  'tg:',
  'skype:',
  'spotify:',
  'matrix:',
]);

/** Schemes that are never followed: script, local files, browser internals, sockets. */
const BLOCKED_SCHEMES = new Set([
  'javascript:',
  'vbscript:',
  'file:',
  'filesystem:',
  'chrome:',
  'chrome-extension:',
  'chrome-untrusted:',
  'chrome-search:',
  'chrome-devtools:',
  'devtools:',
  'view-source:',
  'ws:',
  'wss:',
  'resource:',
  'moz-extension:',
]);

/** Lower-case, trimmed, without trailing dots. */
export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.+$/, '');
}

/**
 * Does `host` match `pattern`?
 *   "example.com"    exactly example.com
 *   "*.example.com"  any subdomain, but not example.com itself
 *   ".example.com"   example.com and any subdomain
 * Case-insensitive; trailing dots on either side are ignored.
 */
export function hostMatches(host: string, pattern: string): boolean {
  const h = normalizeHost(host);
  const p = normalizeHost(pattern);
  if (h === '' || p === '') return false;
  if (p.startsWith('*.')) {
    const suffix = p.slice(1); // ".example.com"
    return suffix.length > 1 && h.length > suffix.length && h.endsWith(suffix);
  }
  if (p.startsWith('.')) {
    const base = p.slice(1);
    return base !== '' && (h === base || h.endsWith(p));
  }
  return h === p;
}

export function hostMatchesAny(host: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => hostMatches(host, p));
}

/** Is `host` an identity provider for this app (its auth-domains or the common list)? */
export function isAuthHost(host: string, app?: Pick<AppSpec, 'authDomains'>): boolean {
  return hostMatchesAny(host, app?.authDomains ?? []) || hostMatchesAny(host, COMMON_AUTH_DOMAINS);
}

function parse(url: string | URL): URL | null {
  if (url instanceof URL) return url;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/**
 * Decide what to do with a navigation or window.open request.
 *
 *   unparseable, javascript:, file:, browser-internal schemes   → block
 *   data:, blob:                                               → internal (navigate) / popup (window-open)
 *   about:blank                                                → internal (navigate) / popup (window-open)
 *   vitrine:                                                   → like an in-app host, for the lab app only
 *   http(s) on app.domains                                     → internal / popup ("pop out" windows)
 *   http(s) on app.authDomains or COMMON_AUTH_DOMAINS          → internal (SSO redirect) / popup (OAuth)
 *   any other http(s), mailto:, tel:, msteams:, zoommtg:, …    → external
 *
 * 'external' only says the app should not handle it; check {@link isSafeExternal} before
 * passing the URL to xdg-open.
 */
export function decideLink(url: string | URL, app: LinkPolicyApp, kind: LinkKind): LinkDecision {
  const u = parse(url);
  if (!u) return 'block';
  const inApp: LinkDecision = kind === 'navigate' ? 'internal' : 'popup';
  const scheme = u.protocol.toLowerCase();

  if (scheme === 'http:' || scheme === 'https:') {
    if (hostMatchesAny(u.hostname, app.domains)) return inApp;
    if (isAuthHost(u.hostname, app)) return inApp;
    return 'external';
  }
  if (scheme === 'data:' || scheme === 'blob:') return inApp;
  if (scheme === 'about:') {
    if (u.pathname === 'blank') return inApp;
    if (u.pathname === 'srcdoc' && kind === 'navigate') return 'internal';
    return 'block';
  }
  if (scheme === VITRINE_SCHEME) return app.id === LAB_APP_ID ? inApp : 'block';
  if (BLOCKED_SCHEMES.has(scheme)) return 'block';
  return 'external';
}

/** May this URL be passed to xdg-open? Only http(s) with a host, mail/phone, and known app schemes. */
export function isSafeExternal(url: string | URL): boolean {
  const u = parse(url);
  if (!u) return false;
  const scheme = u.protocol.toLowerCase();
  if (!SAFE_EXTERNAL_SCHEMES.includes(scheme)) return false;
  if (scheme === 'http:' || scheme === 'https:') return u.hostname !== '';
  return true;
}

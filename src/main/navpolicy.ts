/**
 * Navigation policy on top of core/links.ts decideLink(), with the two things a window needs
 * that a single URL can't tell:
 *
 * 1. **Vitrine's own pages.** decideLink() blocks `vitrine:` for every app except the Theme
 *    Lab, which keeps remote pages away from them. The offline and About pages
 *    (`vitrine://app/…`) are loaded by the main process with loadURL (no will-navigate), and
 *    may link among themselves; anything else stays blocked.
 *
 * 2. **Federated sign-in.** An app's sign-in can bounce through hosts nobody listed: a
 *    company ADFS or PingFederate behind login.microsoftonline.com, for example. Once a window
 *    is on an identity-provider page (auth-domains or COMMON_AUTH_DOMAINS), https navigations
 *    and redirects stay in the window until it lands back on one of the app's own domains.
 *    Without this, a federated tenant's login would be thrown out to the browser.
 *
 * Pure (no electron), unit-tested in test/main-navpolicy.test.ts.
 */
import type { LinkDecision } from '../core/types';
import { decideLink, hostMatchesAny, isAuthHost, LAB_APP_ID, VITRINE_SCHEME, type LinkKind, type LinkPolicyApp } from '../core/links';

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

/**
 * Tracks whether a window is in a sign-in flow. Feed it main-frame events:
 * `start` (did-start-navigation, cross-document), `redirect` (will-redirect, after allowing
 * it) and `commit` (did-navigate).
 */
export class AuthFlowTracker {
  /** The committed main-frame document is part of a sign-in flow. */
  private onIdp = false;
  /** The navigation in progress started on, or redirected through, an identity provider. */
  private chain = false;

  constructor(private readonly app: () => LinkPolicyApp) {}

  get active(): boolean {
    return this.onIdp || this.chain;
  }

  private isIdp(url: string): boolean {
    const u = parse(url);
    return !!u && isHttp(u) && isAuthHost(u.hostname, this.app());
  }

  start(url: string): void {
    this.chain = this.onIdp || this.isIdp(url);
  }

  redirect(url: string): void {
    if (this.isIdp(url)) this.chain = true;
  }

  commit(url: string): void {
    this.chain = false;
    const u = parse(url);
    if (!u || !isHttp(u)) return; // vitrine:, about:, data: pages keep the current state
    if (hostMatchesAny(u.hostname, this.app().domains)) this.onIdp = false;
    else if (isAuthHost(u.hostname, this.app())) this.onIdp = true;
    // Any other host can only have been reached through the sign-in leniency: stay in the flow.
  }
}

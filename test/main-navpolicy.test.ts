import { describe, expect, it } from 'vitest';
import { AuthFlowTracker, closeAfterHandoff, decideNavigation, HANDOFF_POPUP_MS, type HandoffQuery, type NavigationInput } from '../src/main/navpolicy';

const outlook = { id: 'outlook', domains: ['outlook.office.com'], authDomains: [] as string[] };
const lab = { id: 'lab', domains: ['lab'], authDomains: [] as string[] };

function nav(over: Partial<NavigationInput>): NavigationInput {
  return { url: '', kind: 'navigate', app: outlook, currentUrl: 'https://outlook.office.com/mail/', inAuthFlow: false, ...over };
}

describe('decideNavigation', () => {
  it('follows decideLink for ordinary URLs', () => {
    expect(decideNavigation(nav({ url: 'https://outlook.office.com/mail/inbox' }))).toBe('internal');
    expect(decideNavigation(nav({ url: 'https://example.com/' }))).toBe('external');
    expect(decideNavigation(nav({ url: 'javascript:alert(1)' }))).toBe('block');
    expect(decideNavigation(nav({ url: 'https://example.com/', kind: 'window-open' }))).toBe('external');
    expect(decideNavigation(nav({ url: 'https://outlook.office.com/x', kind: 'window-open' }))).toBe('popup');
  });

  it('keeps remote pages away from vitrine://', () => {
    expect(decideNavigation(nav({ url: 'vitrine://app/offline.html' }))).toBe('block');
    expect(decideNavigation(nav({ url: 'vitrine://lab/index.html' }))).toBe('block');
  });

  it("lets Vitrine's own pages navigate among vitrine://app pages", () => {
    const from = 'vitrine://app/offline.html?url=x';
    expect(decideNavigation(nav({ url: 'vitrine://app/about.html', currentUrl: from }))).toBe('internal');
    expect(decideNavigation(nav({ url: 'vitrine://lab/index.html', currentUrl: from }))).toBe('block');
    expect(decideNavigation(nav({ url: 'vitrine://app/about.html', currentUrl: from, kind: 'window-open' }))).toBe('block');
    // and the offline page's retry goes back to the app
    expect(decideNavigation(nav({ url: 'https://outlook.office.com/mail/', currentUrl: from }))).toBe('internal');
  });

  it('defers to decideLink for the lab app', () => {
    expect(decideNavigation(nav({ app: lab, url: 'vitrine://lab/fluent.html', currentUrl: 'vitrine://lab/index.html' }))).toBe('internal');
  });

  it('keeps https in the window during a sign-in flow only', () => {
    const adfs = 'https://sts.contoso.com/adfs/ls/?wa=wsignin1.0';
    expect(decideNavigation(nav({ url: adfs }))).toBe('external');
    expect(decideNavigation(nav({ url: adfs, inAuthFlow: true }))).toBe('internal');
    expect(decideNavigation(nav({ url: 'http://sts.contoso.com/', inAuthFlow: true }))).toBe('external');
    expect(decideNavigation(nav({ url: adfs, inAuthFlow: true, kind: 'window-open' }))).toBe('external');
  });
});

describe('AuthFlowTracker', () => {
  it('enters on an identity provider and leaves on the app', () => {
    const t = new AuthFlowTracker(() => outlook);
    expect(t.active).toBe(false);
    t.start('https://outlook.office.com/mail/');
    expect(t.active).toBe(false);
    t.redirect('https://login.microsoftonline.com/common/oauth2/authorize');
    expect(t.active).toBe(true); // a redirect chain through the IdP may continue to a federated host
    t.commit('https://login.microsoftonline.com/common/oauth2/authorize');
    expect(t.active).toBe(true);
    t.start('https://sts.contoso.com/adfs/ls/');
    t.commit('https://sts.contoso.com/adfs/ls/');
    expect(t.active).toBe(true); // on the federated IdP: still in the flow
    t.start('https://login.microsoftonline.com/login.srf');
    t.commit('https://login.microsoftonline.com/login.srf');
    t.start('https://outlook.office.com/mail/');
    t.commit('https://outlook.office.com/mail/');
    expect(t.active).toBe(false);
  });

  it('is not fooled by an external page outside a flow', () => {
    const t = new AuthFlowTracker(() => outlook);
    t.start('https://example.com/');
    expect(t.active).toBe(false);
    t.commit('https://example.com/');
    expect(t.active).toBe(false);
  });

  it('keeps its state across vitrine:// error pages', () => {
    const t = new AuthFlowTracker(() => outlook);
    t.commit('https://login.microsoftonline.com/x');
    t.commit('vitrine://app/offline.html?url=…');
    expect(t.active).toBe(true);
  });
});

describe('closeAfterHandoff', () => {
  const safelinks = 'https://statics.gov.teams.microsoft.us/evergreen-assets/safelinks/2/atp-safelinks.html';
  const q = (over: Partial<HandoffQuery>): HandoffQuery => ({ role: 'popup', currentUrl: safelinks, touched: false, ageMs: 1500, ...over });

  it("closes Teams' 'Verifying link' popup once it has sent the link on", () => {
    expect(closeAfterHandoff(q({}))).toBe(true);
  });

  it('closes a popup that never showed anything', () => {
    expect(closeAfterHandoff(q({ currentUrl: 'about:blank', touched: true, ageMs: 60_000 }))).toBe(true);
    expect(closeAfterHandoff(q({ currentUrl: '', role: 'aux' }))).toBe(true);
  });

  it('keeps a popup the user has clicked or typed in (a link they followed)', () => {
    expect(closeAfterHandoff(q({ touched: true }))).toBe(false);
  });

  it('keeps older popups: sign-in windows, pop-out chats', () => {
    expect(closeAfterHandoff(q({ ageMs: HANDOFF_POPUP_MS }))).toBe(false);
    expect(closeAfterHandoff(q({ ageMs: 5 * 60_000 }))).toBe(false);
  });

  it('never closes the main window or an auxiliary page that shows something', () => {
    expect(closeAfterHandoff(q({ role: 'main' }))).toBe(false);
    expect(closeAfterHandoff(q({ role: 'main', currentUrl: 'about:blank' }))).toBe(false);
    expect(closeAfterHandoff(q({ role: 'aux' }))).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import {
  COMMON_AUTH_DOMAINS,
  decideLink,
  hostMatches,
  hostMatchesAny,
  isAuthHost,
  isSafeExternal,
  LAB_APP_ID,
  type LinkPolicyApp,
} from '../src/core/links';
import { getPreset } from '../src/presets';

describe('hostMatches', () => {
  it('matches exact hosts', () => {
    expect(hostMatches('outlook.office.com', 'outlook.office.com')).toBe(true);
    expect(hostMatches('outlook.office.com', 'office.com')).toBe(false);
    expect(hostMatches('office.com', 'outlook.office.com')).toBe(false);
  });

  it('"*.example.com" matches subdomains only', () => {
    expect(hostMatches('a.example.com', '*.example.com')).toBe(true);
    expect(hostMatches('a.b.example.com', '*.example.com')).toBe(true);
    expect(hostMatches('example.com', '*.example.com')).toBe(false);
  });

  it('".example.com" matches the domain and subdomains', () => {
    expect(hostMatches('example.com', '.example.com')).toBe(true);
    expect(hostMatches('a.example.com', '.example.com')).toBe(true);
    expect(hostMatches('a.b.example.com', '.example.com')).toBe(true);
  });

  it('does not match look-alike suffixes', () => {
    expect(hostMatches('evilexample.com', '*.example.com')).toBe(false);
    expect(hostMatches('evilexample.com', '.example.com')).toBe(false);
    expect(hostMatches('example.com.evil.net', '.example.com')).toBe(false);
    expect(hostMatches('example.com.evil.net', 'example.com')).toBe(false);
  });

  it('is case-insensitive and ignores trailing dots', () => {
    expect(hostMatches('Outlook.Office.COM', 'outlook.office.com')).toBe(true);
    expect(hostMatches('outlook.office.com.', 'outlook.office.com')).toBe(true);
    expect(hostMatches('outlook.office.com', 'Outlook.Office.com.')).toBe(true);
    expect(hostMatches('A.Example.com.', '*.EXAMPLE.com')).toBe(true);
  });

  it('never matches empty or degenerate patterns', () => {
    expect(hostMatches('', 'example.com')).toBe(false);
    expect(hostMatches('example.com', '')).toBe(false);
    expect(hostMatches('example.com', '*.')).toBe(false);
    expect(hostMatches('example.com', '.')).toBe(false);
    expect(hostMatches('example.com', '*')).toBe(false);
  });

  it('hostMatchesAny', () => {
    expect(hostMatchesAny('b.com', ['a.com', 'b.com'])).toBe(true);
    expect(hostMatchesAny('c.com', ['a.com', 'b.com'])).toBe(false);
    expect(hostMatchesAny('c.com', [])).toBe(false);
  });
});

const outlook: LinkPolicyApp = {
  id: 'outlook',
  domains: ['outlook.office.com', 'outlook.office365.com'],
  authDomains: ['sso.contoso.com'],
};

describe('decideLink: http(s)', () => {
  it('keeps in-app hosts in the window', () => {
    expect(decideLink('https://outlook.office.com/mail/inbox', outlook, 'navigate')).toBe('internal');
    expect(decideLink('http://outlook.office365.com/', outlook, 'navigate')).toBe('internal');
  });

  it('window.open on an in-app host is a popup (Outlook "pop out")', () => {
    expect(decideLink('https://outlook.office.com/mail/deeplink/compose', outlook, 'window-open')).toBe('popup');
  });

  it('sends other hosts to the browser', () => {
    expect(decideLink('https://example.com/', outlook, 'navigate')).toBe('external');
    expect(decideLink('https://example.com/', outlook, 'window-open')).toBe('external');
    expect(decideLink('https://contoso.sharepoint.com/doc.docx', outlook, 'window-open')).toBe('external');
  });

  it('allows SSO hosts: internal for redirects, popup for window.open', () => {
    expect(decideLink('https://login.microsoftonline.com/common/oauth2', outlook, 'navigate')).toBe('internal');
    expect(decideLink('https://login.microsoftonline.com/common/oauth2', outlook, 'window-open')).toBe('popup');
    expect(decideLink('https://device.login.microsoftonline.com/', outlook, 'navigate')).toBe('internal');
    expect(decideLink('https://accounts.google.com/o/oauth2/v2/auth', outlook, 'window-open')).toBe('popup');
    expect(decideLink('https://contoso.okta.com/app/sso', outlook, 'navigate')).toBe('internal');
    expect(decideLink('https://api-1234.duosecurity.com/frame', outlook, 'navigate')).toBe('internal');
  });

  it('uses the app\'s own authDomains', () => {
    expect(decideLink('https://sso.contoso.com/adfs/ls', outlook, 'navigate')).toBe('internal');
    expect(decideLink('https://sso.contoso.com/adfs/ls', outlook, 'window-open')).toBe('popup');
    expect(decideLink('https://sso.contoso.com/adfs/ls', { ...outlook, authDomains: [] }, 'navigate')).toBe('external');
  });

  it('is not fooled by userinfo or look-alike hosts', () => {
    expect(decideLink('https://outlook.office.com@evil.example/', outlook, 'navigate')).toBe('external');
    expect(decideLink('https://outlook.office.com.evil.example/', outlook, 'navigate')).toBe('external');
    expect(decideLink('https://evil-outlook.office.com.example/', outlook, 'navigate')).toBe('external');
  });

  it('accepts URL objects and odd casing', () => {
    expect(decideLink(new URL('HTTPS://OUTLOOK.OFFICE.COM/'), outlook, 'navigate')).toBe('internal');
  });
});

describe('decideLink: other schemes', () => {
  it('blocks unparseable input', () => {
    expect(decideLink('not a url', outlook, 'navigate')).toBe('block');
    expect(decideLink('', outlook, 'window-open')).toBe('block');
    expect(decideLink('//outlook.office.com/', outlook, 'navigate')).toBe('block');
  });

  it('hands app schemes to the OS', () => {
    for (const url of [
      'mailto:ada@example.com',
      'tel:+15551234567',
      'sms:+15551234567',
      'msteams:/l/meetup-join/19%3ameeting',
      'ms-outlook://emails',
      'zoommtg://zoom.us/join?confno=123',
      'slack://open',
      'webcal://example.com/cal.ics',
      'someunknownapp:thing',
    ]) {
      expect(decideLink(url, outlook, 'navigate'), url).toBe('external');
      expect(decideLink(url, outlook, 'window-open'), url).toBe('external');
    }
  });

  it('blocks javascript:, file: and browser internals', () => {
    for (const url of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'file:///etc/passwd',
      'chrome://settings',
      'devtools://devtools/bundled/inspector.html',
      'view-source:https://outlook.office.com/',
      'about:config',
    ]) {
      expect(decideLink(url, outlook, 'navigate'), url).toBe('block');
      expect(decideLink(url, outlook, 'window-open'), url).toBe('block');
    }
  });

  it("blob: URLs of the app's origins are in-app; other blob: and every data: URL are blocked (security review M1)", () => {
    expect(decideLink('data:application/pdf;base64,AAAA', outlook, 'navigate')).toBe('block');
    expect(decideLink('data:image/png;base64,AAAA', outlook, 'window-open')).toBe('block');
    expect(decideLink('blob:https://outlook.office.com/0b0f2c0e-1d1d', outlook, 'navigate')).toBe('internal');
    expect(decideLink('blob:https://outlook.office.com/0b0f2c0e-1d1d', outlook, 'window-open')).toBe('popup');
    expect(decideLink('blob:https://evil.example/0b0f2c0e-1d1d', outlook, 'window-open')).toBe('block');
    expect(decideLink('blob:https://evil.example/0b0f2c0e-1d1d', outlook, 'navigate')).toBe('block');
    expect(decideLink('blob:https://login.microsoftonline.com/0b0f', outlook, 'window-open')).toBe('block');
    expect(decideLink('blob:null/0b0f', outlook, 'window-open')).toBe('block');
  });

  it('about:blank window.open is a popup (print and auth flows)', () => {
    expect(decideLink('about:blank', outlook, 'window-open')).toBe('popup');
    expect(decideLink('about:blank#print', outlook, 'window-open')).toBe('popup');
    expect(decideLink('about:blank', outlook, 'navigate')).toBe('internal');
    expect(decideLink('about:srcdoc', outlook, 'navigate')).toBe('internal');
  });

  it('allows vitrine: only for the lab app', () => {
    const lab: LinkPolicyApp = { id: LAB_APP_ID, domains: ['lab'], authDomains: [] };
    expect(decideLink('vitrine://lab/index.html', lab, 'navigate')).toBe('internal');
    expect(decideLink('vitrine://lab/fluent.html', lab, 'window-open')).toBe('popup');
    expect(decideLink('vitrine://lab/index.html', outlook, 'navigate')).toBe('block');
    expect(decideLink('vitrine://lab/index.html', outlook, 'window-open')).toBe('block');
  });
});

describe('decideLink with the built-in presets', () => {
  const app = (id: string): LinkPolicyApp => {
    const p = getPreset(id)!;
    return { id: p.id, domains: p.domains ?? [], authDomains: p.authDomains ?? [] };
  };

  it('Outlook safe links and SharePoint documents open in the browser', () => {
    expect(
      decideLink('https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com', app('outlook'), 'window-open'),
    ).toBe('external');
    expect(decideLink('https://contoso-my.sharepoint.com/personal/x', app('outlook'), 'window-open')).toBe('external');
    expect(decideLink('https://outlook.cloud.microsoft/mail/', app('outlook'), 'navigate')).toBe('internal');
  });

  it('Teams keeps its own hosts and regional subdomains', () => {
    expect(decideLink('https://teams.microsoft.com/v2/', app('teams'), 'navigate')).toBe('internal');
    expect(decideLink('https://emea.teams.microsoft.com/', app('teams'), 'navigate')).toBe('internal');
    expect(decideLink('https://teams.cloud.microsoft/', app('teams'), 'navigate')).toBe('internal');
  });

  it('Google Messages sends links in messages to the browser', () => {
    expect(decideLink('https://messages.google.com/web/conversations/12', app('google-messages'), 'navigate')).toBe(
      'internal',
    );
    expect(decideLink('https://www.youtube.com/watch?v=x', app('google-messages'), 'window-open')).toBe('external');
    expect(decideLink('https://www.google.com/url?q=https://example.com', app('gmail'), 'window-open')).toBe('external');
  });

  it('Slack workspace subdomains stay in-app; the link redirector does not', () => {
    expect(decideLink('https://acme.slack.com/signin', app('slack'), 'navigate')).toBe('internal');
    expect(decideLink('https://slack.com/signin', app('slack'), 'navigate')).toBe('internal');
    expect(decideLink('https://slack-redir.net/link?url=x', app('slack'), 'window-open')).toBe('external');
  });

  it('Discord attachments open in the browser', () => {
    expect(decideLink('https://cdn.discordapp.com/attachments/1/2/x.png', app('discord'), 'window-open')).toBe(
      'external',
    );
  });
});

describe('COMMON_AUTH_DOMAINS', () => {
  it('covers the major identity providers', () => {
    for (const host of [
      'login.microsoftonline.com',
      'login.microsoft.com',
      'login.live.com',
      'account.live.com',
      'aadcdn.msauth.net',
      'logincdn.msauth.net',
      'accounts.google.com',
      'acme.okta.com',
      'acme.oktapreview.com',
      'api-xyz.duosecurity.com',
      'acme.onelogin.com',
      'acme.auth0.com',
      'auth.pingone.com',
      'sso.connect.pingidentity.com',
      'appleid.apple.com',
    ]) {
      expect(isAuthHost(host), host).toBe(true);
    }
  });

  it('does not include general-purpose hosts', () => {
    for (const host of ['google.com', 'www.google.com', 'microsoft.com', 'github.com', 'okta.com', 'live.com']) {
      expect(isAuthHost(host), host).toBe(false);
    }
  });

  it('contains only valid patterns, without mid-string wildcards', () => {
    for (const p of COMMON_AUTH_DOMAINS) {
      expect(p, p).toMatch(/^(\*\.|\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    }
    expect(new Set(COMMON_AUTH_DOMAINS).size).toBe(COMMON_AUTH_DOMAINS.length);
  });
});

describe('isSafeExternal', () => {
  it('allows web, mail, phone and known app schemes', () => {
    for (const url of [
      'https://example.com/',
      'http://example.com/x?y=1',
      'mailto:ada@example.com',
      'tel:+1555',
      'msteams:/l/chat/0/0',
      'ms-outlook://emails',
      'zoommtg://zoom.us/join',
      'slack://open',
      'webcal://example.com/c.ics',
    ]) {
      expect(isSafeExternal(url), url).toBe(true);
    }
  });

  it('rejects everything else', () => {
    for (const url of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,hi',
      'vitrine://lab/index.html',
      'someunknownapp:thing',
      'ftp://example.com/',
      'smb://server/share',
      'not a url',
      '',
      '-oProxyCommand=x',
    ]) {
      expect(isSafeExternal(url), url).toBe(false);
    }
  });
});

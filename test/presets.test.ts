import { describe, expect, it } from 'vitest';
import { appToToml, isValidAppId, KNOWN_PERMISSIONS, parseConfig } from '../src/core/config';
import { decideLink, hostMatches, hostMatchesAny, LAB_APP_ID } from '../src/core/links';
import { compileBadgePattern } from '../src/core/title';
import { desktopEntry, isVitrineDesktopFile } from '../src/core/desktop';
import type { AdapterId } from '../src/core/types';
import { getPreset, PRESET_IDS, PRESETS } from '../src/presets';

const env = { HOME: '/home/ada' };
const parse = (text: string) => parseConfig(text, { env, home: '/home/ada' });

describe('PRESETS', () => {
  it('has the documented apps', () => {
    expect([...PRESET_IDS].sort()).toEqual(
      [
        'discord',
        'gmail',
        'google-calendar',
        'google-chat',
        'google-meet',
        'google-messages',
        'lab',
        'linear',
        'microsoft-todo',
        'notion',
        'outlook',
        'outlook-calendar',
        'slack',
        'teams',
        'whatsapp',
      ].sort(),
    );
  });

  it('ids are unique valid slugs', () => {
    expect(new Set(PRESET_IDS).size).toBe(PRESETS.length);
    for (const id of PRESET_IDS) expect(isValidAppId(id), id).toBe(true);
  });

  it('getPreset', () => {
    expect(getPreset('teams')?.name).toBe('Microsoft Teams');
    expect(getPreset('nope')).toBeUndefined();
  });

  it('are frozen', () => {
    const p = getPreset('outlook')!;
    expect(() => (p.domains as string[]).push('x')).toThrow();
    expect(() => {
      (p as { name: string }).name = 'x';
    }).toThrow();
  });
});

describe.each(PRESETS.map((p) => [p.id, p] as const))('preset %s', (id, preset) => {
  it('passes config validation unchanged, as a user table', () => {
    // Re-declare the preset as a custom app under a fresh id: every field goes through the
    // same validators as user input, and nothing may be adjusted or warned about.
    const copyId = id === LAB_APP_ID ? id : `copy-${id}`.slice(0, 41);
    const { config, warnings } = parse(appToToml({ ...preset, id: copyId }));
    expect(warnings).toEqual([]);
    const app = config.apps[copyId]!;
    expect(app.domains).toEqual(preset.domains ?? []);
    expect(app.url).toBe(preset.url);
  });

  it('has a parseable start URL inside its own domains', () => {
    const u = new URL(preset.url);
    expect(id === LAB_APP_ID ? ['vitrine:'] : ['https:']).toContain(u.protocol);
    expect(hostMatchesAny(u.hostname, preset.domains ?? []), u.hostname).toBe(true);
    expect(decideLink(preset.url, { id, domains: preset.domains ?? [], authDomains: preset.authDomains ?? [] }, 'navigate')).toBe(
      'internal',
    );
  });

  it('has name, description, categories and a niri column width', () => {
    expect(preset.name.trim()).not.toBe('');
    expect(preset.description?.trim()).toBeTruthy();
    expect(preset.categories?.length).toBeGreaterThan(0);
    const w = preset.niri?.columnWidth;
    expect(w).toBeGreaterThan(0);
    expect(w).toBeLessThanOrEqual(1);
  });

  it('uses known adapters and permissions', () => {
    const adapters: AdapterId[] = ['fluent', 'material', 'generic'];
    for (const a of preset.adapters ?? []) expect(adapters).toContain(a);
    expect(preset.adapters?.length).toBeGreaterThan(0);
    for (const p of preset.permissions ?? []) expect(KNOWN_PERMISSIONS, p).toContain(p);
  });

  it('does not claim overly broad domains', () => {
    const tooBroad = [
      'google.com',
      'www.google.com',
      'microsoft.com',
      'office.com',
      'live.com',
      'outlook.com',
      'sharepoint.com',
      'safelinks.protection.outlook.com',
      'googleusercontent.com',
      'github.com',
      'cdn.discordapp.com',
      'slack-redir.net',
    ];
    for (const host of tooBroad) {
      // Neither the host nor arbitrary subdomains of it (other than the app's own).
      expect(hostMatchesAny(host, preset.domains ?? []), `${id} claims ${host}`).toBe(false);
      expect(hostMatchesAny(`random.${host}`, preset.domains ?? []), `${id} claims *.${host}`).toBe(false);
    }
  });

  it('keep-alive only with a tray icon; valid badge pattern and theme colour', () => {
    if (preset.keepAlive) expect(preset.tray).toBe(true);
    if (preset.badgePattern) expect(compileBadgePattern(preset.badgePattern)).not.toBeNull();
    if (preset.themeColor) expect(preset.themeColor).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('produces a Vitrine desktop entry', () => {
    const app = parse('').config.apps[id]!;
    const entry = desktopEntry({ app, exec: ['vitrine', 'run', id], icon: `vitrine-${id}` });
    expect(isVitrineDesktopFile(entry)).toBe(true);
    expect(entry).toContain(`StartupWMClass=vitrine-${id}`);
  });
});

describe('specific presets', () => {
  it('Microsoft apps use Fluent, Google apps use Material', () => {
    for (const id of ['outlook', 'outlook-calendar', 'teams', 'microsoft-todo']) {
      expect(getPreset(id)!.adapters, id).toEqual(['fluent']);
    }
    for (const id of ['google-messages', 'gmail', 'google-calendar', 'google-chat', 'google-meet']) {
      expect(getPreset(id)!.adapters, id).toEqual(['material']);
    }
  });

  it('Google Messages', () => {
    const p = getPreset('google-messages')!;
    expect(p.url).toBe('https://messages.google.com/web/conversations');
    expect(p.domains).toEqual(['messages.google.com']);
    expect(p.authDomains).toContain('accounts.google.com');
    expect(p.permissions).toEqual(expect.arrayContaining(['notifications', 'clipboard-sanitized-write', 'media']));
    expect(p.tray).toBe(true);
    expect(p.niri?.columnWidth).toBe(0.33);
    expect(p.categories).toEqual(['Network', 'InstantMessaging', 'Chat']);
  });

  it('Outlook', () => {
    const p = getPreset('outlook')!;
    expect(p.url).toBe('https://outlook.office.com/mail/');
    for (const h of ['outlook.office.com', 'outlook.office365.com', 'outlook.cloud.microsoft', 'outlook.live.com']) {
      expect(hostMatchesAny(h, p.domains!), h).toBe(true);
    }
    expect(p.authDomains).toContain('login.microsoftonline.com');
    expect(p.themeColor).toBe('#0f6cbd');
    expect(p.niri?.columnWidth).toBe(0.66);
  });

  it('Teams', () => {
    const p = getPreset('teams')!;
    expect(p.url).toBe('https://teams.microsoft.com/v2/');
    for (const h of ['teams.microsoft.com', 'teams.cloud.microsoft', 'teams.live.com', 'emea.teams.microsoft.com']) {
      expect(hostMatchesAny(h, p.domains!), h).toBe(true);
    }
    expect(p.permissions).toEqual(
      expect.arrayContaining(['notifications', 'media', 'display-capture', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen']),
    );
    expect(p.niri?.columnWidth).toBe(0.66);
  });

  it('Google Meet can use the camera and share the screen', () => {
    expect(getPreset('google-meet')!.permissions).toEqual(expect.arrayContaining(['media', 'display-capture']));
  });

  it('Slack covers workspace subdomains', () => {
    const p = getPreset('slack')!;
    expect(hostMatchesAny('app.slack.com', p.domains!)).toBe(true);
    expect(hostMatchesAny('acme.slack.com', p.domains!)).toBe(true);
  });

  it('WhatsApp and To Do', () => {
    expect(getPreset('whatsapp')!.domains).toEqual(['web.whatsapp.com']);
    expect(getPreset('microsoft-todo')!.url).toMatch(/^https:\/\/to-do\.office\.com\//);
  });

  it('the Theme Lab', () => {
    const p = getPreset('lab')!;
    expect(p.url).toBe('vitrine://lab/index.html');
    expect(p.adapters).toEqual(['fluent', 'material']);
    expect(p.domains).toEqual(['lab']);
    expect(p.icon).toBe('lab');
    expect(p.keepAlive).toBe(false);
    expect(p.tray).toBe(false);
    expect(hostMatches(new URL(p.url).hostname, 'lab')).toBe(true);
  });

  it('chat and mail apps have a tray icon and keep running', () => {
    for (const id of ['google-messages', 'outlook', 'teams', 'gmail', 'google-chat', 'whatsapp', 'discord', 'slack']) {
      const p = getPreset(id)!;
      expect(p.tray, id).toBe(true);
      expect(p.keepAlive, id).toBe(true);
    }
    for (const id of ['outlook-calendar', 'google-calendar', 'google-meet', 'microsoft-todo', 'notion', 'linear', 'lab']) {
      expect(getPreset(id)!.tray ?? false, id).toBe(false);
    }
  });
});

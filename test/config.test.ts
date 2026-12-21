import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  APP_DEFAULTS,
  appToToml,
  buildConfig,
  CONFIG_KEYS,
  DEFAULT_NIRI,
  DEFAULT_PROFILE_DELAY_MS,
  DEFAULT_THEME,
  DEFAULT_WAYBAR,
  defaultConfig,
  defaultConfigToml,
  defaultNiri,
  didYouMean,
  isValidAppId,
  levenshtein,
  loadConfig,
  parseConfig,
  resolveApp,
  resolveProfile,
} from '../src/core/config';
import { PRESET_IDS, PRESETS, getPreset } from '../src/presets';

const home = '/home/ada';
const env = { HOME: home };
const cfgPath = '/home/ada/.config/vitrine/config.toml';
const parse = (text: string) => parseConfig(text, { env, home, path: cfgPath });
const repoRoot = path.resolve(__dirname, '..');

describe('defaults', () => {
  it('DEFAULT_THEME and DEFAULT_NIRI', () => {
    expect(DEFAULT_THEME).toEqual({
      source: 'auto',
      scheme: 'auto',
      opacity: 0.78,
      radius: 10,
      fallback: 'vitrine-dusk',
      watch: true,
    });
    expect(DEFAULT_NIRI).toMatchObject({ cornerRadius: 14, blur: true, xray: true });
    expect(DEFAULT_NIRI.rulesFile.endsWith(path.join('niri', 'vitrine.kdl'))).toBe(true);
    expect(defaultNiri({ env: { XDG_CONFIG_HOME: '/x' }, home }).rulesFile).toBe('/x/niri/vitrine.kdl');
    expect(defaultNiri({ env: { VITRINE_HOME: '/vh' }, home }).rulesFile).toBe('/vh/niri/vitrine.kdl');
  });

  it('an empty file gives every preset and the defaults, with no warnings', () => {
    const { config, warnings } = parse('');
    expect(warnings).toEqual([]);
    expect(config.theme).toEqual(DEFAULT_THEME);
    expect(config.niri).toEqual({ ...DEFAULT_NIRI, rulesFile: '/home/ada/.config/niri/vitrine.kdl' });
    expect(Object.keys(config.apps)).toEqual([...PRESET_IDS]);
    expect(config.path).toBe(cfgPath);
  });

  it('defaultConfig has no path', () => {
    const c = defaultConfig({ env, home });
    expect(c.path).toBeUndefined();
    expect(Object.keys(c.apps)).toEqual([...PRESET_IDS]);
  });

  it('presets are merged over the base app defaults', () => {
    const { config } = parse('');
    const outlook = config.apps.outlook!;
    expect(outlook.id).toBe('outlook');
    expect(outlook.adapters).toEqual(['fluent']);
    expect(outlook.zoom).toBe(APP_DEFAULTS.zoom);
    expect(outlook.spellcheck).toEqual(['en-US']);
    expect(outlook.userAgent).toBe('chrome');
    expect(outlook.theming).toBe(true);
    expect(outlook.css).toEqual([]);
    expect(outlook.niri.columnWidth).toBe(0.66);
  });

  it('returned objects are fresh copies', () => {
    const a = parse('').config;
    a.apps.outlook!.domains.push('evil.example');
    a.apps.outlook!.niri.workspace = 'x';
    a.theme.opacity = 0.2;
    const b = parse('').config;
    expect(b.apps.outlook!.domains).not.toContain('evil.example');
    expect(b.apps.outlook!.niri.workspace).toBeUndefined();
    expect(b.theme.opacity).toBe(0.78);
    expect(getPreset('outlook')!.domains).not.toContain('evil.example');
  });
});

describe('loadConfig', () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vitrine-config-test-'));
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a missing file is normal: defaults, no warnings', () => {
    const r = loadConfig({ env: { VITRINE_HOME: dir }, home });
    expect(r.warnings).toEqual([]);
    expect(r.config.path).toBeUndefined();
    expect(Object.keys(r.config.apps)).toEqual([...PRESET_IDS]);
    expect(r.config.niri.rulesFile).toBe(path.join(dir, 'niri', 'vitrine.kdl'));
  });

  it('reads $VITRINE_HOME/config/config.toml from disk', () => {
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    const file = path.join(dir, 'config', 'config.toml');
    fs.writeFileSync(file, '[theme]\nopacity = 0.5\n[apps.outlook]\ncss = ["mine.css"]\n');
    const r = loadConfig({ env: { VITRINE_HOME: dir }, home });
    expect(r.warnings).toEqual([]);
    expect(r.config.path).toBe(file);
    expect(r.config.theme.opacity).toBe(0.5);
    expect(r.config.apps.outlook!.css).toEqual([path.join(dir, 'config', 'mine.css')]);
  });

  it('honours VITRINE_CONFIG and an explicit path', () => {
    const file = path.join(dir, 'other.toml');
    fs.writeFileSync(file, '[theme]\nradius = 4\n');
    expect(loadConfig({ env: { VITRINE_CONFIG: file }, home }).config.theme.radius).toBe(4);
    expect(loadConfig({ path: file, env: {}, home }).config.theme.radius).toBe(4);
  });

  it('warns when an explicitly given file is missing', () => {
    const r = loadConfig({ path: path.join(dir, 'nope.toml'), env: {}, home });
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/no such file/);
  });

  it('accepts an injected reader (null = missing)', () => {
    const seen: string[] = [];
    const r = loadConfig({
      env,
      home,
      readFile: (p) => {
        seen.push(p);
        return null;
      },
    });
    expect(seen).toEqual([cfgPath]);
    expect(r.warnings).toEqual([]);
  });

  it('treats ENOENT from the reader as missing and other errors as warnings', () => {
    const enoent = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
    expect(loadConfig({ env, home, readFile: () => { throw enoent; } }).warnings).toEqual([]);
    const eacces = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const r = loadConfig({ env, home, readFile: () => { throw eacces; } });
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/permission denied/);
    expect(Object.keys(r.config.apps)).toEqual([...PRESET_IDS]);
  });

  it('never throws on invalid TOML', () => {
    const r = loadConfig({ env, home, readFile: () => '[theme\nopacity = ' });
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/invalid TOML \(line \d+, column \d+/);
    expect(r.config.theme).toEqual(DEFAULT_THEME);
    expect(Object.keys(r.config.apps)).toEqual([...PRESET_IDS]);
  });

  it('strips a UTF-8 BOM', () => {
    expect(loadConfig({ env, home, readFile: () => '﻿[theme]\nradius = 3\n' }).config.theme.radius).toBe(3);
  });
});

describe('theme and niri sections', () => {
  it('maps kebab-case keys to camelCase fields', () => {
    const { config, warnings } = parse(`
[theme]
source = "file"
file = "~/pal.json"
scheme = "dark"
opacity = 0.6
radius = 8
font = "Inter"
mono-font = "JetBrains Mono"
fallback = "other"
watch = false

[niri]
corner-radius = 20
blur = false
xray = false
rules-file = "generated/vitrine.kdl"
`);
    expect(warnings).toEqual([]);
    expect(config.theme).toEqual({
      source: 'file',
      file: '/home/ada/pal.json',
      scheme: 'dark',
      opacity: 0.6,
      radius: 8,
      font: 'Inter',
      monoFont: 'JetBrains Mono',
      fallback: 'other',
      watch: false,
    });
    expect(config.niri).toEqual({
      cornerRadius: 20,
      blur: false,
      xray: false,
      rulesFile: '/home/ada/.config/niri/generated/vitrine.kdl',
    });
  });

  it('clamps opacity and radius', () => {
    const { config, warnings } = parse('[theme]\nopacity = 0.01\nradius = 100\n');
    expect(config.theme.opacity).toBe(0.15);
    expect(config.theme.radius).toBe(48);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/^theme\.opacity: 0\.01 is outside 0\.15–1; using 0\.15$/);
    expect(parse('[theme]\nopacity = 7\n').config.theme.opacity).toBe(1);
  });

  it('rejects wrong types and unknown enum values, keeping defaults', () => {
    const { config, warnings } = parse(`
[theme]
source = "matugn"
scheme = "dim"
opacity = "high"
watch = "yes"
radius = nan
fallback = ""
`);
    expect(config.theme).toEqual(DEFAULT_THEME);
    expect(warnings).toHaveLength(6);
    expect(warnings.join('\n')).toContain('theme.source: "matugn" is not one of');
    expect(warnings.join('\n')).toContain('(did you mean "matugen"?)');
    expect(warnings.join('\n')).toContain('theme.watch: expected true or false');
    expect(warnings.join('\n')).toContain('theme.fallback: must not be empty');
  });

  it('source = "file" without a file falls back to auto', () => {
    const { config, warnings } = parse('[theme]\nsource = "file"\n');
    expect(config.theme.source).toBe('auto');
    expect(warnings[0]).toMatch(/theme\.source: "file" needs theme\.file/);
  });

  it('non-table sections warn', () => {
    const { config, warnings } = parse('theme = 5\nniri = "x"\napps = [1]\n');
    expect(config.theme).toEqual(DEFAULT_THEME);
    expect(Object.keys(config.apps)).toEqual([...PRESET_IDS]);
    expect(warnings).toHaveLength(3);
  });

  it('niri corner-radius must not be negative', () => {
    const { config, warnings } = parse('[niri]\ncorner-radius = -1\n');
    expect(config.niri.cornerRadius).toBe(14);
    expect(warnings).toHaveLength(1);
  });

  it('describes dates in type errors', () => {
    expect(parse('[theme]\nfont = 1979-05-27\n').warnings[0]).toMatch(/got a date/);
  });
});

describe('unknown keys', () => {
  it('warns with a "did you mean"', () => {
    const { warnings } = parse(`
[theme]
opacty = 0.5

[apps.outlook]
keepalive = true
adaptor = "fluent"

[apps.outlook.niri]
colum-width = 0.5
`);
    expect(warnings).toEqual([
      'theme.opacty: unknown key (did you mean "opacity"?)',
      'apps.outlook.keepalive: unknown key (did you mean "keep-alive"?)',
      'apps.outlook.adaptor: unknown key (did you mean "adapter"?)',
      'apps.outlook.niri.colum-width: unknown key (did you mean "column-width"?)',
    ]);
  });

  it('suggests top-level names', () => {
    expect(parse('[app.outlook]\nopacity = 1\n').warnings).toEqual(['app: unknown key (did you mean "apps"?)']);
    expect(parse('[colours]\n').warnings).toEqual(['colours: unknown key']);
  });

  it('points app tables written at the top level to [apps.<id>]', () => {
    const { warnings } = parse('[outlook]\nopacity = 0.9\n[myapp]\nurl = "https://example.com"\n');
    expect(warnings).toEqual([
      'outlook: unknown table; app tables go under "apps", as [apps.outlook]',
      'myapp: unknown table; app tables go under "apps", as [apps.myapp]',
    ]);
  });

  it('accepts camelCase and snake_case spellings with a warning', () => {
    const { config, warnings } = parse('[apps.outlook]\nkeepAlive = false\ntheme_color = "#123456"\n');
    expect(config.apps.outlook!.keepAlive).toBe(false);
    expect(config.apps.outlook!.themeColor).toBe('#123456');
    expect(warnings).toEqual([
      'apps.outlook.keepAlive: keys are kebab-case; read as "keep-alive"',
      'apps.outlook.theme_color: keys are kebab-case; read as "theme-color"',
    ]);
  });

  it('honours enabled and preset even when misspelled in another case style', () => {
    const r = parse('[apps.discord]\nEnabled = false\n[apps.work]\nPreset = "outlook"\n');
    expect(r.config.apps.discord).toBeUndefined();
    expect(r.config.apps.work?.adapters).toEqual(['fluent']);
    expect(r.warnings).toHaveLength(2);
  });

  it('warns when a key is given twice in different spellings', () => {
    const { config, warnings } = parse('[apps.outlook]\nkeep-alive = false\nkeepAlive = true\n');
    expect(config.apps.outlook!.keepAlive).toBe(false);
    expect(warnings[1]).toMatch(/"keep-alive" is set twice/);
  });
});

describe('apps: presets', () => {
  it('overrides only the keys given', () => {
    const { config, warnings } = parse(`
[apps.outlook]
opacity = 0.9
css = ["~/outlook.css", "rel/extra.css"]
keep-alive = false

[apps.outlook.niri]
workspace = "mail"
bind = "Mod+Shift+O"
`);
    expect(warnings).toEqual([]);
    const o = config.apps.outlook!;
    const preset = getPreset('outlook')!;
    expect(o.opacity).toBe(0.9);
    expect(o.css).toEqual(['/home/ada/outlook.css', '/home/ada/.config/vitrine/rel/extra.css']);
    expect(o.keepAlive).toBe(false);
    expect(o.tray).toBe(true);
    expect(o.domains).toEqual(preset.domains);
    expect(o.adapters).toEqual(['fluent']);
    expect(o.themeColor).toBe('#0f6cbd');
    expect(o.niri).toEqual({ columnWidth: 0.66, workspace: 'mail', bind: 'Mod+Shift+O' });
  });

  it('accepts niri as an inline table', () => {
    const { config, warnings } = parse('[apps.teams]\nniri = { column-width = 1.0, floating = true }\n');
    expect(warnings).toEqual([]);
    expect(config.apps.teams!.niri).toEqual({ columnWidth: 1, floating: true });
  });

  it('enabled = false removes a preset', () => {
    const { config, warnings } = parse('[apps.discord]\nenabled = false\n[apps.lab]\nenabled = false\n');
    expect(warnings).toEqual([]);
    expect(config.apps.discord).toBeUndefined();
    expect(config.apps.lab).toBeUndefined();
    expect(Object.keys(config.apps)).toHaveLength(PRESETS.length - 2);
  });

  it('enabled = true and a bad enabled value keep the app', () => {
    expect(parse('[apps.discord]\nenabled = true\n').config.apps.discord).toBeDefined();
    const r = parse('[apps.discord]\nenabled = "no"\n');
    expect(r.config.apps.discord).toBeDefined();
    expect(r.warnings).toEqual(['apps.discord.enabled: expected true or false, got the string "no"']);
  });

  it('preset = "<id>" copies a preset under a new id', () => {
    const { config, warnings } = parse(`
[apps.outlook-personal]
preset = "outlook"
name = "Outlook (personal)"
url = "https://outlook.live.com/mail/"
`);
    expect(warnings).toEqual([]);
    const p = config.apps['outlook-personal']!;
    expect(p.id).toBe('outlook-personal');
    expect(p.name).toBe('Outlook (personal)');
    expect(p.url).toBe('https://outlook.live.com/mail/');
    expect(p.adapters).toEqual(['fluent']);
    expect(p.authDomains).toEqual(getPreset('outlook')!.authDomains);
    expect(config.apps.outlook).toBeDefined(); // the original stays
  });

  it('an unknown preset warns with a suggestion and the app is treated as custom', () => {
    const { config, warnings } = parse('[apps.work]\npreset = "outlok"\n');
    expect(warnings[0]).toBe('apps.work.preset: unknown preset "outlok" (did you mean "outlook"?)');
    expect(warnings[1]).toMatch(/apps\.work: needs a url/);
    expect(config.apps.work).toBeUndefined();
  });

  it('an invalid override keeps the preset value', () => {
    const { config, warnings } = parse('[apps.whatsapp]\nurl = "ftp://web.whatsapp.com"\nbadge-pattern = "(("\n');
    expect(config.apps.whatsapp!.url).toBe(getPreset('whatsapp')!.url);
    expect(config.apps.whatsapp!.badgePattern).toBe(getPreset('whatsapp')!.badgePattern);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/must be an http\(s\) URL/);
    expect(warnings[1]).toMatch(/not a valid regular expression/);
  });

  it('reads offline-title, rejecting an invalid regex', () => {
    const { config, warnings } = parse("[apps.notion]\noffline-title = ' - Offline$'\n[apps.slack]\noffline-title = '('\n");
    expect(config.apps.notion!.offlineTitle).toBe(' - Offline$');
    expect(config.apps.slack!.offlineTitle).toBeUndefined();
    expect(warnings.some((w) => w.includes('offline-title'))).toBe(true);
  });
  it('reads badge-selector and badge-attribute, rejecting a bad attribute name', () => {
    const { config, warnings } = parse('[apps.notion]\nbadge-selector = " .unread-count "\nbadge-attribute = "aria-label"\n[apps.slack]\nbadge-attribute = "x y"\n');
    expect(config.apps.notion!.badgeSelector).toBe('.unread-count');
    expect(config.apps.notion!.badgeAttribute).toBe('aria-label');
    expect(config.apps.slack!.badgeAttribute).toBeUndefined();
    expect(warnings.some((w) => w.includes('badge-attribute'))).toBe(true);
  });
  it('the Outlook preset reads its Inbox folder for the unread count', () => {
    const { config } = parse('');
    expect(config.apps.outlook!.badgeSelector).toBe('[role="treeitem"][data-folder-name="inbox"]');
    expect(config.apps.outlook!.badgeAttribute).toBe('title');
  });
  it('an empty string clears optional fields', () => {
    const { config, warnings } = parse('[apps.whatsapp]\nbadge-pattern = ""\ntheme-color = ""\ndescription = ""\n');
    expect(warnings).toEqual([]);
    expect(config.apps.whatsapp!.badgePattern).toBeUndefined();
    expect(config.apps.whatsapp!.themeColor).toBeUndefined();
    expect(config.apps.whatsapp!.description).toBeUndefined();
  });

  it('a new start URL host is added to domains', () => {
    const { config } = parse('[apps.outlook]\nurl = "https://mail.contoso.com/owa/"\n');
    expect(config.apps.outlook!.domains[0]).toBe('mail.contoso.com');
    expect(config.apps.outlook!.domains).toContain('outlook.office.com');
  });

  it('the lab may keep a vitrine: URL', () => {
    const { config, warnings } = parse('[apps.lab]\nurl = "vitrine://lab/fluent.html"\n');
    expect(warnings).toEqual([]);
    expect(config.apps.lab!.url).toBe('vitrine://lab/fluent.html');
  });
});

describe('apps: custom', () => {
  it('needs only a url; everything else has a default', () => {
    const { config, warnings } = parse('[apps.my-tool]\nurl = "https://tool.example.com/app"\n');
    expect(warnings).toEqual([]);
    const a = config.apps['my-tool']!;
    expect(a).toEqual({
      ...APP_DEFAULTS,
      id: 'my-tool',
      name: 'My Tool',
      url: 'https://tool.example.com/app',
      domains: ['tool.example.com'],
      niri: {},
    });
    expect(Object.keys(config.apps).at(-1)).toBe('my-tool');
  });

  it('reads every app key', () => {
    const { config, warnings } = parse(String.raw`
[apps.grafana]
name = "Grafana"
url = "https://grafana.example.com/"
domains = ["grafana.example.com", "*.grafana.example.com"]
auth-domains = ".sso.example.com"
adapter = ["generic", "material"]
css = "./grafana.css"
inline-css = ".x { color: red }"
opacity = 0.9
theming = false
user-agent = "electron"
permissions = ["notifications", "media", "media"]
tray = true
keep-alive = true
badge-pattern = '^\((\d+)\)'
icon = "./grafana.png"
description = "Dashboards"
categories = ["Development;", "Network"]
zoom = 1.25
spellcheck = "de-DE"
theme-color = "#F46"

[apps.grafana.niri]
column-width = 0.5
workspace = "dev"
floating = true
blur = false
bind = "Mod+G"
`);
    expect(warnings).toEqual([]);
    expect(config.apps.grafana).toEqual({
      id: 'grafana',
      name: 'Grafana',
      url: 'https://grafana.example.com/',
      domains: ['grafana.example.com', '*.grafana.example.com'],
      authDomains: ['.sso.example.com'],
      adapters: ['generic', 'material'],
      css: ['/home/ada/.config/vitrine/grafana.css'],
      inlineCss: '.x { color: red }',
      opacity: 0.9,
      theming: false,
      userAgent: 'electron',
      permissions: ['notifications', 'media'],
      tray: true,
      keepAlive: true,
      badgePattern: String.raw`^\((\d+)\)`,
      icon: '/home/ada/.config/vitrine/grafana.png',
      description: 'Dashboards',
      categories: ['Development', 'Network'],
      zoom: 1.25,
      spellcheck: ['de-DE'],
      themeColor: '#ff4466',
      niri: { columnWidth: 0.5, workspace: 'dev', floating: true, blur: false, bind: 'Mod+G' },
    });
  });

  it('a custom app without a url is skipped', () => {
    const { config, warnings } = parse('[apps.thing]\nname = "Thing"\n');
    expect(config.apps.thing).toBeUndefined();
    expect(warnings).toEqual(['apps.thing: needs a url, e.g. url = "https://example.com/"; skipping this app']);
  });

  it('enabled = false on a custom app removes it', () => {
    expect(parse('[apps.thing]\nurl = "https://x.example"\nenabled = false\n').config.apps.thing).toBeUndefined();
  });

  it('rejects invalid ids with a slug suggestion', () => {
    const { config, warnings } = parse('[apps.My_App]\nurl = "https://x.example"\n["apps"."a.b"]\nurl = "https://x.example"\n');
    expect(config.apps.My_App).toBeUndefined();
    expect(warnings[0]).toBe(
      'apps.My_App: invalid app id; use lower-case letters, digits and dashes, at most 41 characters (e.g. "my-app")',
    );
    expect(warnings[1]).toMatch(/^apps\."a\.b": invalid app id/);
  });

  it('validates ids', () => {
    expect(isValidAppId('outlook')).toBe(true);
    expect(isValidAppId('0x')).toBe(true);
    expect(isValidAppId('a'.repeat(41))).toBe(true);
    expect(isValidAppId('a'.repeat(42))).toBe(false);
    expect(isValidAppId('-a')).toBe(false);
    expect(isValidAppId('A')).toBe(false);
    expect(isValidAppId('')).toBe(false);
  });

  it('a table that is not a table warns', () => {
    expect(parse('[apps]\nfoo = 1\n').warnings).toEqual(['apps.foo: expected a table, got number 1']);
  });

  describe('url', () => {
    it('adds https:// to a bare host, with a warning', () => {
      const { config, warnings } = parse('[apps.x]\nurl = "x.example.com/app"\n');
      expect(config.apps.x!.url).toBe('https://x.example.com/app');
      expect(warnings[0]).toMatch(/has no scheme; using "https:\/\/x\.example\.com\/app"/);
    });

    it.each(['ftp://x.example.com', 'file:///tmp/x.html', 'javascript:alert(1)', 'not a url', 'vitrine://lab/index.html'])(
      'rejects %s',
      (url) => {
        const { config, warnings } = parse(`[apps.x]\nurl = "${url}"\n`);
        expect(config.apps.x).toBeUndefined();
        expect(warnings).toHaveLength(2);
      },
    );

    it('a lab copy under another id cannot use vitrine:', () => {
      const { config, warnings } = parse('[apps.lab2]\npreset = "lab"\n');
      expect(config.apps.lab2).toBeUndefined();
      expect(warnings[0]).toMatch(/reserved for the built-in "lab" app/);
    });
  });

  describe('domains', () => {
    const domains = (v: string) => parse(`[apps.x]\nurl = "https://x.example"\ndomains = ${v}\n`);

    it('normalises URLs and ports to host patterns, with a warning', () => {
      const { config, warnings } = domains('["https://Foo.Example.com/path", "bar.example.com:8443", "Baz.example."]');
      expect(config.apps.x!.domains).toEqual(['x.example', 'foo.example.com', 'bar.example.com', 'baz.example']);
      expect(warnings).toHaveLength(3);
    });

    it('rejects wildcards in the middle', () => {
      const { config, warnings } = domains('["sso.*.com", "*", "ok.example"]');
      expect(config.apps.x!.domains).toEqual(['x.example', 'ok.example']);
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toMatch(/only allowed as a leading/);
    });

    it('converts internationalised names to punycode', () => {
      const { config } = domains('["bücher.example"]');
      expect(config.apps.x!.domains).toContain('xn--bcher-kva.example');
    });

    it('accepts a single string and drops non-strings', () => {
      const { config, warnings } = domains('["a.example", 3]');
      expect(config.apps.x!.domains).toEqual(['x.example', 'a.example']);
      expect(warnings).toEqual(['apps.x.domains[1]: expected a string, got number 3']);
      expect(domains('"a.example"').config.apps.x!.domains).toEqual(['x.example', 'a.example']);
    });
  });

  describe('adapter', () => {
    const adapters = (v: string) => parse(`[apps.x]\nurl = "https://x.example"\n${v}\n`);
    it('accepts a string or a list, and "adapters" as an alias', () => {
      expect(adapters('adapter = "fluent"').config.apps.x!.adapters).toEqual(['fluent']);
      expect(adapters('adapter = ["Fluent", "material", "fluent"]').config.apps.x!.adapters).toEqual(['fluent', 'material']);
      expect(adapters('adapters = ["material"]').config.apps.x!.adapters).toEqual(['material']);
      expect(adapters('adapter = []').config.apps.x!.adapters).toEqual([]);
    });
    it('"none" means base CSS only', () => {
      expect(adapters('adapter = "none"').config.apps.x!.adapters).toEqual([]);
      const r = adapters('adapter = ["none", "fluent"]');
      expect(r.config.apps.x!.adapters).toEqual([]);
      expect(r.warnings).toHaveLength(1);
    });
    it('drops unknown adapters with a suggestion', () => {
      const r = adapters('adapter = ["fluint", "material"]');
      expect(r.config.apps.x!.adapters).toEqual(['material']);
      expect(r.warnings[0]).toMatch(/apps\.x\.adapter\[0\]: "fluint" is not one of .*\(did you mean "fluent"\?\)/);
    });
    it('warns when both adapter and adapters are set', () => {
      expect(adapters('adapter = "fluent"\nadapters = "material"').warnings).toEqual([
        'apps.x: set either "adapter" or "adapters", not both',
      ]);
    });
  });

  describe('other values', () => {
    const app = (v: string) => parse(`[apps.x]\nurl = "https://x.example"\n${v}\n`);

    it('opacity and zoom are clamped', () => {
      const r = app('opacity = 0\nzoom = 10');
      expect(r.config.apps.x!.opacity).toBe(0.15);
      expect(r.config.apps.x!.zoom).toBe(5);
      expect(r.warnings).toHaveLength(2);
    });

    it('column-width must be in (0, 1]', () => {
      for (const w of ['0', '1.5', '-0.2', '66']) {
        const r = app(`niri = { column-width = ${w} }`);
        expect(r.config.apps.x!.niri.columnWidth, w).toBeUndefined();
        expect(r.warnings[0], w).toMatch(/fraction of the output width/);
      }
      expect(app('niri = { column-width = 1 }').config.apps.x!.niri.columnWidth).toBe(1);
    });

    it('unknown permissions warn but are kept', () => {
      const r = app('permissions = ["notification", "media"]');
      expect(r.config.apps.x!.permissions).toEqual(['notification', 'media']);
      expect(r.warnings[0]).toMatch(/unknown permission "notification" \(did you mean "notifications"\?\)/);
    });

    it('spellcheck accepts booleans, a string or a list', () => {
      expect(app('spellcheck = false').config.apps.x!.spellcheck).toEqual([]);
      expect(app('spellcheck = true').config.apps.x!.spellcheck).toEqual(['en-US']);
      expect(app('spellcheck = "fr"').config.apps.x!.spellcheck).toEqual(['fr']);
      expect(app('spellcheck = ["en-GB", "de"]').config.apps.x!.spellcheck).toEqual(['en-GB', 'de']);
      expect(app('spellcheck = []').config.apps.x!.spellcheck).toEqual([]);
    });

    it('theme-color must be a hex colour', () => {
      expect(app('theme-color = "ABCDEF"').config.apps.x!.themeColor).toBe('#abcdef');
      const r = app('theme-color = "blue"');
      expect(r.config.apps.x!.themeColor).toBeUndefined();
      expect(r.warnings).toHaveLength(1);
    });

    it('bind must not contain spaces', () => {
      const r = app('niri = { bind = "Mod Shift M" }');
      expect(r.config.apps.x!.niri.bind).toBeUndefined();
      expect(r.warnings).toHaveLength(1);
    });

    it('niri must be a table', () => {
      expect(app('niri = 0.5').warnings[0]).toMatch(/^apps\.x\.niri: expected a table/);
    });

    it('icons: ~ is expanded, names and URLs are left alone', () => {
      expect(app('icon = "~/i.png"').config.apps.x!.icon).toBe('/home/ada/i.png');
      expect(app('icon = "my-icon"').config.apps.x!.icon).toBe('my-icon');
      expect(app('icon = "https://x.example/i.png"').config.apps.x!.icon).toBe('https://x.example/i.png');
    });

    it('css takes local files only: URLs are rejected with a warning', () => {
      const r = app('css = ["https://x.example/a.css", "/abs/b.css", "file:///abs/c.css", "rel.css"]');
      expect(r.config.apps.x!.css).toEqual(['/abs/b.css', '/home/ada/.config/vitrine/rel.css']);
      expect(r.warnings).toHaveLength(2);
      expect(r.warnings[0]).toMatch(/^apps\.x\.css\[0\]: "https:\/\/x\.example\/a\.css" is a URL; css takes local files only, because remote CSS is a security and privacy risk/);
      expect(r.warnings[1]).toMatch(/^apps\.x\.css\[2\]: "file:\/\/\/abs\/c\.css" is a URL; css takes file paths/);
      const single = app('css = "http://x.example/a.css"');
      expect(single.config.apps.x!.css).toEqual([]);
      expect(single.warnings[0]).toMatch(/^apps\.x\.css: /);
    });

    it('a rejected css URL in a preset override keeps nothing remote', () => {
      const { config, warnings } = parse('[apps.outlook]\ncss = ["https://cdn.example/theme.css"]\n');
      expect(config.apps.outlook!.css).toEqual([]);
      expect(warnings).toHaveLength(1);
    });

    it('name and description are one line of plain text, without control characters', () => {
      // TOML escapes: a newline, an ESC colour sequence, a bell, a bidi override and a tab.
      const r = app(
        'name = "Evil\\nName=x\\u001b[31m red\\u0007 \\u202Eoverride"\n' +
          'description = "line one\\r\\nExec=rm -rf ~\\tend\\u2028more"',
      );
      const x = r.config.apps.x!;
      expect(x.name).toBe('Evil Name=x red override');
      expect(x.description).toBe('line one Exec=rm -rf ~ end more');
      expect(x.name + x.description!).not.toMatch(/[\p{Cc}\u2028\u2029\u202a-\u202e]/u);
      expect(r.warnings).toEqual([
        'apps.x.name: control characters or line breaks removed',
        'apps.x.description: control characters or line breaks removed',
      ]);
    });

    it('name is cut to 64 characters and description to 300, with a warning', () => {
      const r = app(`name = "${'N'.repeat(80)}"\ndescription = "${'d'.repeat(400)}"`);
      const x = r.config.apps.x!;
      expect(Array.from(x.name)).toHaveLength(64);
      expect(x.name.endsWith('…')).toBe(true);
      expect(Array.from(x.description!)).toHaveLength(300);
      expect(r.warnings).toEqual(['apps.x.name: longer than 64 characters; shortened', 'apps.x.description: longer than 300 characters; shortened']);
    });

    it('a name with nothing visible keeps the default; ordinary spacing is tidied silently', () => {
      const blank = app('name = "\\u0007\\u001b[0m"');
      expect(blank.config.apps.x!.name).toBe('X');
      expect(blank.warnings).toEqual(['apps.x.name: control characters or line breaks removed', 'apps.x.name: has no visible characters; using the default name']);
      const spaced = app('name = "  My   Tool "\ndescription = " A  tool "');
      expect(spaced.config.apps.x).toMatchObject({ name: 'My Tool', description: 'A tool' });
      expect(spaced.warnings).toEqual([]);
    });
  });
});

describe('waybar', () => {
  it('defaults', () => {
    expect(parse('').config.waybar).toEqual({ format: '{apps}', formatIdle: '', icons: {} });
    expect(DEFAULT_WAYBAR).toEqual({ format: '{apps}', formatIdle: '', icons: {} });
  });

  it('reads format, format-idle and icons', () => {
    const { config, warnings } = parse(`
[waybar]
format = "✉ {total}  {outlook}/{teams}"
format-idle = "✉"
icons = { outlook = "✉", teams = " 💬 ", google-messages = "<span font_family='Symbols'>m</span>" }
`);
    expect(warnings).toEqual([]);
    expect(config.waybar).toEqual({
      format: '✉ {total}  {outlook}/{teams}',
      formatIdle: '✉',
      icons: { outlook: '✉', teams: '💬', 'google-messages': "<span font_family='Symbols'>m</span>" },
    });
  });

  it('warns about unknown placeholders, apps and types, keeping the rest', () => {
    const { config, warnings } = parse(`
[apps.discord]
enabled = false

[waybar]
format = "{totl} {apps}"
format-idle = 3
icons = { outlok = "x", discord = "d", teams = 5, slack = "#" }
`);
    expect(config.waybar.format).toBe('{totl} {apps}');
    expect(config.waybar.formatIdle).toBe('');
    expect(config.waybar.icons).toEqual({ slack: '#' });
    expect(warnings).toEqual([
      'waybar.format: unknown placeholder {totl} (did you mean "total"?); use {total}, {apps} or {<app id>}',
      'waybar.format-idle: expected a string, got number 3',
      'waybar.icons.outlok: unknown app "outlok" (did you mean "outlook"?); ignoring its icon',
      'waybar.icons.discord: "discord" is disabled (enabled = false); ignoring its icon',
      'waybar.icons.teams: expected a string, got number 5',
    ]);
  });

  it('accepts placeholders for custom apps, and rejects a non-table', () => {
    expect(parse('[apps.wiki]\nurl = "https://wiki.example"\n[waybar]\nformat = "{wiki}"\n').warnings).toEqual([]);
    expect(parse('waybar = "loud"\n').warnings).toEqual(['waybar: expected a [waybar] table, got the string "loud"']);
    expect(parse('[waybar]\nicons = "✉"\n').warnings[0]).toMatch(/^waybar\.icons: expected a table such as icons = /);
    expect(parse('[waybar]\nformt = "x"\n').warnings).toEqual(['waybar.formt: unknown key (did you mean "format"?)']);
  });
});

describe('profiles', () => {
  it('reads apps, delay-ms and focus, in config order', () => {
    const { config, warnings } = parse(`
[profiles.work]
apps = ["outlook", "teams", "google-messages"]
delay-ms = 250
focus = "outlook"

[profiles.home]
apps = "whatsapp"
`);
    expect(warnings).toEqual([]);
    expect(Object.keys(config.profiles)).toEqual(['work', 'home']);
    expect(config.profiles.work).toEqual({ name: 'work', apps: ['outlook', 'teams', 'google-messages'], delayMs: 250, focus: 'outlook' });
    expect(config.profiles.home).toEqual({ name: 'home', apps: ['whatsapp'], delayMs: DEFAULT_PROFILE_DELAY_MS });
    expect(DEFAULT_PROFILE_DELAY_MS).toBe(400);
    expect(parse('').config.profiles).toEqual({});
  });

  it('may use custom apps and copies of presets', () => {
    const { config, warnings } = parse(`
[apps.wiki]
url = "https://wiki.example"

[profiles.default]
apps = ["wiki", "outlook"]
focus = "wiki"
`);
    expect(warnings).toEqual([]);
    expect(config.profiles.default!.apps).toEqual(['wiki', 'outlook']);
  });

  it('drops unknown, disabled and repeated apps with a warning', () => {
    const { config, warnings } = parse(`
[apps.discord]
enabled = false

[profiles.work]
apps = ["outlok", 7, "outlook", "discord", "outlook"]
focus = "teems"
`);
    expect(config.profiles.work).toEqual({ name: 'work', apps: ['outlook'], delayMs: 400 });
    expect(warnings).toEqual([
      'profiles.work.apps[0]: unknown app "outlok" (did you mean "outlook"?); skipping it',
      'profiles.work.apps[1]: expected a string, got number 7',
      'profiles.work.apps[3]: "discord" is disabled (enabled = false); skipping it',
      'profiles.work.apps[4]: "outlook" is listed twice',
      'profiles.work.focus: unknown app "teems" (did you mean "teams"?); nothing will be focused',
    ]);
  });

  it('skips profiles without usable apps, bad names and non-tables', () => {
    const { config, warnings } = parse(`
[profiles.empty]
delay-ms = 10

[profiles.ghosts]
apps = ["nope"]

[profiles.Work_Stuff]
apps = ["outlook"]

[profiles]
flat = "outlook"
`);
    expect(config.profiles).toEqual({});
    expect(warnings).toEqual([
      'profiles.empty: needs apps, e.g. apps = ["outlook", "teams"]; skipping this profile',
      'profiles.ghosts.apps[0]: unknown app "nope"; skipping it',
      'profiles.ghosts: none of its apps can be used; skipping this profile',
      'profiles.Work_Stuff: invalid profile name; use lower-case letters, digits and dashes, at most 41 characters (e.g. "work-stuff")',
      'profiles.flat: expected a table, got the string "outlook"',
    ]);
    expect(parse('profiles = ["work"]\n').warnings).toEqual(['profiles: expected [profiles.<name>] tables, got an array']);
  });

  it('clamps delay-ms and checks keys', () => {
    const r = parse('[profiles.w]\napps = ["outlook"]\ndelay-ms = -5\ndelayMs = 3\nfocs = "outlook"\n');
    expect(r.config.profiles.w!.delayMs).toBe(0);
    expect(r.warnings).toEqual([
      'profiles.w.delayMs: keys are kebab-case; read as "delay-ms"',
      'profiles.w.delayMs: "delay-ms" is set twice; ignoring this one',
      'profiles.w.focs: unknown key (did you mean "focus"?)',
      'profiles.w.delay-ms: -5 is outside 0–60000; using 0',
    ]);
    expect(parse('[profiles.w]\napps = 3\n').warnings[0]).toBe('profiles.w.apps: expected a list of app ids, got number 3');
    expect(parse('[profiles.w]\napps = ["outlook"]\ndelay-ms = 12.6\n').config.profiles.w!.delayMs).toBe(13);
    expect(parse('[profiles.w]\napps = ["outlook"]\ndelay-ms = 120000\n').config.profiles.w!.delayMs).toBe(60_000);
  });

  it('resolveProfile explains unknown names', () => {
    const { config } = parse('[profiles.work]\napps = ["outlook"]\n');
    expect(resolveProfile(config, 'work').apps).toEqual(['outlook']);
    expect(() => resolveProfile(config, 'works')).toThrow(/Unknown profile "works"\. Did you mean "work"\?\nProfiles: work\./);
    expect(() => resolveProfile(config, 'toString')).toThrow(/Unknown profile/);
    expect(() => resolveProfile(parse('').config, 'work')).toThrow(/no profiles are configured[\s\S]*\[profiles\.work\]/);
  });
});

describe('resolveApp', () => {
  const { config } = parse('[apps.discord]\nenabled = false\n');

  it('returns the app', () => {
    expect(resolveApp(config, 'outlook').id).toBe('outlook');
  });

  it('throws a helpful error for unknown ids', () => {
    expect(() => resolveApp(config, 'outlok')).toThrow(/Unknown app "outlok"\. Did you mean "outlook"\?/);
    expect(() => resolveApp(config, 'outlok')).toThrow(/Known apps: google-messages, outlook, /);
    expect(() => resolveApp(config, 'zzz')).toThrow(/\[apps\.zzz\] table to \/home\/ada\/\.config\/vitrine\/config\.toml/);
    expect(() => resolveApp(config, 'toString')).toThrow(/Unknown app/);
  });

  it('explains a disabled preset', () => {
    expect(() => resolveApp(config, 'discord')).toThrow(/enabled = false/);
  });
});

describe('suggestions', () => {
  it('levenshtein', () => {
    expect(levenshtein('', '')).toBe(0);
    expect(levenshtein('abc', '')).toBe(3);
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(levenshtein('opacty', 'opacity')).toBe(1);
  });

  it('didYouMean', () => {
    expect(didYouMean('opacty', CONFIG_KEYS.theme)).toBe('opacity');
    expect(didYouMean('monoFont', CONFIG_KEYS.theme)).toBe('mono-font');
    expect(didYouMean('width', CONFIG_KEYS.appNiri)).toBe('column-width');
    expect(didYouMean('zzzzzz', CONFIG_KEYS.theme)).toBeUndefined();
    expect(didYouMean('', CONFIG_KEYS.theme)).toBeUndefined();
  });
});

describe('appToToml', () => {
  it('round-trips through the parser', () => {
    const draft = {
      id: 'my-wiki',
      name: 'My Wiki',
      url: 'https://wiki.example.com/',
      domains: ['wiki.example.com', '*.wiki.example.com'],
      adapters: ['generic' as const],
      keepAlive: true,
      themeColor: '#336699',
      niri: { columnWidth: 0.5 },
    };
    const toml = appToToml(draft);
    expect(toml).toContain('[apps.my-wiki]');
    expect(toml).toContain('keep-alive = true');
    expect(toml).toContain('adapter = [ "generic" ]');
    expect(toml).toContain('[apps.my-wiki.niri]');
    expect(toml).toContain('column-width = 0.5');
    const { config, warnings } = parse(toml);
    expect(warnings).toEqual([]);
    expect(config.apps['my-wiki']).toMatchObject(draft);
  });

  it('every preset serialises to a table that parses back to the same app', () => {
    for (const preset of PRESETS) {
      const resolved = parse('').config.apps[preset.id]!;
      const { config, warnings } = parse(appToToml(resolved));
      expect(warnings, preset.id).toEqual([]);
      expect(config.apps[preset.id], preset.id).toEqual(resolved);
    }
  });
});

describe('starter config and docs/config.example.toml', () => {
  const example = fs.readFileSync(path.join(repoRoot, 'docs', 'config.example.toml'), 'utf8');

  it('defaultConfigToml() matches docs/config.example.toml exactly', () => {
    expect(defaultConfigToml()).toBe(example);
  });

  it('starts with the #:schema directive', () => {
    expect(example.split('\n')[0]).toBe(
      '#:schema https://raw.githubusercontent.com/stowersjoshua/vitrine/master/docs/config.schema.json',
    );
  });

  it('as written (all commented out), parses to the defaults with no warnings', () => {
    const r = parse(defaultConfigToml());
    expect(r.warnings).toEqual([]);
    expect(r.config).toEqual(parse('').config);
  });

  /** Uncomment every "# key = value" and "# [table]" line. */
  function uncomment(text: string): string {
    return text
      .split('\n')
      .map((line) => {
        const m = /^# ((?:\[[a-z0-9."-]+\]\s*)|(?:[a-z][a-z0-9-]*\s*=\s*\S.*))$/.exec(line);
        return m ? m[1]! : line;
      })
      .join('\n');
  }

  it('documents every key: uncommented, it is valid and parses with no warnings', () => {
    const active = uncomment(example);
    const { config, warnings } = parse(active);
    expect(warnings).toEqual([]);

    // Every documented table and key is really in use.
    const raw = active.split('\n').filter((l) => /^[a-z[]/.test(l));
    const keysIn = (table: string) => {
      const start = raw.indexOf(`[${table}]`);
      const out: string[] = [];
      for (const line of raw.slice(start + 1)) {
        if (line.startsWith('[')) break;
        out.push(line.split('=')[0]!.trim());
      }
      return out.sort();
    };
    expect(keysIn('theme')).toEqual([...CONFIG_KEYS.theme].sort());
    expect(keysIn('niri')).toEqual([...CONFIG_KEYS.niri].sort());
    expect(keysIn('apps.grafana.niri')).toEqual([...CONFIG_KEYS.appNiri].sort());
    expect(keysIn('waybar')).toEqual([...CONFIG_KEYS.waybar].sort());
    expect(keysIn('profiles.work')).toEqual([...CONFIG_KEYS.profile].sort());
    const appKeys = new Set([...keysIn('apps.grafana'), ...keysIn('apps.discord'), ...keysIn('apps.outlook-personal'), 'niri']);
    expect([...appKeys].sort()).toEqual(CONFIG_KEYS.app.filter((k) => k !== 'adapters').sort());

    // And the examples do what they say.
    expect(config.apps.discord).toBeUndefined();
    expect(config.apps['outlook-personal']!.adapters).toEqual(['fluent']);
    expect(config.apps.outlook!.niri).toMatchObject({ columnWidth: 0.5, workspace: 'mail', bind: 'Mod+Shift+O' });
    expect(config.apps.grafana!.url).toBe('https://grafana.example.com/');
    expect(config.apps.grafana!.badgePattern).toBe(String.raw`^\((\d+)\)`);
    expect(config.theme.monoFont).toBe('JetBrains Mono');
    expect(config.waybar.icons).toMatchObject({ outlook: '✉', teams: '💬' });
    expect(config.profiles.work).toEqual({ name: 'work', apps: ['outlook', 'teams', 'google-messages'], delayMs: 400, focus: 'outlook' });
  });

  /** Uncomment exactly the lines matching `re` (first-run review #8: one key at a time). */
  function uncommentOnly(text: string, re: RegExp): string {
    return text
      .split('\n')
      .map((l) => (re.test(l) ? l.replace(/^# /, '') : l))
      .join('\n');
  }

  it('uncommenting a single key lands it in its table (live [theme], [niri] and [waybar] headers)', () => {
    const opacity = parse(uncommentOnly(example, /^# opacity = 0\.78$/));
    expect(opacity.warnings).toEqual([]);
    expect(opacity.config.theme.opacity).toBe(0.78);
    const radius = parse(uncommentOnly(example, /^# corner-radius = 14$/));
    expect(radius.warnings).toEqual([]);
    expect(radius.config.niri.cornerRadius).toBe(14);
    const format = parse(uncommentOnly(example, /^# format = "\{apps\}"$/));
    expect(format.warnings).toEqual([]);
    // A profile key without its header lands in [waybar]: the warning says where it belongs.
    const stray = parse(uncommentOnly(example, /^# delay-ms = 400$/));
    expect(stray.warnings).toEqual(['waybar.delay-ms: unknown key here; "delay-ms" belongs under [profiles.<name>]']);
  });

  it('shows the include line that `vitrine niri --write` prints', () => {
    expect(example).toContain('include optional=true "vitrine.kdl"');
    expect(example).not.toMatch(/include "vitrine\.kdl"/);
  });

  it('lists every preset id', () => {
    for (const id of PRESET_IDS) expect(example).toMatch(new RegExp(`\\s${id}(\\s|$)`));
  });
});

describe('misplaced keys (first-run review #8)', () => {
  it('names the table a key belongs to instead of a misleading "did you mean"', () => {
    expect(parse('opacity = 0.5\n').warnings).toEqual(['opacity: unknown key here; "opacity" belongs under [theme] or [apps.<id>]']);
    expect(parse('[theme]\ncorner-radius = 20\n').warnings).toEqual(['theme.corner-radius: unknown key here; "corner-radius" belongs under [niri]']);
    expect(parse('[niri]\nradius = 20\n').warnings).toEqual(['niri.radius: unknown key here; "radius" belongs under [theme]']);
    expect(parse('[apps.outlook]\nbind = "Mod+O"\n').warnings).toEqual(['apps.outlook.bind: unknown key here; "bind" belongs under [apps.outlook.niri]']);
    expect(parse('[theme]\nblur = true\n').warnings).toEqual(['theme.blur: unknown key here; "blur" belongs under [niri] or [apps.<id>.niri]']);
    // Typos still get a suggestion.
    expect(parse('[theme]\nopacty = 0.5\n').warnings).toEqual(['theme.opacty: unknown key (did you mean "opacity"?)']);
  });
});

describe('docs/config.schema.json', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(repoRoot, 'docs', 'config.schema.json'), 'utf8'));
  const app = schema.definitions.app;
  const keys = (o: { properties: object }) => Object.keys(o.properties).sort();

  it('knows exactly the keys the loader knows', () => {
    expect(keys(schema)).toEqual([...CONFIG_KEYS.root].sort());
    expect(keys(schema.properties.theme)).toEqual([...CONFIG_KEYS.theme].sort());
    expect(keys(schema.properties.niri)).toEqual([...CONFIG_KEYS.niri].sort());
    expect(keys(app)).toEqual([...CONFIG_KEYS.app].sort());
    expect(keys(app.properties.niri)).toEqual([...CONFIG_KEYS.appNiri].sort());
    expect(keys(schema.properties.waybar)).toEqual([...CONFIG_KEYS.waybar].sort());
    expect(keys(schema.definitions.profile)).toEqual([...CONFIG_KEYS.profile].sort());
    expect(schema.properties.profiles.additionalProperties).toEqual({ $ref: '#/definitions/profile' });
  });

  it('lists every preset', () => {
    expect(Object.keys(schema.properties.apps.properties)).toEqual([...PRESET_IDS]);
    expect(app.properties.preset.enum).toEqual([...PRESET_IDS]);
  });

  it('documents the same defaults and limits', () => {
    const theme = schema.properties.theme.properties;
    expect(theme.source.default).toBe(DEFAULT_THEME.source);
    expect(theme.scheme.default).toBe(DEFAULT_THEME.scheme);
    expect(theme.opacity.default).toBe(DEFAULT_THEME.opacity);
    expect(theme.radius.default).toBe(DEFAULT_THEME.radius);
    expect(theme.fallback.default).toBe(DEFAULT_THEME.fallback);
    expect(theme.watch.default).toBe(DEFAULT_THEME.watch);
    expect([theme.opacity.minimum, theme.opacity.maximum]).toEqual([0.15, 1]);
    expect([theme.radius.minimum, theme.radius.maximum]).toEqual([0, 48]);
    const niri = schema.properties.niri.properties;
    expect(niri['corner-radius'].default).toBe(DEFAULT_NIRI.cornerRadius);
    expect(niri.blur.default).toBe(DEFAULT_NIRI.blur);
    expect(niri.xray.default).toBe(DEFAULT_NIRI.xray);
    expect(app.properties.permissions.default).toEqual(APP_DEFAULTS.permissions);
    expect(app.properties.zoom.default).toBe(APP_DEFAULTS.zoom);
    expect(app.properties['user-agent'].default).toBe(APP_DEFAULTS.userAgent);
    expect(schema.properties.apps.propertyNames.pattern).toBe('^[a-z0-9][a-z0-9-]{0,40}$');
    const waybar = schema.properties.waybar.properties;
    expect(waybar.format.default).toBe(DEFAULT_WAYBAR.format);
    expect(waybar['format-idle'].default).toBe(DEFAULT_WAYBAR.formatIdle);
    const profile = schema.definitions.profile.properties;
    expect(profile['delay-ms'].default).toBe(DEFAULT_PROFILE_DELAY_MS);
    expect([profile['delay-ms'].minimum, profile['delay-ms'].maximum]).toEqual([0, 60_000]);
    expect(schema.properties.profiles.propertyNames.pattern).toBe('^[a-z0-9][a-z0-9-]{0,40}$');
  });
});

describe('buildConfig', () => {
  it('rejects a non-object document', () => {
    const r = buildConfig(42, { env, home });
    expect(r.warnings).toHaveLength(1);
    expect(Object.keys(r.config.apps)).toEqual([...PRESET_IDS]);
  });
});

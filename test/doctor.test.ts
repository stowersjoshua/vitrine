import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { parseConfig } from '../src/core/config';
import {
  checkConfig,
  checkDesktopFiles,
  checkElectron,
  checkNiri,
  checkNotifications,
  checkPalette,
  checkPortal,
  checkTray,
  checkLibnotify,
  checkNode,
  checkSandbox,
  checkWayland,
  execProgram,
  parseLddMissing,
  parseBusctlList,
  parseDbusSendNames,
  runDoctor,
  type BusNames,
  type DoctorProbe,
} from '../src/core/doctor';
import { desktopEntry } from '../src/core/desktop';
import { generateNiriKdl } from '../src/core/niri';
import type { VitrineConfig } from '../src/core/types';

const home = '/home/ada';
const goodEnv = {
  HOME: home,
  WAYLAND_DISPLAY: 'wayland-1',
  XDG_SESSION_TYPE: 'wayland',
  NIRI_SOCKET: '/run/user/1000/niri.wayland-1.42.sock',
  XDG_RUNTIME_DIR: '/run/user/1000',
};

function config(toml = '', env = goodEnv): { config: VitrineConfig; warnings: string[] } {
  return parseConfig(toml, { env, home, path: '/home/ada/.config/vitrine/config.toml' });
}

const healthyBus: BusNames = {
  names: [
    'org.freedesktop.DBus',
    'org.freedesktop.portal.Desktop',
    'org.freedesktop.impl.portal.desktop.gnome',
    'org.freedesktop.Notifications',
    'org.kde.StatusNotifierWatcher',
  ],
  activatable: [],
};

/** A probe over an in-memory filesystem. */
function fakeProbe(over: Partial<DoctorProbe> & { files?: Record<string, string> } = {}): DoctorProbe {
  const files = over.files ?? {};
  const env = over.env ?? goodEnv;
  return {
    env,
    niriVersion: async () => '26.04 (abc1234)',
    readFile: (p) => files[p],
    exists: (p) => p in files || p === '/run/user/1000/pipewire-0' || p === '/usr/bin/node',
    listDir: (d) => Object.keys(files).filter((f) => path.dirname(f) === d).map((f) => path.basename(f)),
    which: () => undefined,
    processes: async () => ['niri', 'pipewire', 'xdg-desktop-portal'],
    busNames: async () => healthyBus,
    electron: () => ({ path: '/x/electron', version: '45.5.0', built: true }),
    palette: async () => ({ source: 'matugen:/home/ada/.cache/matugen/colors.json', warnings: [] }),
    niriRules: (cfg, version) => generateNiriKdl(cfg, { ...(version ? { version } : {}), launcher: ['vitrine'] }).text,
    ...over,
  };
}

function healthyFiles(cfg: VitrineConfig): Record<string, string> {
  const outlook = cfg.apps.outlook!;
  return {
    '/home/ada/.config/niri/config.kdl': 'input {}\ninclude optional=true "vitrine.kdl"\n',
    '/home/ada/.config/niri/vitrine.kdl': generateNiriKdl(cfg, { version: { major: 26, minor: 4 }, launcher: ['vitrine'] }).text,
    '/home/ada/.config/vitrine/config.toml': '',
    '/home/ada/.local/share/applications/vitrine-outlook.desktop': desktopEntry({ app: outlook, exec: ['/usr/bin/node', '/opt/vitrine/bin/vitrine.js', 'run', 'outlook'], icon: 'vitrine-outlook' }),
    '/home/ada/.local/share/applications/firefox.desktop': '[Desktop Entry]\nExec=firefox\n',
  };
}

describe('runDoctor', () => {
  it('passes on a healthy niri desktop', async () => {
    const { config: cfg, warnings } = config();
    const checks = await runDoctor(fakeProbe({ files: healthyFiles(cfg) }), { config: cfg, configWarnings: warnings, configFile: '/home/ada/.config/vitrine/config.toml' });
    expect(checks.filter((c) => c.level !== 'ok')).toEqual([]);
    expect(checks.map((c) => c.id)).toEqual([
      'wayland',
      'niri',
      'niri-rules',
      'niri-include',
      'electron',
      'portal',
      'portal-backend',
      'pipewire',
      'notifications',
      'tray',
      'palette',
      'config',
      'desktop',
    ]);
    expect(checks.find((c) => c.id === 'desktop')!.detail).toBe('installed: outlook');
  });

  it('flags a stale rules file and a missing include with the exact line', async () => {
    const { config: cfg } = config('[apps.outlook.niri]\nbind = "Mod+O"\n');
    const files = healthyFiles(config().config); // generated before the bind was added
    files['/home/ada/.config/niri/config.kdl'] = 'binds {}\n';
    const checks = await runDoctor(fakeProbe({ files }), { config: cfg, configWarnings: [], configFile: '/x' });
    expect(checks.find((c) => c.id === 'niri-rules')).toMatchObject({ level: 'warn', detail: expect.stringMatching(/out of date/) });
    expect(checks.find((c) => c.id === 'niri-include')).toMatchObject({
      level: 'warn',
      fix: 'Add near the end of ~/.config/niri/config.kdl: include optional=true "vitrine.kdl"',
    });
  });

  it('fails without Wayland or Electron, and exits non-zero overall', async () => {
    const { config: cfg } = config();
    const env = { HOME: home };
    const checks = await runDoctor(fakeProbe({ env, files: healthyFiles(cfg), electron: () => ({ error: 'the electron package is not installed' }) }), {
      config: cfg,
      configWarnings: [],
      configFile: '/x',
    });
    expect(checks.filter((c) => c.level === 'fail').map((c) => c.id)).toEqual(['wayland', 'electron']);
    expect(checks.find((c) => c.id === 'niri')).toMatchObject({ level: 'warn', detail: expect.stringMatching(/NIRI_SOCKET/) });
  });
});

describe('individual checks', () => {
  it('Wayland', () => {
    expect(checkWayland(goodEnv).level).toBe('ok');
    expect(checkWayland({ WAYLAND_DISPLAY: 'wayland-1', XDG_SESSION_TYPE: 'tty' })).toMatchObject({ level: 'warn', detail: expect.stringMatching(/XDG_SESSION_TYPE=tty/) });
    expect(checkWayland({ XDG_SESSION_TYPE: 'x11' }).level).toBe('fail');
  });

  it('niri version gates blur', () => {
    expect(checkNiri(goodEnv, '26.04 (abc)').result.level).toBe('ok');
    const old = checkNiri(goodEnv, '25.11 (abc)');
    expect(old.result).toMatchObject({ level: 'warn', detail: expect.stringMatching(/no blur/) });
    expect(old.version).toEqual({ major: 25, minor: 11 });
    expect(checkNiri(goodEnv, undefined).result.detail).toMatch(/no answer/);
    expect(checkNiri(goodEnv, 'git-main').result.detail).toMatch(/unrecognised/);
  });

  it('Electron', () => {
    expect(checkElectron({ path: '/e', version: '45.5.0', built: true }).level).toBe('ok');
    expect(checkElectron({ path: '/e', built: false })).toMatchObject({ level: 'fail', fix: 'Run `npm run build`.' });
    expect(checkElectron({ version: '45.5.0', error: 'not downloaded' }).fix).toMatch(/install-electron/);
  });

  it('portal stack', () => {
    expect(checkPortal(healthyBus, []).map((c) => c.level)).toEqual(['ok', 'ok']);
    const gtkOnly = checkPortal({ names: ['org.freedesktop.portal.Desktop', 'org.freedesktop.impl.portal.desktop.gtk'], activatable: [] }, []);
    expect(gtkOnly[1]).toMatchObject({ level: 'warn', detail: expect.stringMatching(/cannot screencast/) });
    const onDemand = checkPortal({ names: [], activatable: ['org.freedesktop.portal.Desktop', 'org.freedesktop.impl.portal.desktop.gnome'] }, undefined);
    expect(onDemand.map((c) => c.level)).toEqual(['ok', 'ok']);
    expect(onDemand[0]!.detail).toMatch(/on demand/);
    expect(checkPortal(undefined, ['xdg-desktop-portal', 'xdg-desktop-portal-gnome']).map((c) => c.level)).toEqual(['ok', 'ok']);
    expect(checkPortal(undefined, undefined)[0]!.level).toBe('warn');
    expect(checkPortal({ names: [], activatable: [] }, [])[0]!.level).toBe('warn');
  });

  it('notifications and tray', () => {
    expect(checkNotifications(healthyBus).level).toBe('ok');
    expect(checkNotifications({ names: [], activatable: ['org.freedesktop.Notifications'] }).detail).toMatch(/on demand/);
    expect(checkNotifications({ names: [], activatable: [] }).level).toBe('warn');
    expect(checkNotifications(undefined).level).toBe('warn');
    const { config: cfg } = config();
    expect(checkTray(healthyBus, cfg).level).toBe('ok');
    expect(checkTray({ names: [], activatable: [] }, cfg)).toMatchObject({ level: 'warn', detail: expect.stringMatching(/google-messages/) });
    // Without a tray host a keep-alive app quits on close; nothing is left hidden to raise.
    expect(checkTray({ names: [], activatable: [] }, cfg).fix).toMatch(/closing a keep-alive app quits it/);
    const noTray = config(Object.keys(cfg.apps).map((id) => `[apps.${id}]\ntray = false\n`).join('\n')).config;
    expect(checkTray({ names: [], activatable: [] }, noTray).detail).toBe('no app uses the tray');
  });

  it('palette and config', () => {
    const { config: cfg } = config();
    expect(checkPalette({ source: 'pywal:/x', warnings: [] }, cfg.theme)).toMatchObject({ level: 'ok', detail: 'pywal:/x' });
    expect(checkPalette({ source: 'builtin:vitrine-dusk', warnings: ['no matugen colours'] }, cfg.theme).level).toBe('warn');
    expect(checkPalette({ error: 'Cannot find module' }, cfg.theme).level).toBe('warn');
    const bad = config('[theme]\nopacity = "lots"\n');
    const c = checkConfig({ config: bad.config, configWarnings: bad.warnings, configFile: '/home/ada/.config/vitrine/config.toml' }, () => true, goodEnv);
    expect(c.level).toBe('warn');
    expect(c.detail).toMatch(/^~\/\.config\/vitrine\/config\.toml: 1 problem\(s\):\n {2}- theme\.opacity/);
  });

  it('desktop files: broken Exec and leftovers', () => {
    const { config: cfg } = config();
    const files = healthyFiles(cfg);
    files['/home/ada/.local/share/applications/vitrine-teams.desktop'] = desktopEntry({
      app: cfg.apps.teams!,
      exec: ['/old/node', '/opt/vitrine/bin/vitrine.js', 'run', 'teams'],
      icon: 'vitrine-teams',
    });
    expect(checkDesktopFiles(fakeProbe({ files }), cfg)).toMatchObject({ level: 'fail', detail: 'Exec program missing for teams (/old/node)' });

    const removed = config('[apps.outlook]\nenabled = false\n').config;
    const leftovers = checkDesktopFiles(fakeProbe({ files: healthyFiles(cfg) }), removed);
    expect(leftovers).toMatchObject({ level: 'warn', fix: 'vitrine uninstall outlook' });
    expect(checkDesktopFiles(fakeProbe({ files: {} }), cfg).detail).toBe('none installed');
  });
});

describe('first-run checks: Node, Electron libraries, sandbox, libnotify', () => {
  const sysFiles = { '/proc/sys/user/max_user_namespaces': '63432\n' };
  const healthy = (over: Partial<DoctorProbe> = {}, files: Record<string, string> = {}) => {
    const { config: cfg } = config();
    return fakeProbe({
      files: { ...healthyFiles(cfg), ...sysFiles, ...files },
      nodeVersion: () => 'v24.21.0',
      which: (c) => (c === 'ldd' || c === 'ldconfig' ? `/usr/bin/${c}` : undefined),
      run: async (cmd) =>
        cmd.endsWith('ldd')
          ? { code: 0, stdout: '\tlibgtk-3.so.0 => /usr/lib/libgtk-3.so.0 (0x7f)\n\tlibnss3.so => /usr/lib/libnss3.so (0x7f)\n', stderr: '' }
          : { code: 0, stdout: '\tlibnotify.so.4 (libc6,x86-64) => /usr/lib/libnotify.so.4\n', stderr: '' },
      stat: () => ({ mode: 0o100755, uid: 1000 }),
      ...over,
    });
  };

  it('all pass on a healthy desktop, in order', async () => {
    const { config: cfg } = config();
    const checks = await runDoctor(healthy(), { config: cfg, configWarnings: [], configFile: '/home/ada/.config/vitrine/config.toml' });
    expect(checks.filter((c) => c.level !== 'ok')).toEqual([]);
    expect(checks.map((c) => c.id)).toEqual([
      'wayland',
      'niri',
      'niri-rules',
      'niri-include',
      'node',
      'electron',
      'electron-libs',
      'sandbox',
      'portal',
      'portal-backend',
      'pipewire',
      'notifications',
      'libnotify',
      'tray',
      'palette',
      'config',
      'desktop',
    ]);
  });

  it('Node older than 22.12 fails; a packaged build has no Node check', () => {
    expect(checkNode('v22.12.0')?.level).toBe('ok');
    expect(checkNode('v24.0.1')?.level).toBe('ok');
    expect(checkNode('v22.11.0')).toMatchObject({ level: 'fail', detail: expect.stringContaining('22.12') });
    expect(checkNode('v20.18.1')?.level).toBe('fail');
    expect(checkNode(undefined)).toBeUndefined();
  });

  it('reports shared libraries ldd cannot find', async () => {
    expect(parseLddMissing('\tlibcups.so.2 => not found\n\tlibc.so.6 => /usr/lib/libc.so.6 (0x1)\n\tlibasound.so.2 => not found\n')).toEqual([
      'libcups.so.2',
      'libasound.so.2',
    ]);
    const { config: cfg } = config();
    const probe = healthy({ run: async () => ({ code: 0, stdout: '\tlibcups.so.2 => not found\n', stderr: '' }) });
    const checks = await runDoctor(probe, { config: cfg, configWarnings: [], configFile: '/x' });
    expect(checks.find((c) => c.id === 'electron-libs')).toMatchObject({ level: 'fail', detail: expect.stringContaining('libcups.so.2') });
  });

  it('libnotify: ldconfig, then the usual library directories', async () => {
    const without = healthy({ run: async () => ({ code: 0, stdout: '\tlibc.so.6 (libc6,x86-64) => /usr/lib/libc.so.6\n', stderr: '' }) });
    expect(await checkLibnotify(without)).toMatchObject({ level: 'warn', fix: expect.stringContaining('libnotify4') });
    const noLdconfig = healthy({ which: () => undefined }, { '/usr/lib64/libnotify.so.4': '' });
    expect(await checkLibnotify(noLdconfig)).toMatchObject({ level: 'ok', detail: expect.stringContaining('/usr/lib64/libnotify.so.4') });
  });

  it('sandbox: user namespaces, AppArmor and a setuid chrome-sandbox', () => {
    const electron = '/opt/vitrine/node_modules/electron/dist/electron';
    expect(checkSandbox(healthy(), electron)?.level).toBe('ok');
    const hardened = healthy({}, { '/proc/sys/kernel/unprivileged_userns_clone': '0\n' });
    expect(checkSandbox(hardened, electron)).toMatchObject({
      level: 'fail',
      detail: expect.stringContaining('kernel.unprivileged_userns_clone = 0'),
      fix: expect.stringContaining('sudo chmod 4755 /opt/vitrine/node_modules/electron/dist/chrome-sandbox'),
    });
    const ubuntu = healthy({}, { '/proc/sys/kernel/apparmor_restrict_unprivileged_userns': '1\n' });
    expect(checkSandbox(ubuntu, electron)).toMatchObject({ level: 'fail', fix: expect.stringContaining('AppArmor') });
    const suid = healthy({ stat: () => ({ mode: 0o104755, uid: 0 }) }, { '/proc/sys/kernel/unprivileged_userns_clone': '0\n' });
    expect(checkSandbox(suid, electron)).toMatchObject({ level: 'ok', detail: expect.stringContaining('setuid root') });
    expect(checkSandbox(healthy(), undefined)).toBeUndefined();
  });
});

describe('probe parsers', () => {
  it('parses busctl output', () => {
    const out = [
      ':1.1                        1109 systemd         ada :1.1          user@1000.service - -',
      'org.a11y.Bus                   - -               -              (activatable) -                     - -',
      'org.freedesktop.Notifications 2211 mako           ada :1.40         user@1000.service - -',
      '',
    ].join('\n');
    expect(parseBusctlList(out)).toEqual({ names: ['org.freedesktop.Notifications'], activatable: ['org.a11y.Bus'] });
  });

  it('parses dbus-send output', () => {
    const out = 'method return time=1 sender=org.freedesktop.DBus\n   array [\n      string "org.freedesktop.DBus"\n      string ":1.4"\n      string "org.kde.StatusNotifierWatcher"\n   ]\n';
    expect(parseDbusSendNames(out)).toEqual(['org.freedesktop.DBus', 'org.kde.StatusNotifierWatcher']);
  });

  it('reads the Exec program', () => {
    expect(execProgram('[Desktop Entry]\nExec=/usr/bin/node /x/vitrine.js run a\n')).toBe('/usr/bin/node');
    expect(execProgram('Exec="/opt/My Apps/node" run\n')).toBe('/opt/My Apps/node');
    expect(execProgram('Name=x\n')).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import {
  allPaths,
  appDataDir,
  applicationsDir,
  cacheDir,
  configDir,
  configFile,
  dataDir,
  expandHome,
  homeDir,
  iconsDir,
  niriConfigDir,
  runtimeDir,
  stateDir,
  vitrineHome,
} from '../src/core/paths';

const home = '/home/ada';
const bare = { env: {}, home, tmpdir: '/tmp', uid: 1000 };

describe('expandHome', () => {
  it('expands ~ and ~/', () => {
    expect(expandHome('~', { home })).toBe(home);
    expect(expandHome('~/x/y.css', { home })).toBe('/home/ada/x/y.css');
  });
  it('leaves other paths alone', () => {
    expect(expandHome('/etc/x', { home })).toBe('/etc/x');
    expect(expandHome('rel/x', { home })).toBe('rel/x');
    expect(expandHome('~bob/x', { home })).toBe('~bob/x');
    expect(expandHome('a/~/b', { home })).toBe('a/~/b');
  });
  it('uses $HOME from the injected env when no home is given', () => {
    expect(homeDir({ env: { HOME: '/home/env' } })).toBe('/home/env');
    expect(expandHome('~/a', { env: { HOME: '/home/env' } })).toBe('/home/env/a');
  });
});

describe('XDG defaults', () => {
  it('falls back to ~/.config, ~/.local/share, ~/.local/state, ~/.cache', () => {
    expect(configDir(bare)).toBe('/home/ada/.config/vitrine');
    expect(configFile(bare)).toBe('/home/ada/.config/vitrine/config.toml');
    expect(dataDir(bare)).toBe('/home/ada/.local/share/vitrine');
    expect(stateDir(bare)).toBe('/home/ada/.local/state/vitrine');
    expect(cacheDir(bare)).toBe('/home/ada/.cache/vitrine');
    expect(applicationsDir(bare)).toBe('/home/ada/.local/share/applications');
    expect(iconsDir(bare)).toBe('/home/ada/.local/share/icons/hicolor');
    expect(niriConfigDir(bare)).toBe('/home/ada/.config/niri');
  });

  it('honours XDG variables', () => {
    const o = {
      home,
      env: {
        XDG_CONFIG_HOME: '/x/config',
        XDG_DATA_HOME: '/x/data',
        XDG_STATE_HOME: '/x/state',
        XDG_CACHE_HOME: '/x/cache',
        XDG_RUNTIME_DIR: '/run/user/1000',
      },
    };
    expect(configDir(o)).toBe('/x/config/vitrine');
    expect(dataDir(o)).toBe('/x/data/vitrine');
    expect(appDataDir('outlook', o)).toBe('/x/data/vitrine/apps/outlook');
    expect(stateDir(o)).toBe('/x/state/vitrine');
    expect(cacheDir(o)).toBe('/x/cache/vitrine');
    expect(runtimeDir(o)).toBe('/run/user/1000/vitrine');
    expect(applicationsDir(o)).toBe('/x/data/applications');
    expect(iconsDir(o)).toBe('/x/data/icons/hicolor');
    expect(niriConfigDir(o)).toBe('/x/config/niri');
  });

  it('ignores relative or empty XDG values, as the spec requires', () => {
    const o = { home, env: { XDG_CONFIG_HOME: 'relative/dir', XDG_DATA_HOME: '' } };
    expect(configDir(o)).toBe('/home/ada/.config/vitrine');
    expect(dataDir(o)).toBe('/home/ada/.local/share/vitrine');
  });

  it('falls back to a per-user tmp dir without XDG_RUNTIME_DIR', () => {
    expect(runtimeDir(bare)).toBe('/tmp/vitrine-1000');
    expect(runtimeDir({ ...bare, env: { XDG_RUNTIME_DIR: 'not/absolute' } })).toBe('/tmp/vitrine-1000');
  });
});

describe('VITRINE_HOME', () => {
  const o = { home, env: { VITRINE_HOME: '/dev/vh', XDG_CONFIG_HOME: '/x/config', XDG_RUNTIME_DIR: '/run/user/1' } };

  it('puts everything under one root', () => {
    expect(vitrineHome(o)).toBe('/dev/vh');
    expect(configDir(o)).toBe('/dev/vh/config');
    expect(configFile(o)).toBe('/dev/vh/config/config.toml');
    expect(dataDir(o)).toBe('/dev/vh/data');
    expect(appDataDir('teams', o)).toBe('/dev/vh/data/apps/teams');
    expect(stateDir(o)).toBe('/dev/vh/state');
    expect(cacheDir(o)).toBe('/dev/vh/cache');
    expect(runtimeDir(o)).toBe('/dev/vh/run');
    expect(applicationsDir(o)).toBe('/dev/vh/applications');
    expect(iconsDir(o)).toBe('/dev/vh/icons/hicolor');
    expect(niriConfigDir(o)).toBe('/dev/vh/niri');
  });

  it('expands ~ and resolves relative roots', () => {
    expect(vitrineHome({ home, env: { VITRINE_HOME: '~/vh' } })).toBe('/home/ada/vh');
    expect(vitrineHome({ home, env: { VITRINE_HOME: '.vitrine-dev' } })).toBe(path.resolve('.vitrine-dev'));
    expect(vitrineHome({ home, env: { VITRINE_HOME: '' } })).toBeUndefined();
  });

  it('allPaths lists every location', () => {
    const all = allPaths(o);
    expect(Object.values(all).every((p) => p.startsWith('/dev/vh/'))).toBe(true);
    expect(Object.keys(all)).toContain('niriConfigDir');
  });
});

describe('VITRINE_CONFIG', () => {
  it('overrides the config file path, even with VITRINE_HOME', () => {
    expect(configFile({ home, env: { VITRINE_CONFIG: '/etc/v.toml' } })).toBe('/etc/v.toml');
    expect(configFile({ home, env: { VITRINE_CONFIG: '~/v.toml', VITRINE_HOME: '/vh' } })).toBe('/home/ada/v.toml');
    // configDir is unaffected
    expect(configDir({ home, env: { VITRINE_CONFIG: '/etc/v.toml' } })).toBe('/home/ada/.config/vitrine');
  });
});

describe('appDataDir', () => {
  it('rejects ids that could escape the data directory', () => {
    for (const bad of ['', '.', '..', '../x', 'a/b', 'a\\b']) {
      expect(() => appDataDir(bad, bare)).toThrow(/Invalid app id/);
    }
  });
});

describe('defaults', () => {
  it('reads process.env when no options are given', () => {
    expect(path.isAbsolute(configDir())).toBe(true);
    expect(configFile().endsWith('.toml')).toBe(true);
  });
});

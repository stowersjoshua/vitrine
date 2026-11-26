/**
 * `vitrine doctor`: environment checks.
 *
 * Every check is a function of a {@link DoctorProbe} (the only way checks see the system)
 * plus the loaded config, so tests drive them with a fake probe. {@link createSystemProbe}
 * is the real implementation: /proc for processes, busctl (or dbus-send) for session bus
 * names, niri IPC for the version.
 *
 * Levels: ok (✓), warn (!: works, but something is degraded or missing), fail (✗: Vitrine
 * can't work as intended). `vitrine doctor` exits 1 when any check fails.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ThemeSettings, VitrineConfig } from './types';
import { applicationsDir, homeDir, type Env } from './paths';
import { desktopFileAppId, desktopFileName } from './desktop';
import { includeLine, isGeneratedKdl, niriConfigFile, rulesIncluded, supports } from './niri';
import { formatNiriVersion, niriVersion, parseNiriVersion, type NiriVersion } from './niri-ipc';

export type CheckLevel = 'ok' | 'warn' | 'fail';

export interface CheckResult {
  id: string;
  title: string;
  level: CheckLevel;
  detail: string;
  /** What to do about it (absent when ok). */
  fix?: string;
}

export interface BusNames {
  /** Names currently owned on the session bus. */
  names: string[];
  /** Names that D-Bus can start on demand. */
  activatable: string[];
}

export interface ElectronProbe {
  path?: string;
  version?: string;
  error?: string;
  /** dist/main/main.js exists (false: `npm run build` needed); undefined when not applicable. */
  built?: boolean;
}

export type PaletteProbe = { source: string; warnings: string[] } | { error: string };

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

/** Owner and permission bits of a file. */
export interface FileStat {
  mode: number;
  uid: number;
}

export interface DoctorProbe {
  env: Env;
  /** niri's version string over IPC; undefined when niri isn't reachable. */
  niriVersion(): Promise<string | undefined>;
  readFile(p: string): string | undefined;
  exists(p: string): boolean;
  listDir(p: string): string[];
  which(cmd: string): string | undefined;
  /** Program names (argv[0] basenames) of running processes; undefined when unknown. */
  processes(): Promise<string[] | undefined>;
  /** Session bus names; undefined when D-Bus can't be queried. */
  busNames(): Promise<BusNames | undefined>;
  electron(): ElectronProbe;
  palette(theme: ThemeSettings): Promise<PaletteProbe>;
  /** The KDL `vitrine niri --write` would generate now, for the staleness check. */
  niriRules(config: VitrineConfig, version?: NiriVersion): string;
  /** Node's version when the CLI runs under plain Node (a source checkout); undefined otherwise. */
  nodeVersion?(): string | undefined;
  /** Run a program (ldd, ldconfig); undefined when the probe can't run programs. */
  run?(cmd: string, args: readonly string[]): Promise<RunResult>;
  /** stat(2) of a path; undefined when it doesn't exist. */
  stat?(p: string): FileStat | undefined;
}

export interface DoctorInput {
  config: VitrineConfig;
  configWarnings: string[];
  /** Path of the config file (whether or not it exists). */
  configFile: string;
}

const ok = (id: string, title: string, detail: string): CheckResult => ({ id, title, level: 'ok', detail });
const warn = (id: string, title: string, detail: string, fix: string): CheckResult => ({ id, title, level: 'warn', detail, fix });
const fail = (id: string, title: string, detail: string, fix: string): CheckResult => ({ id, title, level: 'fail', detail, fix });

function set(v: string | undefined): v is string {
  return v !== undefined && v.trim() !== '';
}

function tilde(p: string, env: Env): string {
  const home = homeDir({ env });
  return p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
}

// ---------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------

export function checkWayland(env: Env): CheckResult {
  const title = 'Wayland session';
  const display = env.WAYLAND_DISPLAY;
  const type = env.XDG_SESSION_TYPE;
  if (!set(display)) {
    return fail(
      'wayland',
      title,
      `WAYLAND_DISPLAY is not set${set(type) ? ` (XDG_SESSION_TYPE=${type})` : ''}`,
      'Run Vitrine inside a Wayland session (niri). Over SSH or on X11 windows open under X11 without blur or app-ids.',
    );
  }
  if (type !== 'wayland') {
    return warn(
      'wayland',
      title,
      `WAYLAND_DISPLAY=${display}, but XDG_SESSION_TYPE=${set(type) ? type : '(unset)'}`,
      'Start niri with niri-session (or a display manager) so XDG_SESSION_TYPE=wayland; `vitrine run` passes --ozone-platform=wayland anyway, but other Electron apps will pick X11.',
    );
  }
  return ok('wayland', title, `WAYLAND_DISPLAY=${display}, XDG_SESSION_TYPE=wayland`);
}

export function checkNiri(env: Env, versionString: string | undefined): { result: CheckResult; version?: NiriVersion } {
  const title = 'niri';
  if (!set(env.NIRI_SOCKET)) {
    return {
      result: warn(
        'niri',
        title,
        'not running under niri (NIRI_SOCKET is not set)',
        'Vitrine still works, but window rules, blur and IPC focus need niri >= 26.04.',
      ),
    };
  }
  if (versionString === undefined) {
    return {
      result: warn('niri', title, `no answer from ${env.NIRI_SOCKET}`, 'Is niri still running? A stale NIRI_SOCKET is common in terminals started before a niri restart.'),
    };
  }
  const version = parseNiriVersion(versionString);
  if (!version) {
    return { result: warn('niri', title, `unrecognised version "${versionString}"`, 'Generating rules for niri 26.04; pass --niri-version to `vitrine niri` if that is wrong.') };
  }
  if (!supports(version, 'backgroundEffect')) {
    return {
      version,
      result: warn('niri', title, `niri ${versionString}: no blur (background-effect needs >= 26.04)`, 'Upgrade niri to 26.04 or newer, then run `vitrine niri --write`.'),
    };
  }
  return { version, result: ok('niri', title, `niri ${versionString}`) };
}

export function checkNiriRules(probe: DoctorProbe, input: DoctorInput, version: NiriVersion | undefined): CheckResult[] {
  const env = probe.env;
  const rulesFile = input.config.niri.rulesFile;
  const out: CheckResult[] = [];
  const userConfig = niriConfigFile({ env });
  const text = probe.readFile(rulesFile);
  const expected = probe.niriRules(input.config, version);

  if (text === undefined) {
    out.push(warn('niri-rules', 'niri rules file', `${tilde(rulesFile, env)} does not exist`, 'Run `vitrine niri --write`.'));
  } else if (!isGeneratedKdl(text)) {
    out.push(warn('niri-rules', 'niri rules file', `${tilde(rulesFile, env)} was not generated by Vitrine`, 'Move it away, or set [niri] rules-file to another path, then run `vitrine niri --write`.'));
  } else if (text !== expected) {
    out.push(warn('niri-rules', 'niri rules file', `${tilde(rulesFile, env)} is out of date with your config`, 'Run `vitrine niri --write`.'));
  } else {
    out.push(ok('niri-rules', 'niri rules file', `${tilde(rulesFile, env)} is up to date`));
  }

  if (version && !supports(version, 'include')) {
    out.push(warn('niri-include', 'niri include', `niri ${formatNiriVersion(version)} has no include directive`, `Upgrade niri, or paste ${tilde(rulesFile, env)} into ${tilde(userConfig, env)}.`));
    return out;
  }
  const search = rulesIncluded(rulesFile, (p) => probe.readFile(p), { env });
  if (search.missingEntry) {
    out.push(warn('niri-include', 'niri include', `${tilde(userConfig, env)} not found`, `Create your niri config and add: ${includeLine(rulesFile, userConfig, homeDir({ env }), version)}`));
  } else if (search.found) {
    out.push(ok('niri-include', 'niri include', `included from ${tilde(search.found.file, env)}:${search.found.line}`));
  } else {
    out.push(
      warn(
        'niri-include',
        'niri include',
        `${tilde(userConfig, env)} does not include ${tilde(rulesFile, env)}`,
        `Add near the end of ${tilde(userConfig, env)}: ${includeLine(rulesFile, userConfig, homeDir({ env }), version)}`,
      ),
    );
  }
  return out;
}

export function checkElectron(e: ElectronProbe): CheckResult {
  const title = 'Electron';
  if (!e.path) {
    const fix = e.version
      ? 'Run `npx install-electron --no` in the Vitrine checkout to download it (about 100 MB; `npm ci` does this unless ELECTRON_SKIP_BINARY_DOWNLOAD is set), or set VITRINE_ELECTRON=/path/to/electron.'
      : 'Run `npm ci` in the Vitrine checkout (or set VITRINE_ELECTRON=/path/to/electron).';
    return fail('electron', title, e.error ?? 'Electron binary not found', fix);
  }
  if (e.built === false) return fail('electron', title, `Electron ${e.version ?? ''} found, but dist/main/main.js is missing`.replace('  ', ' '), 'Run `npm run build`.');
  return ok('electron', title, `${e.version ? `Electron ${e.version} ` : ''}${e.path}`);
}

/** Electron 45 (and its downloader, @electron/get) and vitest 5 need Node >= 22.12. */
export const MIN_NODE: readonly [number, number] = [22, 12];

export function checkNode(version: string | undefined): CheckResult | undefined {
  if (version === undefined) return undefined; // packaged build: Electron's own Node
  const m = /^v?(\d+)\.(\d+)/.exec(version.trim());
  const title = 'Node.js';
  if (!m) return warn('node', title, `unrecognised version "${version}"`, `Vitrine needs Node ${MIN_NODE.join('.')} or newer.`);
  const [major, minor] = [Number(m[1]), Number(m[2])];
  if (major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1])) return ok('node', title, `Node ${version.replace(/^v/, '')}`);
  return fail(
    'node',
    title,
    `Node ${version.replace(/^v/, '')} is too old: Electron 45's installer needs ${MIN_NODE.join('.')} or newer`,
    'Install Node 22.12+ (24 recommended; mise, nvm or your distribution), then `npm ci` and `vitrine install --all` again (launchers record the Node path).',
  );
}

/** Library names `ldd` reports as "not found". */
export function parseLddMissing(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\S+)\s+=>\s+not found/.exec(line);
    if (m && !out.includes(m[1]!)) out.push(m[1]!);
  }
  return out;
}

export async function checkElectronLibs(probe: DoctorProbe, electronPath: string | undefined): Promise<CheckResult | undefined> {
  if (!electronPath || !probe.run) return undefined;
  const ldd = probe.which('ldd');
  if (!ldd) return undefined;
  const title = 'Electron libraries';
  const r = await probe.run(ldd, [electronPath]);
  if (r.error || (r.code !== 0 && r.stdout.trim() === '')) {
    return warn('electron-libs', title, `could not run ldd on ${tilde(electronPath, probe.env)}${r.error ? ` (${r.error})` : ''}`, 'Check that the Electron binary is intact: `npx install-electron --no` re-downloads it.');
  }
  const missing = parseLddMissing(r.stdout);
  if (missing.length === 0) return ok('electron-libs', title, 'every shared library Electron links is installed');
  return fail(
    'electron-libs',
    title,
    `missing: ${missing.join(', ')} (Electron dies at start-up without them)`,
    'Install the packages that provide them: Arch `pacman -F <lib>`, Debian/Ubuntu `apt-file search <lib>`, Fedora `dnf provides "*/<lib>"`. ' +
      'Usually gtk3, nss, alsa-lib (libasound2), cups-libs (libcups2), libxkbcommon, mesa (libgbm).',
  );
}

const LIB_DIRS = ['/usr/lib', '/usr/lib64', '/lib', '/lib64', '/usr/lib/x86_64-linux-gnu', '/lib/x86_64-linux-gnu', '/usr/lib/aarch64-linux-gnu'];

/** Electron dlopen()s libnotify.so.4 for notifications; without it every web notification is dropped. */
export async function checkLibnotify(probe: DoctorProbe): Promise<CheckResult | undefined> {
  const title = 'libnotify';
  const fix = 'Install libnotify (Arch and Fedora: libnotify; Debian/Ubuntu: libnotify4). mako, swaync and dunst do not pull it in.';
  const ldconfig = probe.which('ldconfig') ?? ['/sbin/ldconfig', '/usr/sbin/ldconfig', '/usr/bin/ldconfig'].find((p) => probe.exists(p));
  if (ldconfig && probe.run) {
    const r = await probe.run(ldconfig, ['-p']);
    if (r.code === 0 && r.stdout.trim() !== '') {
      return /\blibnotify\.so\.4\b/.test(r.stdout)
        ? ok('libnotify', title, 'libnotify.so.4 is installed (web notifications work)')
        : warn('libnotify', title, 'libnotify.so.4 is not installed: Electron drops every web notification without it', fix);
    }
  }
  const found = LIB_DIRS.map((d) => path.join(d, 'libnotify.so.4')).find((p) => probe.exists(p));
  if (found) return ok('libnotify', title, `${found} (web notifications work)`);
  if (!ldconfig && !probe.run) return undefined;
  return warn('libnotify', title, 'libnotify.so.4 not found in the library path: Electron drops every web notification without it', fix);
}

/**
 * Chromium's sandbox needs either unprivileged user namespaces or a setuid-root chrome-sandbox
 * next to the Electron binary. node_modules' copy is never setuid, so a source checkout relies
 * on user namespaces, which linux-hardened, some sysctl setups and Ubuntu's AppArmor policy
 * (24.04+) take away. Electron then aborts at start-up with a FATAL sandbox error.
 */
export function checkSandbox(probe: DoctorProbe, electronPath: string | undefined): CheckResult | undefined {
  if (!electronPath) return undefined;
  const title = 'Chromium sandbox';
  const helper = path.join(path.dirname(electronPath), 'chrome-sandbox');
  const st = probe.stat?.(helper);
  const setuid = st !== undefined && st.uid === 0 && (st.mode & 0o4000) !== 0 && (st.mode & 0o111) !== 0;
  if (setuid) return ok('sandbox', title, `${tilde(helper, probe.env)} is setuid root`);

  const read = (p: string) => probe.readFile(p)?.trim();
  const clone = read('/proc/sys/kernel/unprivileged_userns_clone');
  const maxNs = read('/proc/sys/user/max_user_namespaces');
  const apparmor = read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns');
  const blocked: string[] = [];
  if (clone === '0') blocked.push('kernel.unprivileged_userns_clone = 0');
  if (maxNs === '0') blocked.push('user.max_user_namespaces = 0');
  if (apparmor === '1') blocked.push('kernel.apparmor_restrict_unprivileged_userns = 1 (AppArmor)');
  if (blocked.length === 0) {
    if (clone === undefined && maxNs === undefined) return undefined; // not Linux, or /proc unreadable
    return ok('sandbox', title, 'unprivileged user namespaces are available');
  }
  const h = tilde(helper, probe.env);
  return fail(
    'sandbox',
    title,
    `unprivileged user namespaces are off (${blocked.join(', ')}) and ${h} is not setuid root: Electron will abort at start-up`,
    `Either \`sudo chown root:root ${h} && sudo chmod 4755 ${h}\` (again after each \`npm ci\`), or allow user namespaces ` +
      `(${apparmor === '1' ? 'an AppArmor profile for the Electron binary, or ' : ''}sysctl kernel.unprivileged_userns_clone=1 / user.max_user_namespaces=10000). ` +
      'VITRINE_ELECTRON_FLAGS=--no-sandbox also works but removes a security layer.',
  );
}

function has(list: readonly string[] | undefined, name: string): boolean {
  return list?.includes(name) ?? false;
}

export function checkPortal(bus: BusNames | undefined, procs: string[] | undefined): CheckResult[] {
  const frontend =
    has(bus?.names, 'org.freedesktop.portal.Desktop') || has(procs, 'xdg-desktop-portal');
  const frontendActivatable = has(bus?.activatable, 'org.freedesktop.portal.Desktop');
  const gnome = has(bus?.names, 'org.freedesktop.impl.portal.desktop.gnome') || has(procs, 'xdg-desktop-portal-gnome');
  const gtk = has(bus?.names, 'org.freedesktop.impl.portal.desktop.gtk') || has(procs, 'xdg-desktop-portal-gtk');
  const gnomeActivatable = has(bus?.activatable, 'org.freedesktop.impl.portal.desktop.gnome');
  const out: CheckResult[] = [];
  if (bus === undefined && procs === undefined) {
    return [warn('portal', 'xdg-desktop-portal', 'could not query D-Bus or processes', 'Install busctl (systemd) or dbus-send to let doctor check the portal stack.')];
  }
  if (frontend) out.push(ok('portal', 'xdg-desktop-portal', 'running'));
  else if (frontendActivatable) out.push(ok('portal', 'xdg-desktop-portal', 'installed (starts on demand)'));
  else {
    out.push(warn('portal', 'xdg-desktop-portal', 'not running and not D-Bus activatable', 'Install xdg-desktop-portal; screen sharing, file pickers and the accent colour go through it.'));
  }
  if (gnome || gnomeActivatable) {
    out.push(ok('portal-backend', 'Screencast portal backend', `xdg-desktop-portal-gnome ${gnome ? 'running' : 'installed (starts on demand)'}${gtk ? ', gtk backend too' : ''}`));
  } else if (gtk) {
    out.push(
      warn('portal-backend', 'Screencast portal backend', 'only xdg-desktop-portal-gtk, which cannot screencast', 'Install xdg-desktop-portal-gnome (niri ships niri-portals.conf routing ScreenCast to it).'),
    );
  } else {
    out.push(warn('portal-backend', 'Screencast portal backend', 'no gnome or gtk portal backend found', 'Install xdg-desktop-portal-gnome for screen sharing in Teams / Meet.'));
  }
  return out;
}

export function checkPipewire(env: Env, procs: string[] | undefined, exists: (p: string) => boolean): CheckResult {
  const runtime = env.XDG_RUNTIME_DIR;
  const socket = set(runtime) ? path.join(runtime, 'pipewire-0') : undefined;
  if (has(procs, 'pipewire') || (socket !== undefined && exists(socket))) return ok('pipewire', 'PipeWire', 'running');
  return warn('pipewire', 'PipeWire', 'not running', 'Screen sharing on Wayland needs PipeWire (systemctl --user enable --now pipewire).');
}

export function checkNotifications(bus: BusNames | undefined): CheckResult {
  const title = 'Notifications';
  if (!bus) return warn('notifications', title, 'could not query the session bus', 'Install busctl or dbus-send so doctor can look for a notification daemon.');
  const name = 'org.freedesktop.Notifications';
  if (bus.names.includes(name)) return ok('notifications', title, `${name} is on the session bus`);
  if (bus.activatable.includes(name)) return ok('notifications', title, `${name} starts on demand`);
  return warn('notifications', title, 'no notification daemon on the session bus', 'Run mako, swaync or dunst (dunst needs a mouse binding to invoke actions for clicks to reach the app).');
}

export function checkTray(bus: BusNames | undefined, config: VitrineConfig): CheckResult {
  const title = 'Tray (StatusNotifierWatcher)';
  const trayApps = Object.values(config.apps).filter((a) => a.tray).map((a) => a.id);
  if (trayApps.length === 0) return ok('tray', title, 'no app uses the tray');
  if (!bus) return warn('tray', title, 'could not query the session bus', 'Install busctl or dbus-send.');
  if (bus.names.includes('org.kde.StatusNotifierWatcher')) return ok('tray', title, 'a tray host is running');
  return warn(
    'tray',
    title,
    `no tray host, but ${trayApps.length} app(s) use one (${trayApps.slice(0, 4).join(', ')}${trayApps.length > 4 ? ', …' : ''})`,
    'Add a tray to your bar (Waybar: the "tray" module). Until a tray host is running, closing a keep-alive app quits it instead of hiding it to the tray.',
  );
}

export function checkPalette(p: PaletteProbe, theme: ThemeSettings): CheckResult {
  const title = 'Palette';
  if ('error' in p) return warn('palette', title, `could not load the theme engine: ${p.error}`, 'Run `npm run build`.');
  const detail = `${p.source}${theme.source !== 'auto' ? ` (source = "${theme.source}")` : ''}`;
  if (p.warnings.length > 0) {
    return warn('palette', title, `${detail}; ${p.warnings.join('; ')}`, 'Run matugen, wallust or pywal, or set [theme] source / file in config.toml.');
  }
  return ok('palette', title, detail);
}

export function checkConfig(input: DoctorInput, exists: (p: string) => boolean, env: Env): CheckResult {
  const title = 'Config';
  const where = exists(input.configFile) ? tilde(input.configFile, env) : `${tilde(input.configFile, env)} (not created; defaults)`;
  const n = Object.keys(input.config.apps).length;
  if (input.configWarnings.length > 0) {
    return warn(
      'config',
      title,
      `${where}: ${input.configWarnings.length} problem(s):\n${input.configWarnings.map((w) => `  - ${w}`).join('\n')}`,
      'Fix the keys above (`vitrine config --edit`); bad values fall back to defaults.',
    );
  }
  return ok('config', title, `${where}, ${n} app(s)`);
}

/** Program of a desktop file's Exec line (first word, unquoted). */
export function execProgram(desktop: string): string | undefined {
  const m = /^Exec=(.*)$/m.exec(desktop);
  if (!m) return undefined;
  const v = m[1]!.trim();
  if (v.startsWith('"')) {
    const end = v.indexOf('"', 1);
    return end > 0 ? v.slice(1, end).replace(/\\(["`$\\])/g, '$1') : undefined;
  }
  return v.split(/\s+/)[0];
}

export function checkDesktopFiles(probe: DoctorProbe, config: VitrineConfig): CheckResult {
  const title = 'Launchers (.desktop)';
  const dir = applicationsDir({ env: probe.env });
  const installed: string[] = [];
  const broken: string[] = [];
  const orphans: string[] = [];
  for (const file of probe.listDir(dir)) {
    if (!/^vitrine-.+\.desktop$/.test(file)) continue;
    const text = probe.readFile(path.join(dir, file));
    const id = text ? desktopFileAppId(text) : null;
    if (!text || !id || file !== desktopFileName(id)) continue;
    if (!Object.hasOwn(config.apps, id)) {
      orphans.push(id);
      continue;
    }
    installed.push(id);
    const prog = execProgram(text);
    if (prog && path.isAbsolute(prog) && !probe.exists(prog)) broken.push(`${id} (${prog})`);
  }
  if (broken.length > 0) {
    return fail(
      'desktop',
      title,
      `Exec program missing for ${broken.join(', ')}`,
      'Node or the checkout moved: run `vitrine install --all` (and `vitrine niri --write`) again.',
    );
  }
  if (installed.length === 0 && orphans.length === 0) {
    return warn(
      'desktop',
      title,
      'none installed',
      '`vitrine install <id>` adds a launcher and icon; the portal needs it to identify an app (screen sharing) and for badges.',
    );
  }
  const listed = installed.length > 0 ? `installed: ${installed.join(', ')}` : 'none installed for configured apps';
  if (orphans.length > 0) {
    return warn('desktop', title, `${listed}; leftovers for apps no longer configured: ${orphans.join(', ')}`, `vitrine uninstall ${orphans.join(' ')}`);
  }
  return ok('desktop', title, listed);
}

/** Run every check in display order. */
export async function runDoctor(probe: DoctorProbe, input: DoctorInput): Promise<CheckResult[]> {
  const [versionString, bus, procs, palette] = await Promise.all([
    set(probe.env.NIRI_SOCKET) ? probe.niriVersion() : Promise.resolve(undefined),
    probe.busNames(),
    probe.processes(),
    probe.palette(input.config.theme),
  ]);
  const niri = checkNiri(probe.env, versionString);
  const electron = probe.electron();
  const [libs, libnotify] = await Promise.all([checkElectronLibs(probe, electron.path), checkLibnotify(probe)]);
  const optional = (c: CheckResult | undefined): CheckResult[] => (c ? [c] : []);
  return [
    checkWayland(probe.env),
    niri.result,
    ...checkNiriRules(probe, input, niri.version),
    ...optional(checkNode(probe.nodeVersion?.())),
    checkElectron(electron),
    ...optional(libs),
    ...optional(checkSandbox(probe, electron.path)),
    ...checkPortal(bus, procs),
    checkPipewire(probe.env, procs, (p) => probe.exists(p)),
    checkNotifications(bus),
    ...optional(libnotify),
    checkTray(bus, input.config),
    checkPalette(palette, input.config.theme),
    checkConfig(input, (p) => probe.exists(p), probe.env),
    checkDesktopFiles(probe, input.config),
  ];
}

// ---------------------------------------------------------------------------------------
// Real probe
// ---------------------------------------------------------------------------------------

export type ExecLike = (
  cmd: string,
  args: readonly string[],
  opts?: { timeoutMs?: number },
) => Promise<{ code: number | null; stdout: string; stderr: string; error?: string }>;

/** Parse `busctl --user list --no-legend` output. */
export function parseBusctlList(text: string): BusNames {
  const names: string[] = [];
  const activatable: string[] = [];
  for (const line of text.split('\n')) {
    const name = line.trim().split(/\s+/)[0];
    if (!name || name.startsWith(':')) continue;
    if (line.includes('(activatable)')) activatable.push(name);
    else names.push(name);
  }
  return { names, activatable };
}

/** Parse `dbus-send --print-reply … ListNames` output (`string "name"` lines). */
export function parseDbusSendNames(text: string): string[] {
  return [...text.matchAll(/string "([^"]+)"/g)].map((m) => m[1]!).filter((n) => !n.startsWith(':'));
}

/** argv[0] basenames of every readable process in /proc. */
export function readProcesses(procDir = '/proc'): string[] | undefined {
  let entries: string[];
  try {
    entries = fs.readdirSync(procDir);
  } catch {
    return undefined;
  }
  const out = new Set<string>();
  for (const e of entries) {
    if (!/^\d+$/.test(e)) continue;
    try {
      const argv0 = fs.readFileSync(path.join(procDir, e, 'cmdline'), 'utf8').split('\0')[0];
      if (argv0) out.add(path.basename(argv0));
      else {
        const comm = fs.readFileSync(path.join(procDir, e, 'comm'), 'utf8').trim();
        if (comm) out.add(comm);
      }
    } catch {
      /* process exited or not ours */
    }
  }
  return [...out];
}

export interface SystemProbeOptions {
  env: Env;
  exec: ExecLike;
  which(cmd: string): string | undefined;
  electron(): ElectronProbe;
  palette(theme: ThemeSettings): Promise<PaletteProbe>;
  niriRules(config: VitrineConfig, version?: NiriVersion): string;
  /** Node's version under plain Node; undefined in a packaged build. */
  nodeVersion?: string;
}

export function createSystemProbe(o: SystemProbeOptions): DoctorProbe {
  return {
    env: o.env,
    niriVersion: () => niriVersion({ env: o.env, timeoutMs: 1500 }),
    readFile: (p) => {
      try {
        return fs.readFileSync(p, 'utf8');
      } catch {
        return undefined;
      }
    },
    exists: (p) => fs.existsSync(p),
    listDir: (p) => {
      try {
        return fs.readdirSync(p);
      } catch {
        return [];
      }
    },
    which: o.which,
    processes: async () => readProcesses(),
    busNames: async () => {
      const busctl = o.which('busctl');
      if (busctl) {
        const r = await o.exec(busctl, ['--user', 'list', '--no-legend', '--no-pager'], { timeoutMs: 4000 });
        if (r.code === 0) return parseBusctlList(r.stdout);
      }
      const dbusSend = o.which('dbus-send');
      if (dbusSend) {
        const call = (method: string) =>
          o.exec(dbusSend, ['--session', '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus', `org.freedesktop.DBus.${method}`], {
            timeoutMs: 4000,
          });
        const [names, act] = await Promise.all([call('ListNames'), call('ListActivatableNames')]);
        if (names.code === 0) {
          return { names: parseDbusSendNames(names.stdout), activatable: act.code === 0 ? parseDbusSendNames(act.stdout) : [] };
        }
      }
      return undefined;
    },
    electron: o.electron,
    palette: o.palette,
    niriRules: o.niriRules,
    nodeVersion: () => o.nodeVersion,
    run: (cmd, args) => o.exec(cmd, args, { timeoutMs: 10_000 }),
    stat: (p) => {
      try {
        const st = fs.statSync(p);
        return { mode: st.mode, uid: st.uid };
      } catch {
        return undefined;
      }
    },
  };
}

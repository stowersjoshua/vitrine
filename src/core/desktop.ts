/**
 * freedesktop .desktop entries, and the app-id convention everything else imports:
 * an app `<id>` runs with Wayland app-id / WM_CLASS `vitrine-<id>` and is installed as
 * `vitrine-<id>.desktop`, which is what lets launchers, niri window rules and the desktop
 * file all line up.
 *
 * Escaping follows the Desktop Entry Specification 1.5.
 */
import type { AppSpec } from './types';

export const WM_CLASS_PREFIX = 'vitrine-';
/** Marker key; `vitrine uninstall` only deletes files that carry it. */
export const DESKTOP_MARKER_KEY = 'X-Vitrine-App';

/** Wayland app-id (and X11 WM_CLASS) of an app: `vitrine-<id>`. */
export function wmClass(id: string): string {
  return `${WM_CLASS_PREFIX}${id}`;
}

/** `vitrine-<id>.desktop` */
export function desktopFileName(id: string): string {
  return `${wmClass(id)}.desktop`;
}

/** Inverse of {@link wmClass}: `vitrine-outlook` → `outlook`, anything else → null. */
export function appIdFromWmClass(appId: string): string | null {
  return appId.startsWith(WM_CLASS_PREFIX) && appId.length > WM_CLASS_PREFIX.length
    ? appId.slice(WM_CLASS_PREFIX.length)
    : null;
}

/**
 * Escape a value of type string / localestring / iconstring: `\\`, `\n`, `\t`, `\r`, and `\s`
 * for leading/trailing spaces (which parsers would otherwise strip). Other control characters
 * are dropped.
 */
export function escapeDesktopString(value: string): string {
  const out = value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
    .replace(/\r/g, '\\r')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  return out.replace(/^ +/, (m) => '\\s'.repeat(m.length)).replace(/ +$/, (m) => '\\s'.repeat(m.length));
}

/** A `string(s)` list: items escaped, `;` inside an item as `\;`, always ending in `;`. */
export function escapeDesktopList(items: readonly string[]): string {
  return items
    .filter((i) => i !== '')
    .map((i) => `${escapeDesktopString(i).replace(/;/g, '\\;')};`)
    .join('');
}

/** Characters that force an Exec argument to be quoted. */
const EXEC_RESERVED = /[ \t\n"'\\><~|&;$*?#()`]/;

/**
 * Quote one Exec argument per the spec's quoting rules (before string escaping): arguments
 * with reserved characters are double-quoted with `"`, `` ` ``, `$` and `\` backslash-escaped;
 * `%` becomes `%%` so it is never read as a field code.
 */
export function quoteExecArg(arg: string): string {
  let out = arg;
  if (out === '') out = '""';
  else if (EXEC_RESERVED.test(out)) out = `"${out.replace(/["`$\\]/g, '\\$&')}"`;
  return out.replace(/%/g, '%%');
}

/** A complete Exec value: arguments quoted, joined, then string-escaped. */
export function execValue(args: readonly string[]): string {
  if (args.length === 0) throw new Error('Exec needs at least the program');
  return escapeDesktopString(args.map(quoteExecArg).join(' '));
}

/** Search keywords suggested by freedesktop categories. */
const CATEGORY_KEYWORDS: Record<string, string[]> = {
  Email: ['mail', 'email', 'inbox'],
  Calendar: ['calendar', 'events', 'schedule'],
  Chat: ['chat', 'messages'],
  InstantMessaging: ['messaging', 'im'],
  VideoConference: ['video', 'meeting', 'call'],
  ProjectManagement: ['tasks', 'issues', 'todo'],
};

export interface DesktopEntryOptions {
  app: Pick<AppSpec, 'id' | 'name' | 'description' | 'categories'>;
  /** Program and arguments, e.g. `['/usr/bin/vitrine', 'run', 'outlook']`. */
  exec: readonly string[];
  /** Icon theme name (`vitrine-outlook`) or absolute path. */
  icon: string;
  /** Hide the entry when this program is missing. */
  tryExec?: string;
  genericName?: string;
  /** Extra search keywords. */
  keywords?: readonly string[];
}

function keywordsFor(opts: DesktopEntryOptions): string[] {
  const { app } = opts;
  const all = [
    app.id,
    ...app.id.split('-'),
    ...app.categories.flatMap((c) => CATEGORY_KEYWORDS[c] ?? []),
    ...(opts.keywords ?? []),
    'vitrine',
  ];
  const seen = new Set<string>();
  const name = app.name.toLowerCase();
  return all
    .map((k) => k.trim())
    .filter((k) => {
      const key = k.toLowerCase();
      if (k === '' || key === name || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** A complete .desktop file for an app. Ends with a newline. */
export function desktopEntry(opts: DesktopEntryOptions): string {
  const { app } = opts;
  const categories = app.categories.map((c) => c.replace(/;/g, '').trim()).filter(Boolean);
  const lines: string[] = [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.5',
    `Name=${escapeDesktopString(app.name)}`,
  ];
  if (opts.genericName) lines.push(`GenericName=${escapeDesktopString(opts.genericName)}`);
  if (app.description) lines.push(`Comment=${escapeDesktopString(app.description)}`);
  lines.push(`Exec=${execValue(opts.exec)}`);
  if (opts.tryExec) lines.push(`TryExec=${escapeDesktopString(opts.tryExec)}`);
  lines.push(
    `Icon=${escapeDesktopString(opts.icon)}`,
    'Terminal=false',
    `Categories=${escapeDesktopList(categories.length > 0 ? categories : ['Network'])}`,
    `Keywords=${escapeDesktopList(keywordsFor(opts))}`,
    'StartupNotify=true',
    `StartupWMClass=${escapeDesktopString(wmClass(app.id))}`,
    'SingleMainWindow=true',
    'Actions=devtools;',
    `${DESKTOP_MARKER_KEY}=${escapeDesktopString(app.id)}`,
    '',
    '[Desktop Action devtools]',
    'Name=Open with Developer Tools',
    `Exec=${execValue([...opts.exec, '--devtools'])}`,
    '',
  );
  return lines.join('\n');
}

/** The app id recorded in a .desktop file written by Vitrine, or null for anyone else's file. */
export function desktopFileAppId(contents: string): string | null {
  let group = '';
  for (const raw of contents.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[') && line.endsWith(']')) {
      group = line.slice(1, -1);
      continue;
    }
    if (group !== 'Desktop Entry') continue;
    const m = /^X-Vitrine-App\s*=\s*(.*)$/.exec(line);
    if (m && m[1]!.trim() !== '') return m[1]!.trim();
  }
  return null;
}

/** Was this .desktop file written by Vitrine (has the X-Vitrine-App marker)? */
export function isVitrineDesktopFile(contents: string): boolean {
  return desktopFileAppId(contents) !== null;
}

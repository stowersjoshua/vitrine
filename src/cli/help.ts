/**
 * Help text for every command. Kept apart from the command modules so `vitrine --help`
 * and `vitrine <cmd> --help` never load the commands themselves.
 */
import type { Style } from './style';

export interface CommandHelp {
  name: string;
  /** Usage lines without the leading "vitrine ". */
  usage: string[];
  /** One line for the command list. */
  summary: string;
  description?: string;
  options?: Array<[flags: string, description: string]>;
  examples?: string[];
}

export const COMMANDS: readonly CommandHelp[] = [
  {
    name: 'run',
    usage: ['run <id> [--url URL] [--devtools] [--foreground]'],
    summary: 'Launch an app window (an already-running app is brought forward)',
    description:
      'Starts Electron for the app, detached, and waits up to 1.5 s for it to come up: if it dies during start-up ' +
      '(a missing library, a refused sandbox), the last lines of its output are printed and the exit code is non-zero. ' +
      'An app that is already running (even hidden in the tray) is focused instead. The app logs to ' +
      '~/.local/state/vitrine/logs/<id>.log; what Electron and Chromium print goes to <id>.stdio.log next to it. ' +
      'Adds --ozone-platform=wayland when WAYLAND_DISPLAY is set. VITRINE_OZONE=wayland|x11|auto overrides that: ' +
      'wayland or x11 forces the platform, auto leaves the choice to Electron.',
    options: [
      ['--url URL', 'open this URL instead of the start page (must belong to the app)'],
      ['--devtools', 'open detached developer tools'],
      ['-f, --foreground', 'stay attached: inherit the terminal and wait for the app to exit'],
    ],
    examples: ['vitrine run outlook', 'vitrine run teams --url https://teams.microsoft.com/v2/', 'vitrine run lab --foreground --devtools'],
  },
  {
    name: 'focus',
    usage: ['focus <id>', 'focus --unread [--apps A,B]'],
    summary: 'Focus a running app, or launch it (for keybinds)',
    description:
      'Asks the running app over its control socket to show and focus its window (this also brings back a window ' +
      'hidden in the tray); failing that, asks niri for a window with app-id vitrine-<id>; otherwise runs the app. ' +
      'Fast enough to bind to a key. A failed launch is reported with notify-send, since keybinds have no terminal. ' +
      'With --unread it asks the running apps for their unread counts and focuses the one with the most ' +
      '(a Waybar on-click); when nothing is unread it does nothing.',
    options: [
      ['--unread', 'focus the running app with the most unread; do nothing if none has any'],
      ['--apps A,B', 'with --unread: only consider these apps'],
    ],
    examples: [
      'vitrine focus google-messages',
      'binds { Mod+Shift+M { spawn "vitrine" "focus" "outlook"; } }',
      'vitrine focus --unread --apps outlook,teams',
    ],
  },
  {
    name: 'up',
    usage: ['up [<profile>] [--list]'],
    summary: 'Start the apps of a profile that are not running yet',
    description:
      'Launches the apps of [profiles.<profile>] in order, delay-ms apart (default 400), and leaves running ones ' +
      'alone (an app counts as running when niri has its window or its control socket answers). With focus = "<id>" ' +
      'it waits for the new windows, then focuses that app. Without a name it uses the profile called "default", ' +
      'or lists the profiles. For niri autostart, `vitrine niri --write` adds a commented-out spawn-at-startup line ' +
      'per profile to the rules file, to copy into your niri config.',
    options: [['-l, --list', 'list the profiles and their apps']],
    examples: ['vitrine up work', 'vitrine up', 'spawn-at-startup "/usr/bin/node" "/home/you/vitrine/bin/vitrine.js" "up" "work"'],
  },
  {
    name: 'down',
    usage: ['down [<profile>]'],
    summary: 'Quit the running apps of a profile',
    description:
      'Sends quit over the control socket of each app in [profiles.<profile>]; apps that are not running are skipped. ' +
      'Without a name it uses the profile called "default", or lists the profiles.',
    examples: ['vitrine down work'],
  },
  {
    name: 'list',
    usage: ['list [--json]'],
    summary: 'Show configured apps, whether they are installed and running',
    options: [['--json', 'machine-readable output']],
    examples: ['vitrine list', `vitrine list --json | jq '.[] | select(.running != "no")'`],
  },
  {
    name: 'add',
    usage: ['add <url> [--id ID] [--name NAME] [--adapter fluent|material|generic|none] [--yes] [--dry-run]'],
    summary: "Create an app from a site's web app manifest",
    description:
      'Fetches the page and its manifest, drafts an [apps.<id>] table (name, start URL, domains, theme colour, icon, ' +
      'and a theme adapter guessed from the page CSS) and appends it to config.toml.',
    options: [
      ['--id ID', 'app id (lower-case letters, digits, dashes); default: from the name'],
      ['--name NAME', 'display name; default: the manifest name or page title'],
      ['--adapter A', 'theme adapter; default: guessed (Fluent tokens → fluent, Material → material)'],
      ['-y, --yes', "don't ask before writing the config"],
      ['-n, --dry-run', 'print the TOML without writing anything'],
    ],
    examples: ['vitrine add https://app.fastmail.com', 'vitrine add https://web.whatsapp.com --id whatsapp-work --yes'],
  },
  {
    name: 'install',
    usage: ['install <id>... [--offline] [--force]', 'install --all'],
    summary: 'Write .desktop launchers and fetch app icons',
    description:
      'Writes ~/.local/share/applications/vitrine-<id>.desktop and the app icon (fetched from the site at install ' +
      'time: its manifest or page icons, else its public favicon.ico; a page behind a sign-in redirect is reported) ' +
      'into ~/.local/share/icons/hicolor. Needed for launchers, portal identity (screen sharing) and badges. ' +
      'Exec lines use absolute paths; set VITRINE_LAUNCHER="vitrine" to rely on PATH instead.',
    options: [
      ['--all', 'every configured app'],
      ['--offline', "don't fetch icons; use the configured icon or Vitrine's own"],
      ['--force', "overwrite a .desktop file that Vitrine didn't write"],
    ],
    examples: ['vitrine install outlook teams', 'vitrine install --all'],
  },
  {
    name: 'uninstall',
    usage: ['uninstall <id>... [--purge] [--yes]'],
    summary: 'Remove launchers and icons (--purge: also the app profile)',
    options: [
      ['--purge', 'also delete the app profile (cookies, sign-ins, cache) after confirmation'],
      ['-y, --yes', "don't ask for confirmation"],
    ],
    examples: ['vitrine uninstall notion', 'vitrine uninstall teams --purge'],
  },
  {
    name: 'niri',
    usage: ['niri [--print] [--write] [--check] [--force] [--niri-version X.Y]'],
    summary: 'Generate niri window rules and keybinds (KDL)',
    description:
      'Generates one window rule per app (rounded corners, clipping, no border slab behind the transparent window, ' +
      'blur) plus focus keybinds, gated on the running niri version. --write checks the file with `niri validate` ' +
      'before it replaces the rules file (niri live-reloads it, and an invalid file would cost you your whole niri ' +
      'config at the next login), refuses when two apps share a bind key, and prints the include line to add to your ' +
      'niri config; your config.kdl is never edited. A bind key niri would reject is ignored, with a config warning ' +
      'printed first. With [profiles] configured, ' +
      'the file ends with a commented-out spawn-at-startup line per profile (`vitrine up <profile>`), to copy into ' +
      'your config.',
    options: [
      ['--print', 'print the KDL (the default)'],
      ['--write', 'validate, then write the rules file (atomically)'],
      ['--check', 'validate with `niri validate` (also the full niri config once it includes the rules)'],
      ['--force', "overwrite a rules file Vitrine didn't generate; write despite duplicate binds (skipping them) or a failed validation"],
      ['--niri-version X.Y', 'generate for this niri version instead of the running one'],
    ],
    examples: ['vitrine niri', 'vitrine niri --write --check'],
  },
  {
    name: 'waybar',
    usage: ['waybar [--watch [--interval S]] [--apps A,B] [--format F] [--format-idle F]'],
    summary: 'Unread counts as JSON for a Waybar custom module',
    description:
      'Asks each running app for its status over its control socket (in parallel, 300 ms each) and prints one line ' +
      'of Waybar JSON: text, tooltip (the total and "Outlook — 3 unread" per app), class (unread or idle, plus dnd ' +
      'when an app is in do-not-disturb), alt and percentage. --watch keeps running and prints a line each time the ' +
      'output changes, for a module without "interval". Format placeholders: {total}, {apps} (glyph and count per ' +
      'app with unread, e.g. "✉3 💬2") and {<id>} (one app\'s count). Defaults and glyphs come from [waybar] in ' +
      'config.toml. See docs/integrations/waybar/README.md.',
    options: [
      ['--watch', 'keep running; print a line whenever the output changes'],
      ['--interval S', 'with --watch: seconds between polls (default 5, at least 0.5)'],
      ['--apps A,B', 'only these apps (default: every configured app)'],
      ['--format F', 'text while something is unread (default: [waybar] format, "{apps}")'],
      ['--format-idle F', 'text when nothing is unread; "" hides the module (default: [waybar] format-idle, "")'],
    ],
    examples: ['vitrine waybar', 'vitrine waybar --watch', `vitrine waybar --watch --format '✉ {total}' --format-idle '✉'`, "vitrine waybar --apps outlook,teams --format '{outlook}/{teams}'"],
  },
  {
    name: 'theme',
    usage: ['theme [--json] [--css <id>] [--source SOURCE]'],
    summary: 'Show the resolved palette, or the CSS generated for an app',
    options: [
      ['--json', 'print the palette as JSON'],
      ['--css ID', 'print the CSS injected into app ID'],
      ['--source S', 'auto, matugen, wallust, pywal, portal, file or builtin'],
    ],
    examples: ['vitrine theme', 'vitrine theme --source pywal', 'vitrine theme --css outlook > outlook.css'],
  },
  {
    name: 'doctor',
    usage: ['doctor [--json]'],
    summary: 'Check Wayland, niri, Node, Electron (libraries, sandbox), portals, notifications, tray, palette and config',
    options: [['--json', 'machine-readable output']],
    examples: ['vitrine doctor'],
  },
  {
    name: 'inspect',
    usage: ['inspect <id> [--json]'],
    summary: 'Surface census of a running app: opaque surfaces and colour tokens',
    options: [['--json', 'print the full report']],
    examples: ['vitrine inspect outlook'],
  },
  {
    name: 'ctl',
    usage: ['ctl <id> <command> [json-args]'],
    summary: 'Send a control command to a running app',
    description:
      'Commands: status, focus, reload, reload-theme, toggle-glass, set-opacity, devtools, inspect, navigate, dnd, screenshot, quit.',
    options: [['--json', 'print the raw response']],
    examples: [
      'vitrine ctl outlook status',
      'vitrine ctl teams toggle-glass',
      `vitrine ctl outlook set-opacity '{"opacity":0.7}'`,
      `vitrine ctl outlook navigate '{"url":"https://outlook.office.com/calendar/"}'`,
      `vitrine ctl teams dnd '{"on":true}'`,
      `vitrine ctl outlook screenshot '{"path":"outlook.png"}'`,
    ],
  },
  {
    name: 'config',
    usage: ['config [--path] [--init [--force]] [--edit]'],
    summary: 'Show, create or edit the config file',
    options: [
      ['--path', 'print the config file path'],
      ['--init', 'write the commented starter config (never overwrites without --force)'],
      ['--edit', 'open it in $VISUAL / $EDITOR, then report problems'],
      ['--force', 'with --init: overwrite an existing file'],
    ],
    examples: ['vitrine config --init', 'vitrine config --edit'],
  },
  {
    name: 'version',
    usage: ['version'],
    summary: 'Print the Vitrine, Electron and Node versions',
    description:
      'Under plain Node (bin/vitrine.js) the Electron version is the installed electron package, and there is no Chrome ' +
      'version to report. Inside Electron (a packaged build) it also prints the Chrome version; for a running app, ' +
      '`vitrine ctl <id> status` shows both.',
  },
];

export const ALIASES: Readonly<Record<string, string>> = Object.freeze({
  ls: 'list',
  rm: 'uninstall',
  remove: 'uninstall',
  launch: 'run',
  open: 'run',
  '--version': 'version',
  '-V': 'version',
  '-v': 'version',
});

export function findCommand(name: string): CommandHelp | undefined {
  return COMMANDS.find((c) => c.name === (ALIASES[name] ?? name));
}

/** `run <id>`, `add <url>`, `ctl <id> <command>`: the usage up to the first option. */
export function synopsis(c: CommandHelp): string {
  const words: string[] = [];
  for (const w of c.usage[0]!.split(' ')) {
    if (w.startsWith('[') || w.startsWith('-')) break;
    words.push(w);
  }
  return words.join(' ');
}

export function globalHelp(version: string, s: Style): string {
  const width = Math.max(...COMMANDS.map((c) => synopsis(c).length));
  const lines = [
    `${s.bold('vitrine')} ${version}: web apps behind glass`,
    '',
    `${s.bold('Usage:')} vitrine <command> [options]`,
    '',
    s.bold('Commands:'),
  ];
  for (const c of COMMANDS) {
    const head = synopsis(c);
    lines.push(`  ${s.cyan(head)}${' '.repeat(width - head.length + 2)}${c.summary}`);
  }
  lines.push(
    '',
    s.bold('Examples:'),
    `  vitrine add https://app.fastmail.com     ${s.dim('# create an app from its manifest')}`,
    `  vitrine install --all                    ${s.dim('# launchers + icons')}`,
    `  vitrine niri --write                     ${s.dim('# window rules for niri')}`,
    `  vitrine run outlook                      ${s.dim('# open a window')}`,
    `  vitrine up work                          ${s.dim('# start the apps of a profile')}`,
    `  vitrine doctor                           ${s.dim('# check the environment')}`,
    '',
    `Run ${s.cyan('vitrine <command> --help')} for details. Config: ~/.config/vitrine/config.toml`,
  );
  return `${lines.join('\n')}\n`;
}

export function commandHelp(c: CommandHelp, s: Style): string {
  const lines = [`${s.bold('Usage:')} ${c.usage.map((u, i) => `${i === 0 ? '' : '       '}vitrine ${u}`).join('\n')}`, '', c.summary + '.'];
  if (c.description) lines.push('', wrap(c.description, 88));
  if (c.options && c.options.length > 0) {
    const w = Math.max(...c.options.map(([f]) => f.length));
    lines.push('', s.bold('Options:'));
    for (const [f, d] of c.options) lines.push(`  ${s.cyan(f.padEnd(w))}  ${d}`);
    lines.push(`  ${'-h, --help'.padEnd(w)}  show this help`);
  }
  if (c.examples && c.examples.length > 0) {
    lines.push('', s.bold('Examples:'));
    for (const e of c.examples) lines.push(`  ${e}`);
  }
  return `${lines.join('\n')}\n`;
}

function wrap(text: string, width: number): string {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line !== '' && line.length + 1 + word.length > width) {
      out.push(line);
      line = word;
    } else line = line === '' ? word : `${line} ${word}`;
  }
  if (line) out.push(line);
  return out.join('\n');
}

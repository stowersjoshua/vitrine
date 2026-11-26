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
      'Starts Electron for the app, detached, logging to ~/.local/state/vitrine/logs/<id>.log, and returns at once. ' +
      'Adds --ozone-platform=wayland when WAYLAND_DISPLAY is set (override with VITRINE_OZONE=x11|auto).',
    options: [
      ['--url URL', 'open this URL instead of the start page (must belong to the app)'],
      ['--devtools', 'open detached developer tools'],
      ['-f, --foreground', 'stay attached: inherit the terminal and wait for the app to exit'],
    ],
    examples: ['vitrine run outlook', 'vitrine run teams --url https://teams.microsoft.com/v2/', 'vitrine run lab --foreground --devtools'],
  },
  {
    name: 'focus',
    usage: ['focus <id>'],
    summary: 'Focus an app through niri IPC, or launch it (for keybinds)',
    description:
      'Asks niri for a window with app-id vitrine-<id> and focuses it; without niri, or without such a window ' +
      '(not running, or hidden in the tray), it runs the app instead. Fast enough to bind to a key.',
    examples: ['vitrine focus google-messages', 'binds { Mod+Shift+M { spawn "vitrine" "focus" "outlook"; } }'],
  },
  {
    name: 'list',
    usage: ['list [--json]'],
    summary: 'Show configured apps, whether they are installed and running',
    options: [['--json', 'machine-readable output']],
    examples: ['vitrine list', 'vitrine list --json | jq ".[] | select(.running)"'],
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
      'time) into ~/.local/share/icons/hicolor. Needed for launchers, portal identity (screen sharing) and badges. ' +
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
      'blur) plus focus keybinds, gated on the running niri version. --write saves it to the rules file and prints ' +
      'the include line to add to your niri config; your config.kdl is never edited.',
    options: [
      ['--print', 'print the KDL (the default)'],
      ['--write', 'write the rules file (atomically)'],
      ['--check', 'validate with `niri validate`'],
      ['--force', "overwrite a rules file that Vitrine didn't generate"],
      ['--niri-version X.Y', 'generate for this niri version instead of the running one'],
    ],
    examples: ['vitrine niri', 'vitrine niri --write --check'],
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
    summary: 'Check Wayland, niri, portals, PipeWire, notifications, tray, palette and config',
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
    summary: 'Print the Vitrine, Electron and Chrome versions',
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

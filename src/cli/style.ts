/**
 * Terminal output helpers: subtle ANSI colour (only on a TTY, never with NO_COLOR or
 * TERM=dumb; FORCE_COLOR forces it), status marks, aligned tables.
 */
import type { Env } from '../core/paths';
import { terminalSafe } from '../core/text';
import type { Out } from './context';

/**
 * Untrusted text made safe to print: terminal escape sequences (CSI, OSC, DCS…, 7-bit and
 * 8-bit) removed; other control characters, the Unicode line separators and bidi controls
 * replaced by U+FFFD (tab, and line feed with `multiline`, kept); clipped to `max`.
 *
 * Use it on everything a remote page, manifest, config file or control-socket peer
 * controls before it reaches the terminal: a page's `\x1b[8m` (conceal) would otherwise hide
 * the `vitrine add` preview and prompt, and OSC 52 could write the clipboard.
 */
export function safeText(s: unknown, opts: { multiline?: boolean; max?: number } = {}): string {
  return terminalSafe(typeof s === 'string' ? s : String(s ?? ''), opts);
}

export interface Style {
  enabled: boolean;
  bold(s: string): string;
  dim(s: string): string;
  italic(s: string): string;
  red(s: string): string;
  green(s: string): string;
  yellow(s: string): string;
  blue(s: string): string;
  magenta(s: string): string;
  cyan(s: string): string;
  /** Truecolor background swatch with optional foreground (hex `#rrggbb`). */
  swatch(text: string, bg: string, fg?: string): string;
  /** Status marks: ✓ / ! / ✗ */
  ok: string;
  warn: string;
  fail: string;
}

export function colorEnabled(out: Out, env: Env): boolean {
  const force = env.FORCE_COLOR;
  if (force !== undefined && force !== '' && force !== '0' && force !== 'false') return true;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.TERM === 'dumb') return false;
  return Boolean(out.isTTY);
}

function sgr(open: string, close: string, enabled: boolean) {
  return (s: string) => (enabled && s !== '' ? `\x1b[${open}m${s}\x1b[${close}m` : s);
}

function rgb(hex: string): [number, number, number] | undefined {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return undefined;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function makeStyle(out: Out, env: Env): Style {
  const on = colorEnabled(out, env);
  const s = {
    enabled: on,
    bold: sgr('1', '22', on),
    dim: sgr('2', '22', on),
    italic: sgr('3', '23', on),
    red: sgr('31', '39', on),
    green: sgr('32', '39', on),
    yellow: sgr('33', '39', on),
    blue: sgr('34', '39', on),
    magenta: sgr('35', '39', on),
    cyan: sgr('36', '39', on),
    swatch(text: string, bg: string, fg?: string) {
      const b = rgb(bg);
      if (!on || !b) return text;
      const f = fg ? rgb(fg) : undefined;
      const fgCode = f ? `;38;2;${f[0]};${f[1]};${f[2]}` : '';
      return `\x1b[48;2;${b[0]};${b[1]};${b[2]}${fgCode}m${text}\x1b[0m`;
    },
  };
  return {
    ...s,
    ok: s.green('✓'),
    warn: s.yellow('!'),
    fail: s.red('✗'),
  };
}

const ANSI_RE = /\x1b\[[0-9;]*m/g;

/** Display width of a string, ignoring ANSI escapes (East Asian wide chars count 2). */
export function visibleWidth(s: string): number {
  let w = 0;
  for (const ch of s.replace(ANSI_RE, '')) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || (cp >= 0x300 && cp < 0x370)) continue;
    w += (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0x1f300 && cp <= 0x1faff) ? 2 : 1;
  }
  return w;
}

export function padEnd(s: string, width: number): string {
  return s + ' '.repeat(Math.max(0, width - visibleWidth(s)));
}

/** Truncate to a display width with an ellipsis (ANSI-free input only: pass untrusted text through {@link safeText} first). */
export function truncate(s: string, width: number): string {
  if (visibleWidth(s) <= width) return s;
  let out = '';
  for (const ch of s) {
    if (visibleWidth(out + ch) > width - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/** Align rows into columns separated by two spaces; the last column is not padded. */
export function table(rows: readonly (readonly string[])[], indent = ''): string {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, visibleWidth(cell))));
  return rows
    .map((row) => indent + row.map((cell, i) => (i === row.length - 1 ? cell : padEnd(cell, widths[i]!))).join('  ').trimEnd())
    .join('\n');
}

/** `/home/u/.local/share/x` → `~/.local/share/x` for display. */
export function tildify(p: string, home: string | undefined): string {
  if (!home || home === '/') return p;
  if (p === home) return '~';
  return p.startsWith(home.endsWith('/') ? home : `${home}/`) ? `~${p.slice(home.replace(/\/$/, '').length)}` : p;
}

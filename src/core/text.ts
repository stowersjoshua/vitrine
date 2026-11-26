/**
 * Sanitising untrusted text (manifest names, page titles, notification text, file names,
 * anything a remote page or socket peer controls) before it reaches a terminal, a log, a
 * generated config file or a desktop notification.
 *
 * Pure string work, no dependencies: used by src/core (manifest, niri), src/main and the CLI.
 */

/**
 * Terminal escape sequences, in their 7-bit (ESC …) and 8-bit (C1) forms:
 * CSI (`ESC [` / U+009B) parameters and final byte; OSC (`ESC ]` / U+009D), DCS, SOS, PM and
 * APC strings up to their terminator (BEL, `ESC \` or U+009C); and the two-byte escapes.
 * Unterminated strings run to the end of the input, as a terminal would swallow them.
 */
const ESCAPE_SEQUENCE_RE =
  /(?:\x1b\[|\u009b)[0-?]*[ -/]*[@-~]?|(?:\x1b[\]PX^_]|[\u009d\u0090\u0098\u009e\u009f])[\s\S]*?(?:\x07|\x1b\\|\u009c|$)|\x1b[ -/]*[0-~]?/g;

/** C0 and C1 controls (DEL included) and the Unicode line and paragraph separators. */
const CONTROL_RE = /[\p{Cc}\u2028\u2029]/gu;

/** C0 and C1 controls except tab and line feed, and the Unicode separators. */
const CONTROL_EXCEPT_TAB_LF_RE = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]/g;

/**
 * Bidirectional formatting characters: embeddings and overrides (U+202A–U+202E), isolates
 * (U+2066–U+2069) and the marks (U+200E, U+200F, U+061C). An override can make
 * `invoice<U+202E>fdp.desktop` display as `invoicepotksed.pdf`.
 */
const BIDI_RE = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Remove terminal escape sequences (CSI, OSC, DCS…, 7-bit and 8-bit forms). */
export function stripEscapeSequences(s: string): string {
  return s.replace(ESCAPE_SEQUENCE_RE, '');
}

/** Remove bidirectional formatting characters. */
export function stripBidi(s: string): string {
  return s.replace(BIDI_RE, '');
}

/** Does the string contain a control character, a Unicode line separator or a bidi control? */
export function hasUnsafeChars(s: string): boolean {
  CONTROL_RE.lastIndex = 0;
  BIDI_RE.lastIndex = 0;
  const unsafe = CONTROL_RE.test(s) || BIDI_RE.test(s);
  CONTROL_RE.lastIndex = 0;
  BIDI_RE.lastIndex = 0;
  return unsafe;
}

/** Cut to `max` characters (code points), ending with `…` when cut. `max` ≤ 0: no limit. */
export function clip(s: string, max: number): string {
  if (max <= 0) return s;
  const chars = Array.from(s);
  return chars.length <= max ? s : `${chars.slice(0, Math.max(0, max - 1)).join('')}…`;
}

/**
 * One line of plain text: escape sequences removed, every control character and line or
 * paragraph separator turned into a space, bidi controls removed, whitespace collapsed,
 * trimmed and clipped to `max` characters (0: no limit).
 *
 * This is what untrusted names and titles go through before they are stored or emitted
 * anywhere a newline would mean something (KDL comments, TOML previews, notifications).
 */
export function singleLine(s: string, max = 0): string {
  const out = stripBidi(stripEscapeSequences(s)).replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
  return clip(out, max);
}

/**
 * Multi-line plain text: like {@link singleLine} but keeps line feeds (and tabs), turning
 * CR LF and lone CR into LF and dropping trailing spaces.
 */
export function multiLine(s: string, max = 0): string {
  const out = stripBidi(stripEscapeSequences(s))
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_EXCEPT_TAB_LF_RE, ' ')
    .replace(/[ \t]+\n/g, '\n');
  return clip(out, max);
}

/**
 * Text for a terminal: escape sequences removed, other control characters (tab and, with
 * `multiline`, line feed excepted), the Unicode separators and bidi controls replaced by
 * U+FFFD so the reader can see something was there. Nothing else is changed.
 */
export function terminalSafe(s: string, opts: { multiline?: boolean; max?: number } = {}): string {
  const re = opts.multiline ? /[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]/g : /[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]/g;
  const out = stripEscapeSequences(String(s)).replace(re, '\ufffd').replace(BIDI_RE, '\ufffd');
  return clip(out, opts.max ?? 0);
}

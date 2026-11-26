/**
 * niri bind keys (`niri.bind = "Mod+Shift+M"`): validation and normalisation.
 *
 * niri parses a bind as `<modifier>+…+<keysym>`: modifiers from a fixed list, then one xkb
 * keysym name looked up case-insensitively. An unknown modifier or keysym is a parse error for
 * the whole config file, and niri falls back to its built-in default config at the next login
 * (docs/research/niri-electron.md §1, §5). So a bind Vitrine can't vouch for is reported and
 * left out of the generated file instead of being written.
 *
 * The keysym check is an allow-list of the names people bind (letters, digits, F-keys,
 * navigation and editing keys, punctuation names, keypad keys, Latin-1 letters, XF86 media
 * and launch keys). A real but unusual keysym is rejected with a warning; bind it in your
 * own niri config instead.
 *
 * No dependencies beyond ./text, so config.ts can use it without an import cycle.
 */
import { terminalSafe } from './text';

/** niri's modifier names (case-insensitive), with the canonical name each one means. */
export const MODIFIER_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  ctrl: 'ctrl',
  control: 'ctrl',
  shift: 'shift',
  alt: 'alt',
  super: 'super',
  win: 'super',
  mod: 'mod',
  iso_level3_shift: 'mod5',
  mod5: 'mod5',
  iso_level5_shift: 'iso_level5_shift',
});

/** Modifier spellings niri does not have, with what to use instead. */
const NOT_MODIFIERS: Readonly<Record<string, string>> = Object.freeze({
  hyper: 'niri has no Hyper modifier; use Super or Mod',
  meta: 'niri has no Meta modifier; use Super, Mod or Alt',
  cmd: 'use Super or Mod',
  command: 'use Super or Mod',
  option: 'use Alt',
  opt: 'use Alt',
  logo: 'use Super or Mod',
});

/** Keysym names (lower case) accepted besides the patterns in {@link isKeyName}. */
const NAMED_KEYS = new Set(
  [
    // whitespace, editing, navigation
    'space', 'return', 'tab', 'iso_left_tab', 'escape', 'backspace', 'delete', 'insert',
    'home', 'end', 'prior', 'next', 'page_up', 'page_down', 'left', 'right', 'up', 'down', 'begin',
    'print', 'sys_req', 'scroll_lock', 'pause', 'break', 'menu', 'help', 'find', 'cancel', 'redo', 'undo',
    'caps_lock', 'num_lock', 'iso_enter',
    // punctuation
    'minus', 'equal', 'plus', 'comma', 'period', 'slash', 'backslash', 'semicolon', 'colon',
    'apostrophe', 'quotedbl', 'grave', 'quoteleft', 'quoteright', 'asciitilde', 'asciicircum',
    'bracketleft', 'bracketright', 'braceleft', 'braceright', 'parenleft', 'parenright',
    'less', 'greater', 'question', 'exclam', 'at', 'numbersign', 'dollar', 'percent',
    'ampersand', 'asterisk', 'underscore', 'bar', 'section', 'degree', 'sterling', 'mu',
    'acute', 'cedilla', 'diaeresis', 'paragraph', 'periodcentered', 'notsign', 'plusminus',
    'multiply', 'division', 'exclamdown', 'questiondown', 'guillemotleft', 'guillemotright',
    'guillemetleft', 'guillemetright', 'masculine', 'ordfeminine', 'onesuperior', 'twosuperior',
    'threesuperior', 'onehalf', 'onequarter', 'threequarters', 'brokenbar', 'currency', 'yen',
    'cent', 'copyright', 'registered', 'macron', 'hyphen', 'nobreakspace', 'eurosign',
    // Latin-1 and common Latin-2 letters (German, Nordic, French, Spanish, Polish, Czech…)
    'agrave', 'aacute', 'acircumflex', 'atilde', 'adiaeresis', 'aring', 'ae', 'ccedilla',
    'egrave', 'eacute', 'ecircumflex', 'ediaeresis', 'igrave', 'iacute', 'icircumflex', 'idiaeresis',
    'eth', 'ntilde', 'ograve', 'oacute', 'ocircumflex', 'otilde', 'odiaeresis', 'oslash', 'ooblique',
    'ugrave', 'uacute', 'ucircumflex', 'udiaeresis', 'yacute', 'thorn', 'ssharp', 'ydiaeresis',
    'oe', 'scaron', 'ccaron', 'zcaron', 'rcaron', 'ecaron', 'uring', 'lstroke', 'aogonek',
    'eogonek', 'zabovedot', 'zacute', 'sacute', 'nacute', 'cacute', 'odoubleacute', 'udoubleacute',
    // keypad
    'kp_0', 'kp_1', 'kp_2', 'kp_3', 'kp_4', 'kp_5', 'kp_6', 'kp_7', 'kp_8', 'kp_9',
    'kp_add', 'kp_subtract', 'kp_multiply', 'kp_divide', 'kp_enter', 'kp_decimal', 'kp_separator',
    'kp_equal', 'kp_space', 'kp_tab', 'kp_f1', 'kp_f2', 'kp_f3', 'kp_f4', 'kp_home', 'kp_left',
    'kp_up', 'kp_right', 'kp_down', 'kp_prior', 'kp_page_up', 'kp_next', 'kp_page_down',
    'kp_end', 'kp_begin', 'kp_insert', 'kp_delete',
  ],
);

/** Common names that are not keysyms, with the keysym to use. */
const KEY_HINTS: Readonly<Record<string, string>> = Object.freeze({
  enter: 'Return',
  esc: 'Escape',
  del: 'Delete',
  ins: 'Insert',
  pgup: 'Page_Up',
  pageup: 'Page_Up',
  pgdn: 'Page_Down',
  pagedown: 'Page_Down',
  bksp: 'BackSpace',
  arrowleft: 'Left',
  arrowright: 'Right',
  arrowup: 'Up',
  arrowdown: 'Down',
  printscreen: 'Print',
});

/** Is `name` an xkb keysym niri would accept as the key of a bind (case-insensitive)? */
export function isKeyName(name: string): boolean {
  const k = name.toLowerCase();
  if (/^[a-z0-9]$/.test(k)) return true;
  if (/^f(?:[1-9]|[12][0-9]|3[0-5])$/.test(k)) return true;
  if (/^xf86[a-z0-9_]+$/.test(k)) return true; // XF86AudioPlay, XF86Mail, XF86MonBrightnessUp…
  if (/^u[0-9a-f]{4,6}$/.test(k)) return true; // xkb's Unicode keysym names (U20AC)
  return NAMED_KEYS.has(k);
}

/** Keys that may be bound on their own (media and launch keys, F13 and up). */
function standsAlone(key: string): boolean {
  return /^(?:xf86[a-z0-9_]+|f(?:1[3-9]|2[0-9]|3[0-5]))$/i.test(key);
}

function distance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]!;
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = d[j]!;
      d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return d[b.length]!;
}

const MODIFIER_DISPLAY = ['Mod', 'Super', 'Ctrl', 'Alt', 'Shift', 'ISO_Level3_Shift', 'ISO_Level5_Shift', 'Win', 'Control', 'Mod5'];

function suggestModifier(m: string): string {
  const lower = m.toLowerCase();
  const best = MODIFIER_DISPLAY.map((d) => ({ d, n: distance(lower, d.toLowerCase()) })).sort((a, b) => a.n - b.n)[0];
  return best && best.n <= 2 ? ` (did you mean "${best.d}"?)` : '';
}

function shown(s: string): string {
  return JSON.stringify(terminalSafe(s, { max: 60 }));
}

export type BindKeyCheck = { ok: true; key: string } | { ok: false; reason: string };

/**
 * Validate a bind key: one or more niri modifiers and a known key name, joined by `+`, e.g.
 * `Mod+Shift+M`, `Super+Alt+XF86Mail`, `Mod+Ctrl+1`. A key on its own is accepted only for
 * media/launch keys and F13–F35 (binding `M` alone would take the letter from every app).
 * Returns the trimmed key, or a reason fit for a config warning.
 */
export function validateBindKey(raw: string): BindKeyCheck {
  const key = raw.trim();
  if (key === '') return { ok: false, reason: 'is empty' };
  if (!/^[A-Za-z0-9_+]+$/.test(key)) {
    return { ok: false, reason: `${shown(key)} should look like "Mod+Shift+M": modifiers and a key name joined by "+", no spaces or symbols` };
  }
  const parts = key.split('+');
  if (parts.some((p) => p === '')) return { ok: false, reason: `${shown(key)} has an empty part (a doubled, leading or trailing "+")` };
  const name = parts.pop()!;
  for (const m of parts) {
    const lower = m.toLowerCase();
    if (Object.hasOwn(MODIFIER_ALIASES, lower)) continue;
    const why = Object.hasOwn(NOT_MODIFIERS, lower) ? `; ${NOT_MODIFIERS[lower]}` : suggestModifier(m);
    return { ok: false, reason: `${shown(key)}: "${m}" is not a niri modifier${why}. Modifiers are Mod, Super, Ctrl, Alt, Shift, ISO_Level3_Shift and ISO_Level5_Shift` };
  }
  if (Object.hasOwn(MODIFIER_ALIASES, name.toLowerCase())) {
    return { ok: false, reason: `${shown(key)} ends with the modifier "${name}"; add a key, e.g. "${key}+M"` };
  }
  if (!isKeyName(name)) {
    const hint = Object.hasOwn(KEY_HINTS, name.toLowerCase()) ? KEY_HINTS[name.toLowerCase()] : undefined;
    return {
      ok: false,
      reason: `${shown(key)}: "${name}" is not a key name niri knows${hint ? ` (use "${hint}")` : ' (for example A–Z, 0–9, F1–F35, Return, Space, Tab, Left, comma, XF86AudioPlay)'}`,
    };
  }
  if (parts.length === 0 && !standsAlone(name)) {
    return { ok: false, reason: `${shown(key)} binds a key on its own, taking it from every app; add a modifier such as "Mod+${name}"` };
  }
  return { ok: true, key };
}

/**
 * Canonical form of a bind key for comparisons: modifiers aliased, sorted and lower-cased,
 * keysym lower-cased. `Shift+Mod+m` and `Mod+Shift+M` both become `mod+shift+m`.
 */
export function normalizeBindKey(key: string): string {
  const parts = key.split('+').map((p) => p.trim().toLowerCase());
  const keysym = parts.pop() ?? '';
  const mods = [...new Set(parts.map((p) => (Object.hasOwn(MODIFIER_ALIASES, p) ? MODIFIER_ALIASES[p]! : p)))].sort();
  return [...mods, keysym].join('+');
}

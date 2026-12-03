/**
 * Unread counts from page titles, for the tray badge.
 *
 * Recognised by default:
 *   "(3) Inbox - Outlook", "[3] Inbox", "(2) Chat | Microsoft Teams", "(99+) WhatsApp"
 *   "Inbox (3) - me@example.com - Gmail", "Inbox (1,234) - …"
 *   "Chat | 3 new", "3 unread messages", "Inbox - 12 items (3 unread)"
 *   "• Messages", "● Discord"   unread, count unknown → -1
 */

/** A count, allowing thousands separators: 3, 1234, 1,234, 1.234, 1 234. */
const COUNT = String.raw`(\d{1,3}(?:[,.  ]\d{3})+|\d+)`;
const SEP = String.raw`[-–—|:·•]`;
const DOTS = String.raw`[•●◉∙⋅·⦁]`;

const LEADING = new RegExp(String.raw`^\s*[(\[]${COUNT}\+?[)\]](?=\s|$)`);
const PAREN = new RegExp(String.raw`\(${COUNT}\+?\)(?=\s*(?:${SEP}|$))`);
const WORDY = new RegExp(String.raw`(?:^|${SEP}|\()\s*${COUNT}\+?\s+(?:new|unread)\b`, 'i');
const DOT = new RegExp(String.raw`^\s*${DOTS}`);

const DEFAULT_PATTERNS: readonly RegExp[] = [LEADING, PAREN, WORDY];

const cache = new Map<string, RegExp | null>();

/**
 * Compile a user badge pattern. Accepts a plain regex source (`^\((\d+)\)`) or the
 * `/source/flags` form (`/(\d+) unread/i`). Returns null when it does not compile.
 */
export function compileBadgePattern(pattern: string): RegExp | null {
  if (cache.has(pattern)) return cache.get(pattern) ?? null;
  let re: RegExp | null;
  try {
    const m = /^\/(.+)\/([dgimsuvy]*)$/s.exec(pattern);
    // Drop g/y: they make RegExp#exec stateful.
    re = m ? new RegExp(m[1]!, m[2]!.replace(/[gy]/g, '')) : new RegExp(pattern);
  } catch {
    re = null;
  }
  cache.set(pattern, re);
  return re;
}

function toCount(raw: string | undefined): number | null {
  if (raw === undefined) return -1;
  const digits = raw.replace(/\D/g, '');
  if (digits === '') return -1;
  const n = Number.parseInt(digits, 10);
  return n > 0 ? n : null;
}

/**
 * Unread count from a page title.
 *
 * Returns a positive count, `-1` for "unread, count unknown" (a leading dot or bullet, or a
 * custom pattern that matches without capturing digits), or `null` when nothing is unread.
 * A zero count ("(0) Inbox") is `null`.
 *
 * `pattern` is AppSpec.badgePattern: a regex string whose first capture group is the count.
 * When given (and valid) it replaces the defaults; an invalid pattern falls back to them.
 */
export function parseBadge(title: string, pattern?: string): number | null {
  if (!title) return null;
  const custom = pattern ? compileBadgePattern(pattern) : null;
  if (custom) {
    const m = custom.exec(title);
    return m ? toCount(m[1]) : null;
  }
  for (const re of DEFAULT_PATTERNS) {
    const m = re.exec(title);
    if (m) return toCount(m[1]);
  }
  return DOT.test(title) ? -1 : null;
}

/** The title without its unread decoration, for the window title: "(3) Inbox - Outlook" → "Inbox - Outlook". */
export function stripBadge(title: string): string {
  return title
    .replace(new RegExp(String.raw`^\s*[(\[]${COUNT}\+?[)\]]\s*`), '')
    .replace(new RegExp(String.raw`^\s*${DOTS}\s*`), '')
    .replace(new RegExp(String.raw`\s*\(${COUNT}\+?\)(?=\s*(?:${SEP}|$))`), '')
    .replace(new RegExp(String.raw`\s*${SEP}\s*${COUNT}\+?\s+(?:new|unread)\b(?:\s+\w+)?\s*$`, 'i'), '')
    .replace(new RegExp(String.raw`^\s*${COUNT}\+?\s+(?:new|unread)\b(?:\s+\w+)?\s*${SEP}\s*`, 'i'), '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Small helpers to print CSS. Every declaration Vitrine emits carries `!important`: the sheet
 * is inserted with `cssOrigin: 'user'`, and user-origin `!important` beats author styles,
 * author `!important` and inline styles alike.
 */

export type Decl = readonly [property: string, value: string];

/** Strip characters that could end a declaration or block, so a value can't inject CSS. */
export function safeValue(v: string): string {
  return v.replace(/[;{}<>\\]/g, '').replace(/!important/gi, '').replace(/\s+/g, ' ').trim();
}

/** A rule with one selector per line and one `!important` declaration per line. Empty when there are no declarations. */
export function rule(selectors: string | readonly string[], decls: readonly Decl[]): string {
  const live = decls.filter(([, v]) => v !== '');
  if (live.length === 0) return '';
  const sel = (typeof selectors === 'string' ? [selectors] : selectors).join(',\n');
  const body = live.map(([p, v]) => `  ${p}: ${safeValue(v)} !important;`).join('\n');
  return `${sel} {\n${body}\n}\n`;
}

/** Join CSS chunks, dropping empty ones. */
export function joinCss(parts: readonly string[]): string {
  return parts.filter((p) => p.trim() !== '').join('\n');
}

/** A comment safe to embed (no early `*\/`). */
export function comment(text: string): string {
  return `/* ${text.replace(/\*\//g, '* /').replace(/\s+/g, ' ').trim()} */\n`;
}

const GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong',
]);

/**
 * A font-family list from a user setting. A single name is quoted and given `fallback`;
 * a comma-separated stack is kept (names quoted, generic keywords left bare).
 * Returns undefined for an empty setting.
 */
export function fontStack(font: string | undefined, fallback: string): string | undefined {
  if (font === undefined) return undefined;
  const cleaned = font.replace(/[;{}<>\\!]/g, '').trim();
  if (cleaned === '') return undefined;
  const names = cleaned
    .split(',')
    .map((n) => n.trim().replace(/^["']+|["']+$/g, '').replace(/["']/g, '').trim())
    .filter((n) => n !== '');
  if (names.length === 0) return undefined;
  const fmt = (n: string): string => (GENERIC_FAMILIES.has(n.toLowerCase()) ? n.toLowerCase() : `"${n}"`);
  const list = names.map(fmt);
  if (names.length === 1 && !GENERIC_FAMILIES.has(names[0]!.toLowerCase())) list.push(fallback);
  return list.join(', ');
}

export const UI_FONT_FALLBACK = 'system-ui, sans-serif';
export const MONO_FONT_FALLBACK = 'ui-monospace, monospace';

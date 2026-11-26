/**
 * `vitrine waybar`: the JSON a Waybar custom module reads (`"return-type": "json"`).
 *
 * Pure functions only: the CLI (src/cli/commands/waybar.ts) asks each running app for its
 * status over the control socket and feeds the results in here.
 *
 * Waybar renders `text` and `tooltip` as Pango markup (unless the module sets
 * `"escape": true`), so app names are escaped here. The format strings and glyphs come from
 * the user and are passed through, so they may contain markup such as
 * `<span font_family='Symbols Nerd Font'>…</span>`.
 */
import type { WaybarSettings } from './types';

export const DEFAULT_WAYBAR: Readonly<WaybarSettings> = Object.freeze({
  format: '{apps}',
  formatIdle: '',
  icons: Object.freeze({}) as Record<string, string>,
});

/** Placeholders every format understands, besides `{<app id>}`. */
export const WAYBAR_PLACEHOLDERS: readonly string[] = Object.freeze(['total', 'apps']);

/** Glyphs for the built-in presets; `[waybar] icons` overrides them. Other apps use their initial. */
export const BUILTIN_GLYPHS: Readonly<Record<string, string>> = Object.freeze({
  outlook: '✉',
  'outlook-calendar': '📅',
  teams: '💬',
  'google-messages': '📱',
  gmail: '📧',
  'google-calendar': '🗓',
  'google-chat': '🗨',
  'google-meet': '📹',
  whatsapp: '📞',
  discord: '🎮',
  slack: '#',
  'microsoft-todo': '☑',
  notion: '📝',
  linear: '◆',
  lab: '🧪',
});

/** One app as the module sees it. */
export interface WaybarEntry {
  id: string;
  name: string;
  glyph: string;
  /** The app answered on its control socket. */
  running: boolean;
  /** Unread count (0 when unknown or not running). */
  unread: number;
  dnd: boolean;
}

/** What Waybar reads, one JSON object per line. */
export interface WaybarOutput {
  text: string;
  tooltip: string;
  /** `unread` or `idle`, plus `dnd` when any app is in do-not-disturb. */
  class: string[];
  /** `unread`, `idle`, `dnd-unread` or `dnd-idle`, for Waybar's `format-icons`. */
  alt: string;
  /** The unread total, capped at 100. */
  percentage: number;
}

/** The status fields the module uses (a subset of ControlStatus). */
export interface WaybarStatus {
  unread: number | null;
  dnd?: boolean;
}

/** The glyph for an app in `{apps}`: configured icon, built-in glyph, or the name's initial. */
export function appGlyph(app: { id: string; name: string }, icons: Readonly<Record<string, string>> = {}): string {
  if (Object.hasOwn(icons, app.id)) return icons[app.id]!;
  if (Object.hasOwn(BUILTIN_GLYPHS, app.id)) return BUILTIN_GLYPHS[app.id]!;
  const initial = [...app.name.trim()][0] ?? [...app.id][0] ?? '?';
  return initial.toUpperCase();
}

/** Escape text for Pango markup. */
export function markupEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** An entry from an app and its status (undefined = not running). */
export function waybarEntry(
  app: { id: string; name: string },
  status: WaybarStatus | undefined,
  icons: Readonly<Record<string, string>> = {},
): WaybarEntry {
  const unread = status && typeof status.unread === 'number' && Number.isFinite(status.unread) && status.unread > 0 ? Math.floor(status.unread) : 0;
  return { id: app.id, name: app.name, glyph: appGlyph(app, icons), running: status !== undefined, unread, dnd: status?.dnd === true };
}

/** The `{…}` placeholders a format uses, in order, without duplicates. */
export function formatPlaceholders(format: string): string[] {
  const out: string[] = [];
  for (const m of format.matchAll(/\{([^{}\s]*)\}/g)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

/** Replace `{name}` with `values[name]`; unknown placeholders are left as they are. */
export function renderFormat(format: string, values: Readonly<Record<string, string>>): string {
  return format.replace(/\{([^{}\s]*)\}/g, (whole, name: string) => (Object.hasOwn(values, name) ? values[name]! : whole));
}

/** The placeholder values for a set of entries: total, apps and one per app id. */
export function formatValues(entries: readonly WaybarEntry[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const e of entries) values[e.id] = String(e.unread);
  values.total = String(entries.reduce((n, e) => n + e.unread, 0));
  values.apps = entries
    .filter((e) => e.unread > 0)
    .map((e) => `${e.glyph}${e.unread}`)
    .join(' ');
  return values;
}

/** Build the module output. Entries keep their order (config order) everywhere. */
export function buildWaybar(entries: readonly WaybarEntry[], formats: { format: string; formatIdle: string }): WaybarOutput {
  const values = formatValues(entries);
  const total = Number(values.total);
  const running = entries.filter((e) => e.running);
  const dnd = running.some((e) => e.dnd);
  const state = total > 0 ? 'unread' : 'idle';

  let tooltip: string;
  if (running.length === 0) tooltip = 'No Vitrine apps running';
  else {
    const lines = [total > 0 ? `${total} unread` : 'Nothing unread'];
    for (const e of running) {
      lines.push(`${markupEscape(e.name)} — ${e.unread > 0 ? `${e.unread} unread` : 'no unread'}${e.dnd ? ' (do not disturb)' : ''}`);
    }
    tooltip = lines.join('\n');
  }

  return {
    text: renderFormat(total > 0 ? formats.format : formats.formatIdle, values).trim(),
    tooltip,
    class: dnd ? [state, 'dnd'] : [state],
    alt: dnd ? `dnd-${state}` : state,
    percentage: Math.min(100, total),
  };
}

/** One line of Waybar JSON (no trailing newline). */
export function serializeWaybar(o: WaybarOutput): string {
  return JSON.stringify({ text: o.text, tooltip: o.tooltip, class: o.class, alt: o.alt, percentage: o.percentage });
}

/** The id with the most unread (first one wins a tie), or undefined when nothing is unread. */
export function mostUnread(statuses: ReadonlyArray<{ id: string; unread: number | null | undefined }>): string | undefined {
  let best: string | undefined;
  let bestCount = 0;
  for (const s of statuses) {
    const n = typeof s.unread === 'number' && Number.isFinite(s.unread) ? s.unread : 0;
    if (n > bestCount) {
      best = s.id;
      bestCount = n;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------
// --watch
// ---------------------------------------------------------------------------------------

/** Passes a line only when it differs from the previous one it passed. */
export class ChangeFilter {
  private last: string | undefined;

  /** True when `line` should be printed (it differs from the last printed line). */
  accept(line: string): boolean {
    if (line === this.last) return false;
    this.last = line;
    return true;
  }
}

export interface WatchOptions {
  /** Compute the current line. */
  produce(): Promise<string>;
  /** Print a line (called only when it changed). */
  emit(line: string): void;
  /** Wait between polls; should resolve early when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  intervalMs: number;
  signal?: AbortSignal;
}

/**
 * Poll forever (until `signal` aborts): produce a line, emit it if it changed, sleep.
 * The first line is always emitted. Resolves with the number of lines emitted.
 */
export async function watchLoop(opts: WatchOptions): Promise<number> {
  const filter = new ChangeFilter();
  let emitted = 0;
  while (!opts.signal?.aborted) {
    const line = await opts.produce();
    if (opts.signal?.aborted) break;
    if (filter.accept(line)) {
      opts.emit(line);
      emitted++;
    }
    await opts.sleep(opts.intervalMs, opts.signal);
  }
  return emitted;
}

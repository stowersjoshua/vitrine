import { describe, expect, it } from 'vitest';
import {
  appGlyph,
  BUILTIN_GLYPHS,
  buildWaybar,
  ChangeFilter,
  DEFAULT_WAYBAR,
  formatPlaceholders,
  formatValues,
  markupEscape,
  mostUnread,
  renderFormat,
  serializeWaybar,
  watchLoop,
  waybarEntry,
  type WaybarEntry,
} from '../src/core/waybar';
import { PRESET_IDS } from '../src/presets';

const outlook = { id: 'outlook', name: 'Outlook' };
const teams = { id: 'teams', name: 'Microsoft Teams' };
const messages = { id: 'google-messages', name: 'Google Messages' };
const wiki = { id: 'wiki', name: 'wiki & <docs>' };
const icons = { outlook: '✉', teams: '💬' };
const formats = { format: DEFAULT_WAYBAR.format, formatIdle: DEFAULT_WAYBAR.formatIdle };

/** Entries for outlook, teams, google-messages and wiki from a status per id (absent = not running). */
function entries(statuses: Record<string, { unread: number | null; dnd?: boolean }>): WaybarEntry[] {
  return [outlook, teams, messages, wiki].map((app) => waybarEntry(app, statuses[app.id], icons));
}

describe('glyphs and entries', () => {
  it('uses the configured icon, then the built-in glyph, then the initial', () => {
    expect(appGlyph(outlook, { outlook: 'O!' })).toBe('O!');
    expect(appGlyph(outlook)).toBe('✉');
    expect(appGlyph(teams)).toBe('💬');
    expect(appGlyph({ id: 'wiki', name: 'wiki' })).toBe('W');
    expect(appGlyph({ id: 'x', name: '  ' })).toBe('X');
    expect(appGlyph({ id: 'toString', name: 'z' }, {})).toBe('Z');
  });

  it('has a built-in glyph for every preset', () => {
    expect(Object.keys(BUILTIN_GLYPHS).sort()).toEqual([...PRESET_IDS].sort());
  });

  it('normalises statuses', () => {
    expect(waybarEntry(outlook, undefined)).toEqual({ id: 'outlook', name: 'Outlook', glyph: '✉', running: false, unread: 0, dnd: false });
    expect(waybarEntry(outlook, { unread: null })).toMatchObject({ running: true, unread: 0, dnd: false });
    expect(waybarEntry(outlook, { unread: 3.7, dnd: true })).toMatchObject({ running: true, unread: 3, dnd: true });
    expect(waybarEntry(outlook, { unread: -1 })).toMatchObject({ unread: 0 });
    expect(waybarEntry(outlook, { unread: Number.NaN })).toMatchObject({ unread: 0 });
  });
});

describe('formats', () => {
  it('finds placeholders', () => {
    expect(formatPlaceholders('{total} {apps} {outlook} {total} {} { x }')).toEqual(['total', 'apps', 'outlook', '']);
  });

  it('renders known placeholders and leaves unknown ones', () => {
    expect(renderFormat('✉{total} {nope} {apps}', { total: '5', apps: 'a' })).toBe('✉5 {nope} a');
    expect(renderFormat('{toString}', {})).toBe('{toString}');
  });

  it('computes total, apps and one value per app', () => {
    const v = formatValues(entries({ outlook: { unread: 3 }, teams: { unread: 2 }, 'google-messages': { unread: 0 } }));
    expect(v).toEqual({ outlook: '3', teams: '2', 'google-messages': '0', wiki: '0', total: '5', apps: '✉3 💬2' });
  });
});

describe('buildWaybar', () => {
  it('unread: text, tooltip with total and per-app lines, class, alt, percentage', () => {
    const o = buildWaybar(entries({ outlook: { unread: 3 }, teams: { unread: 2 }, 'google-messages': { unread: null } }), formats);
    expect(o).toEqual({
      text: '✉3 💬2',
      tooltip: '5 unread\nOutlook — 3 unread\nMicrosoft Teams — 2 unread\nGoogle Messages — no unread',
      class: ['unread'],
      alt: 'unread',
      percentage: 5,
    });
  });

  it('idle: format-idle, and "" hides the module', () => {
    const e = entries({ outlook: { unread: 0 }, teams: { unread: null } });
    expect(buildWaybar(e, formats)).toEqual({
      text: '',
      tooltip: 'Nothing unread\nOutlook — no unread\nMicrosoft Teams — no unread',
      class: ['idle'],
      alt: 'idle',
      percentage: 0,
    });
    expect(buildWaybar(e, { format: '{apps}', formatIdle: '✉ {total}' }).text).toBe('✉ 0');
  });

  it('nothing running', () => {
    const o = buildWaybar(entries({}), { format: '{apps}', formatIdle: '✉' });
    expect(o).toEqual({ text: '✉', tooltip: 'No Vitrine apps running', class: ['idle'], alt: 'idle', percentage: 0 });
    expect(buildWaybar([], formats).tooltip).toBe('No Vitrine apps running');
  });

  it('dnd adds a class and prefixes alt, and is noted in the tooltip', () => {
    const unread = buildWaybar(entries({ outlook: { unread: 1 }, teams: { unread: 0, dnd: true } }), formats);
    expect(unread.class).toEqual(['unread', 'dnd']);
    expect(unread.alt).toBe('dnd-unread');
    expect(unread.tooltip).toContain('Microsoft Teams — no unread (do not disturb)');
    const idle = buildWaybar(entries({ teams: { unread: 0, dnd: true } }), formats);
    expect(idle.class).toEqual(['idle', 'dnd']);
    expect(idle.alt).toBe('dnd-idle');
  });

  it('custom formats with per-app placeholders', () => {
    const o = buildWaybar(entries({ outlook: { unread: 4 }, teams: { unread: 1 } }), { format: '<b>{total}</b> {outlook}/{teams}/{wiki}', formatIdle: '' });
    expect(o.text).toBe('<b>5</b> 4/1/0');
  });

  it('escapes app names in the tooltip (Pango markup) but not user formats', () => {
    const o = buildWaybar(entries({ wiki: { unread: 2 } }), { format: "<span color='red'>{apps}</span>", formatIdle: '' });
    expect(o.tooltip).toContain('wiki &amp; &lt;docs&gt; — 2 unread');
    expect(o.text).toBe("<span color='red'>W2</span>");
    expect(markupEscape('a&b<c>')).toBe('a&amp;b&lt;c&gt;');
  });

  it('caps percentage at 100', () => {
    expect(buildWaybar(entries({ outlook: { unread: 250 } }), formats).percentage).toBe(100);
  });

  it('serialises one line of JSON with the Waybar keys in order', () => {
    const line = serializeWaybar(buildWaybar(entries({ outlook: { unread: 3 }, teams: { unread: 2 } }), formats));
    expect(line).not.toContain('\n');
    expect(Object.keys(JSON.parse(line))).toEqual(['text', 'tooltip', 'class', 'alt', 'percentage']);
    expect(JSON.parse(line).tooltip.split('\n')).toHaveLength(3);
  });
});

describe('mostUnread', () => {
  it('picks the largest count, first one on a tie, nothing when all are zero', () => {
    expect(mostUnread([{ id: 'a', unread: 1 }, { id: 'b', unread: 5 }, { id: 'c', unread: 5 }])).toBe('b');
    expect(mostUnread([{ id: 'a', unread: 0 }, { id: 'b', unread: null }])).toBeUndefined();
    expect(mostUnread([])).toBeUndefined();
  });
});

describe('--watch diffing', () => {
  it('ChangeFilter passes a line only when it changed', () => {
    const f = new ChangeFilter();
    expect(['a', 'a', 'b', 'b', 'a', 'a'].map((l) => f.accept(l))).toEqual([true, false, true, false, true, false]);
  });

  it('watchLoop emits the first line and every change, sleeps between polls and stops on abort', async () => {
    const lines = ['x', 'x', 'y', 'y', 'y', 'x', 'z'];
    const emitted: string[] = [];
    const sleeps: number[] = [];
    const ac = new AbortController();
    let i = 0;
    const count = await watchLoop({
      produce: async () => lines[i++]!,
      emit: (l) => emitted.push(l),
      sleep: async (ms) => {
        sleeps.push(ms);
        if (i >= lines.length) ac.abort();
      },
      intervalMs: 5000,
      signal: ac.signal,
    });
    expect(emitted).toEqual(['x', 'y', 'x', 'z']);
    expect(count).toBe(4);
    expect(sleeps).toEqual(Array(lines.length).fill(5000));
  });

  it('does not emit a line produced after the abort', async () => {
    const ac = new AbortController();
    const emitted: string[] = [];
    await watchLoop({
      produce: async () => {
        ac.abort();
        return 'late';
      },
      emit: (l) => emitted.push(l),
      sleep: async () => {},
      intervalMs: 1,
      signal: ac.signal,
    });
    expect(emitted).toEqual([]);
  });
});

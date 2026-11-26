/**
 * Surface census: what a logged-in page is actually painted with, so theme mappings can be
 * refined against the real thing (Teams, Outlook and Messages differ from their public
 * design-system docs, and only render their real UI after sign-in).
 *
 * Runs a self-contained script in every frame (WebFrameMain.executeJavaScript, main world)
 * that collects:
 *  - colour-valued custom properties on :root, body, Fluent providers and theme containers,
 *    plus the first ~200 elements that set custom properties inline;
 *  - large elements (≥ 2 % of the viewport) with an opaque computed background, each with a
 *    short selector (tag#id.class[data-tid][data-app-section][role]) and the token its colour
 *    most likely comes from.
 * Tokens are de-duplicated (name + value), surfaces de-duplicated and sorted by area.
 *
 * The report goes to stateDir()/inspect/<id>-<timestamp>.json, with per-frame details and
 * which notification path the page used (window vs service worker; research §13).
 *
 * The census runs in the page's main world, so the page can return anything (it can patch
 * getComputedStyle, CSS.supports…). Its result is treated as untrusted: {@link sanitizeCensus}
 * checks every type, clips every string and strips control characters and escape sequences
 * before anything reaches the report file or the CLI's terminal.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { WebFrameMain } from 'electron';
import type { InspectReport, InspectSurface, InspectToken } from '../core/control';
import { stateDir } from '../core/paths';
import { singleLine } from '../core/text';
import type { AppContext } from './context';
import { errorMessage, withTimeout } from './util';

interface FrameCensus {
  url: string;
  viewport: { width: number; height: number };
  tokens: InspectToken[];
  surfaces: InspectSurface[];
  notes: string[];
  elements: number;
}

/**
 * Runs in the page. Stringified, so it must not reference anything outside itself.
 * Types are erased at compile time.
 */
function census(): FrameCensus {
  const MAX_SCAN = 8000;
  const MAX_TOKENS = 4000;
  const MAX_INLINE = 200;
  const MAX_SCOPES = 40;
  const MAX_SURFACES = 120;
  const MIN_FRACTION = 0.02;
  const doc = document;
  const root = doc.documentElement;
  const notes: string[] = [];
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  const varea = vw * vh;

  const KEYWORD = /^(?:inherit|initial|unset|revert|revert-layer|currentcolor|none)$/i;
  const looksLikeColor = (v: string): boolean => {
    if (v === '' || v.length > 160 || KEYWORD.test(v) || v.includes('var(') || /^[\d.+-]/.test(v)) return false;
    try {
      return CSS.supports('color', v);
    } catch {
      return false;
    }
  };

  const tokens = new Map<string, InspectToken>();
  const addToken = (name: string, raw: string, scope: string): void => {
    if (tokens.size >= MAX_TOKENS) return;
    const value = raw.trim();
    if (!looksLikeColor(value)) return;
    const key = `${name}\u0000${value}`;
    if (!tokens.has(key)) tokens.set(key, { name, value, scope });
  };

  // Atomic/hashed class names (griffel "f1euv43f", emotion "css-1x2y3z", styled "sc-a1b2") say nothing.
  const HASHY = /^(?=[\w-]*\d)[\w-]{5,10}$|^css-|^sc-/;
  const selectorOf = (el: Element): string => {
    if (el === root) return 'html';
    let s = el.tagName.toLowerCase();
    const id = el.id;
    if (id && id.length <= 48 && !/\d{5,}|[0-9a-f]{8}-[0-9a-f]{4}/i.test(id)) s += `#${CSS.escape(id)}`;
    let n = 0;
    for (const c of Array.from(el.classList)) {
      if (n >= 3) break;
      if (c.length > 48 || HASHY.test(c)) continue;
      s += `.${CSS.escape(c)}`;
      n++;
    }
    for (const a of ['data-tid', 'data-app-section', 'role']) {
      const v = el.getAttribute(a);
      if (v && v.length <= 60) s += `[${a}="${CSS.escape(v)}"]`;
    }
    return s;
  };

  // 1. Custom properties on the theme scopes.
  const scopes: [Element, string][] = [];
  if (root) scopes.push([root, ':root']);
  if (doc.body) scopes.push([doc.body, 'body']);
  try {
    const extra = Array.from(doc.querySelectorAll('[class*="fui-FluentProvider"], [class*="theme"], body[class]'));
    for (const el of extra.slice(0, MAX_SCOPES)) if (el !== doc.body && el !== root) scopes.push([el, selectorOf(el)]);
  } catch {
    /* ignore */
  }
  let customSeen = 0;
  for (const [el, scope] of scopes) {
    const cs = getComputedStyle(el);
    for (let i = 0; i < cs.length; i++) {
      const name = cs.item(i);
      if (!name.startsWith('--')) continue;
      customSeen++;
      addToken(name, cs.getPropertyValue(name), scope);
    }
  }

  // 2. Inline custom properties.
  try {
    for (const el of Array.from(doc.querySelectorAll('[style*="--"]')).slice(0, MAX_INLINE)) {
      const st = (el as HTMLElement).style;
      if (!st) continue;
      for (let i = 0; i < st.length; i++) {
        const name = st.item(i);
        if (name.startsWith('--')) addToken(name, st.getPropertyValue(name), `${selectorOf(el)}[style]`);
      }
    }
  } catch {
    /* ignore */
  }

  // 3. Fallback: if computed style didn't enumerate custom properties, read the stylesheets.
  if (customSeen === 0) {
    let rules = 0;
    const walk = (list: CSSRuleList): void => {
      for (const r of Array.from(list)) {
        if (++rules > 20000) return;
        if (r instanceof CSSStyleRule) {
          const st = r.style;
          for (let i = 0; i < st.length; i++) {
            const name = st.item(i);
            if (name.startsWith('--')) addToken(name, st.getPropertyValue(name), r.selectorText.slice(0, 120));
          }
        }
        const nested = (r as CSSGroupingRule).cssRules;
        if (nested) walk(nested);
      }
    };
    for (const sheet of Array.from(doc.styleSheets)) {
      try {
        walk(sheet.cssRules);
      } catch {
        /* cross-origin sheet */
      }
    }
    notes.push('custom properties read from stylesheets (computed style did not enumerate them)');
  }

  // Colour normalisation, to match surfaces against tokens.
  const probe = doc.createElement('span');
  probe.style.display = 'none';
  (doc.body ?? root).appendChild(probe);
  const normalize = (v: string): string | null => {
    probe.style.color = '';
    probe.style.color = v;
    if (probe.style.color === '') return null;
    return getComputedStyle(probe).color;
  };
  const rgba = (c: string): [number, number, number, number] | null => {
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(c);
    if (!m) return null;
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number.parseFloat(m[4]) / 100 : Number.parseFloat(m[4]);
    return [Number(m[1]), Number(m[2]), Number(m[3]), a];
  };
  const alphaOf = (c: string): number => {
    const v = rgba(c);
    if (v) return v[3];
    const m = /\/\s*([\d.]+)(%?)\s*\)$/.exec(c);
    if (!m) return c === 'transparent' ? 0 : 1;
    return m[2] ? Number.parseFloat(m[1]!) / 100 : Number.parseFloat(m[1]!);
  };
  const byColor = new Map<string, string[]>();
  for (const t of tokens.values()) {
    const n = normalize(t.value);
    if (!n) continue;
    const list = byColor.get(n);
    if (list) {
      if (!list.includes(t.name)) list.push(t.name);
    } else byColor.set(n, [t.name]);
  }
  const prefer = (names: string[]): string =>
    names.find((n) => /background|surface|canvas|\bbg\b|-bg|Bg/i.test(n)) ?? names[0]!;
  const guess = (bg: string): string | undefined => {
    const exact = byColor.get(bg);
    if (exact) return prefer(exact);
    const c = rgba(bg);
    if (!c) return undefined;
    let best: string | undefined;
    let bestD = 4; // within a rounding error
    for (const [col, names] of byColor) {
      const k = rgba(col);
      if (!k || Math.abs(k[3] - c[3]) > 0.02) continue;
      const d = Math.hypot(k[0] - c[0], k[1] - c[1], k[2] - c[2]);
      if (d < bestD) {
        bestD = d;
        best = prefer(names);
      }
    }
    return best;
  };

  // 4. Large opaque surfaces.
  const SKIP = new Set(['HEAD', 'SCRIPT', 'STYLE', 'LINK', 'META', 'TITLE', 'NOSCRIPT', 'TEMPLATE', 'BR', 'SVG', 'PATH']);
  const surfaces = new Map<string, InspectSurface>();
  const all = doc.getElementsByTagName('*');
  const total = all.length;
  const limit = Math.min(total, MAX_SCAN);
  if (total > MAX_SCAN) notes.push(`scanned the first ${MAX_SCAN} of ${total} elements`);
  for (let i = 0; i < limit; i++) {
    const el = all[i]!;
    if (SKIP.has(el.tagName.toUpperCase()) || el === probe) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    const w = Math.min(vw, r.right) - Math.max(0, r.left);
    const h = Math.min(vh, r.bottom) - Math.max(0, r.top);
    if (w <= 0 || h <= 0) continue;
    const frac = (w * h) / varea;
    if (frac < MIN_FRACTION) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || Number.parseFloat(cs.opacity) === 0) continue;
    const bg = cs.backgroundColor;
    if (alphaOf(bg) < 0.95) continue;
    const selector = selectorOf(el);
    const key = `${selector}|${bg}`;
    const areaPct = Math.round(frac * 1000) / 10;
    const prev = surfaces.get(key);
    if (prev && prev.areaPct >= areaPct) continue;
    const s: InspectSurface = { selector, background: bg, areaPct };
    const t = guess(bg);
    if (t) s.token = t;
    surfaces.set(key, s);
  }
  probe.remove();

  return {
    url: `${location.origin}${location.pathname}`,
    viewport: { width: vw, height: vh },
    tokens: Array.from(tokens.values()),
    surfaces: Array.from(surfaces.values())
      .sort((a, b) => b.areaPct - a.areaPct)
      .slice(0, MAX_SURFACES),
    notes,
    elements: total,
  };
}

const CENSUS_SOURCE = `(${census.toString()})()`;

const CENSUS_LIMITS = Object.freeze({ tokens: 4000, surfaces: 120, notes: 20, name: 200, value: 200, scope: 200, selector: 300, background: 120, note: 300, url: 2048 });

function finite(v: unknown, min: number, max: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return Math.min(max, Math.max(min, n));
}

/**
 * A frame's census result as the page returned it → a well-formed FrameCensus: types
 * checked, counts and strings clipped, control characters and escape sequences removed.
 * Null when the result isn't an object at all.
 */
export function sanitizeCensus(raw: unknown): FrameCensus | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? singleLine(v, max) : '');
  const list = (v: unknown, max: number): Record<string, unknown>[] =>
    Array.isArray(v) ? v.slice(0, max).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)) : [];
  const tokens: InspectToken[] = [];
  for (const t of list(r.tokens, CENSUS_LIMITS.tokens)) {
    const name = text(t.name, CENSUS_LIMITS.name);
    const value = text(t.value, CENSUS_LIMITS.value);
    if (name.startsWith('--') && value !== '') tokens.push({ name, value, scope: text(t.scope, CENSUS_LIMITS.scope) });
  }
  const surfaces: InspectSurface[] = [];
  for (const x of list(r.surfaces, CENSUS_LIMITS.surfaces)) {
    const selector = text(x.selector, CENSUS_LIMITS.selector);
    const background = text(x.background, CENSUS_LIMITS.background);
    if (selector === '' || background === '') continue;
    const surface: InspectSurface = { selector, background, areaPct: Math.round(finite(x.areaPct, 0, 100) * 10) / 10 };
    const token = text(x.token, CENSUS_LIMITS.name);
    if (token) surface.token = token;
    surfaces.push(surface);
  }
  const vp = r.viewport && typeof r.viewport === 'object' ? (r.viewport as Record<string, unknown>) : {};
  return {
    url: text(r.url, CENSUS_LIMITS.url),
    viewport: { width: Math.round(finite(vp.width, 0, 100_000)), height: Math.round(finite(vp.height, 0, 100_000)) },
    tokens,
    surfaces,
    notes: (Array.isArray(r.notes) ? r.notes.slice(0, CENSUS_LIMITS.notes) : []).map((n) => text(n, CENSUS_LIMITS.note)).filter(Boolean),
    elements: Math.round(finite(r.elements, 0, 1e9)),
  };
}

function frameLabel(frame: WebFrameMain): string {
  let host = '';
  try {
    host = new URL(frame.url).host;
  } catch {
    /* ignore */
  }
  // frame.name is set by the page: one clean, short line.
  return `iframe(${host || singleLine(frame.name, 60) || singleLine(frame.url.split(/[?#]/)[0] ?? '', 80) || 'about:blank'})`;
}

function stripQuery(url: string): string {
  try {
    const u = new URL(url);
    u.search = '';
    u.hash = '';
    u.username = '';
    u.password = '';
    return u.toString();
  } catch {
    return '';
  }
}

export async function runInspect(ctx: AppContext): Promise<InspectReport> {
  const win = ctx.liveWindow();
  if (!win) throw new Error('the app window is not open');
  const wc = win.webContents;
  const main = wc.mainFrame;
  const frames = main.framesInSubtree.filter((f) => !f.detached && !f.isDestroyed());
  frames.sort((a, b) => (a === main ? -1 : b === main ? 1 : 0));

  const results = await Promise.all(
    frames.map(async (frame) => {
      const label = frame === main ? '' : frameLabel(frame);
      try {
        const result = sanitizeCensus(await withTimeout(frame.executeJavaScript(CENSUS_SOURCE), 8000, 'the frame did not answer'));
        if (!result) return { frame, label, error: 'the frame returned no census' };
        return { frame, label, result };
      } catch (err) {
        return { frame, label, error: singleLine(errorMessage(err), 300) };
      }
    }),
  );

  const tokens = new Map<string, InspectToken>();
  const surfaces: InspectSurface[] = [];
  let ok = 0;
  for (const r of results) {
    if (!('result' in r) || !r.result) continue;
    ok++;
    for (const t of r.result.tokens ?? []) {
      const key = `${t.name}\u0000${t.value}`;
      if (!tokens.has(key)) tokens.set(key, r.label ? { ...t, scope: `${r.label} ${t.scope}` } : t);
    }
    for (const s of r.result.surfaces ?? []) surfaces.push(r.label ? { ...s, selector: `${r.label} ${s.selector}` } : s);
  }
  surfaces.sort((a, b) => b.areaPct - a.areaPct);

  const takenAt = new Date().toISOString();
  const report: InspectReport = {
    app: ctx.id,
    url: stripQuery(wc.getURL()),
    takenAt,
    frames: ok,
    tokens: Array.from(tokens.values()).sort((a, b) => a.name.localeCompare(b.name) || a.scope.localeCompare(b.scope)),
    surfaces: surfaces.slice(0, 200),
  };

  const full = {
    ...report,
    vitrine: {
      glass: ctx.theming?.glass ?? null,
      opacity: ctx.theming?.opacity ?? null,
      palette: ctx.theming?.paletteSource ?? null,
      adapters: ctx.spec.adapters,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
    },
    notifications: { ...ctx.notificationCounts },
    frameDetails: results.map((r) => ({
      frame: r.label || 'main',
      url: stripQuery(r.frame.isDestroyed() ? '' : r.frame.url),
      ...('result' in r && r.result
        ? { viewport: r.result.viewport, elements: r.result.elements, tokens: r.result.tokens.length, surfaces: r.result.surfaces.length, notes: r.result.notes }
        : { error: 'error' in r ? r.error : 'unknown' }),
    })),
    notes: [
      'areaPct of iframe surfaces is relative to that iframe, not the window.',
      'Surfaces are opaque (alpha ≥ 0.95) elements covering ≥ 2% of their frame; "token" is the custom property with the same computed colour, when one exists.',
    ],
  };

  try {
    const dir = path.join(stateDir(), 'inspect');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${ctx.id}-${takenAt.replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, `${JSON.stringify(full, null, 2)}\n`, { mode: 0o600 });
    report.file = file;
    ctx.log.info(`inspect: ${report.tokens.length} tokens, ${report.surfaces.length} surfaces in ${ok}/${frames.length} frame(s) → ${file}`);
  } catch (err) {
    ctx.log.warn('inspect: could not write the report', err);
  }
  return report;
}

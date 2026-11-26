// Vitrine brand generator: computes geometry and writes the SVGs into assets/brand.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = process.argv[2] ?? new URL('../assets/brand', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- palette
export const C = {
  ink950: '#07081A',
  ink900: '#0D0F27',
  ink800: '#171A3D',
  ink700: '#23285A',
  lagoon: '#3FE0C9',
  peri: '#8C9BFF',
  orchid: '#D57CF5',
  lagoonDeep: '#0E9E8B',
  periDeep: '#5563E0',
  orchidDeep: '#A23FD0',
  frost: '#F3F5FF',
  mist: '#EEF1FA',
  slate: '#575D82',
  inkText: '#14162E',
};

// ---------------------------------------------------------------- helpers
const fmt = (v) => {
  const s = (Math.round(v * 100) / 100).toString();
  return s === '-0' ? '0' : s;
};
const pt = ([x, y]) => `${fmt(x)} ${fmt(y)}`;
const poly = (pts) => 'M' + pts.map(pt).join('L') + 'Z';

function squircle(cx, cy, r, e = 5, N = 160) {
  const pts = [];
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    pts.push([cx + r * Math.sign(c) * Math.abs(c) ** (2 / e), cy + r * Math.sign(s) * Math.abs(s) ** (2 / e)]);
  }
  return poly(pts);
}

function toward(p, q, dist) {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const l = Math.hypot(dx, dy);
  const k = Math.min(dist, l / 2.01) / l;
  return [p[0] + dx * k, p[1] + dy * k];
}

function roundedPoly(pts, r) {
  const n = pts.length;
  let d = '';
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const cur = pts[i];
    const next = pts[(i + 1) % n];
    const ri = Array.isArray(r) ? r[i] : r;
    if (!ri) {
      d += (i ? 'L' : 'M') + pt(cur);
      continue;
    }
    const a = toward(cur, prev, ri);
    const b = toward(cur, next, ri);
    d += (i ? 'L' : 'M') + pt(a) + 'Q' + pt(cur) + ' ' + pt(b);
  }
  return d + 'Z';
}

const rect = (x, y, w, h) => `M${pt([x, y])}H${fmt(x + w)}V${fmt(y + h)}H${fmt(x)}Z`;
const P = (cx, cy, R, deg) => [cx + R * Math.cos((deg * Math.PI) / 180), cy - R * Math.sin((deg * Math.PI) / 180)];
const A = (R, large, sweep, p) => `A${fmt(R)} ${fmt(R)} 0 ${large} ${sweep} ${pt(p)}`;

/** Two leaning glass slabs that meet on a shared flat foot: the Vitrine "V". */
function vSlabs(cx, top, bottom, hw, D) {
  const bl = cx - hw / 2;
  const br = cx + hw / 2;
  const L = [[bl - D, top], [br - D, top], [br, bottom], [bl, bottom]];
  const R = [[bl + D, top], [br + D, top], [br, bottom], [bl, bottom]];
  const apexY = bottom - ((bottom - top) * hw) / (2 * D);
  const overlap = [[cx, apexY], [br, bottom], [bl, bottom]];
  const union = [[bl - D, top], [br - D, top], [cx, apexY], [bl + D, top], [br + D, top], [br, bottom], [bl, bottom]];
  return { L, R, overlap, union, apexY };
}

const svg = (w, h, body, extra = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(w)}" height="${fmt(h)}" viewBox="0 0 ${fmt(w)} ${fmt(h)}"${extra}>\n${body.trim()}\n</svg>\n`;

const write = (name, content) => {
  writeFileSync(join(OUT, name), content);
};

const auroraStops = (a = C.lagoon, b = C.peri, c = C.orchid, o = 1) =>
  `<stop offset="0" stop-color="${a}" stop-opacity="${o}"/><stop offset=".5" stop-color="${b}" stop-opacity="${o}"/><stop offset="1" stop-color="${c}" stop-opacity="${o}"/>`;

// ---------------------------------------------------------------- the mark (512 grid)
// Tile: superellipse 24..488. V: two slabs, left (lagoon) behind, right (orchid) in front.
const MARK = { cx: 256, top: 138, bottom: 384, hw: 96, D: 108 };

function markFull(id) {
  const T = squircle(256, 256, 232);
  const Td = squircle(256, 263, 232);
  const V = vSlabs(MARK.cx, MARK.top, MARK.bottom, MARK.hw, MARK.D);
  const L = roundedPoly(V.L, 12);
  const R = roundedPoly(V.R, 12);
  const O = roundedPoly(V.overlap, [6, 10, 10]);
  // A thin bright sliver along the inner (light-facing) edge of each slab: glass thickness.
  const edgeL = poly([V.L[0], [V.L[0][0] + 16, V.L[0][1]], [V.L[3][0] + 16, V.L[3][1]], V.L[3]]);
  const edgeR = poly([V.R[0], [V.R[0][0] + 14, V.R[0][1]], [V.R[3][0] + 14, V.R[3][1]], V.R[3]]);
  const defs = `
    <linearGradient id="${id}-tile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1D2152"/><stop offset=".55" stop-color="${C.ink900}"/><stop offset="1" stop-color="${C.ink950}"/>
    </linearGradient>
    <linearGradient id="${id}-depth" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#1A7C80"/><stop offset=".5" stop-color="#3B46B0"/><stop offset="1" stop-color="#8A3FB0"/>
    </linearGradient>
    <radialGradient id="${id}-g1" gradientUnits="userSpaceOnUse" cx="110" cy="450" r="320">
      <stop offset="0" stop-color="${C.lagoon}" stop-opacity=".36"/><stop offset="1" stop-color="${C.lagoon}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="${id}-g2" gradientUnits="userSpaceOnUse" cx="430" cy="60" r="320">
      <stop offset="0" stop-color="${C.orchid}" stop-opacity=".32"/><stop offset="1" stop-color="${C.orchid}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="${id}-rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset=".3" stop-color="#fff" stop-opacity=".08"/><stop offset=".8" stop-color="#fff" stop-opacity=".04"/><stop offset="1" stop-color="#fff" stop-opacity=".16"/>
    </linearGradient>
    <linearGradient id="${id}-l" gradientUnits="userSpaceOnUse" x1="${fmt(V.L[0][0])}" y1="${MARK.top}" x2="${fmt(V.L[2][0])}" y2="${MARK.bottom}">
      <stop offset="0" stop-color="${C.lagoon}"/><stop offset="1" stop-color="${C.peri}"/>
    </linearGradient>
    <linearGradient id="${id}-r" gradientUnits="userSpaceOnUse" x1="${fmt(V.R[1][0])}" y1="${MARK.top}" x2="${fmt(V.R[3][0])}" y2="${MARK.bottom}">
      <stop offset="0" stop-color="${C.orchid}"/><stop offset="1" stop-color="${C.peri}"/>
    </linearGradient>
    <linearGradient id="${id}-edge" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset=".45" stop-color="#fff" stop-opacity=".2"/><stop offset="1" stop-color="#fff" stop-opacity=".1"/>
    </linearGradient>
    <linearGradient id="${id}-o" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity=".05"/><stop offset="1" stop-color="#fff" stop-opacity=".6"/>
    </linearGradient>
    <linearGradient id="${id}-sliver" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>`;
  const body = `
    <path d="${Td}" fill="url(#${id}-depth)"/>
    <path d="${T}" fill="url(#${id}-tile)"/>
    <path d="${T}" fill="url(#${id}-g1)"/>
    <path d="${T}" fill="url(#${id}-g2)"/>
    <path d="${T}" fill="none" stroke="url(#${id}-rim)" stroke-width="3"/>
    <path d="${L}" fill="url(#${id}-l)"/>
    <path d="${edgeL}" fill="url(#${id}-sliver)" opacity=".55"/>
    <path d="${R}" fill="url(#${id}-r)" fill-opacity=".78"/>
    <path d="${edgeR}" fill="url(#${id}-sliver)" opacity=".5"/>
    <path d="${O}" fill="url(#${id}-o)"/>
    <path d="${L}" fill="none" stroke="url(#${id}-edge)" stroke-width="3"/>
    <path d="${R}" fill="none" stroke="url(#${id}-edge)" stroke-width="3"/>`;
  return { defs, body };
}

// ---------------------------------------------------------------- small mark (32 grid)
function markSmall(id) {
  const T = squircle(16, 16, 15.3, 4.6, 96);
  const V = vSlabs(16, 7.4, 24.4, 8.2, 7.0);
  const defs = `
    <linearGradient id="${id}-tile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#20255A"/><stop offset="1" stop-color="${C.ink950}"/>
    </linearGradient>
    <radialGradient id="${id}-g1" gradientUnits="userSpaceOnUse" cx="5" cy="29" r="20">
      <stop offset="0" stop-color="${C.lagoon}" stop-opacity=".3"/><stop offset="1" stop-color="${C.lagoon}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="${id}-l" gradientUnits="userSpaceOnUse" x1="0" y1="7" x2="0" y2="25">
      <stop offset="0" stop-color="${C.lagoon}"/><stop offset="1" stop-color="#7FB8F2"/>
    </linearGradient>
    <linearGradient id="${id}-r" gradientUnits="userSpaceOnUse" x1="0" y1="7" x2="0" y2="25">
      <stop offset="0" stop-color="${C.orchid}"/><stop offset="1" stop-color="${C.peri}"/>
    </linearGradient>`;
  const body = `
    <path d="${T}" fill="url(#${id}-tile)"/>
    <path d="${T}" fill="url(#${id}-g1)"/>
    <path d="${poly(V.L)}" fill="url(#${id}-l)"/>
    <path d="${poly(V.R)}" fill="url(#${id}-r)" fill-opacity=".9"/>
    <path d="${poly(V.overlap)}" fill="#fff" fill-opacity=".38"/>`;
  return { defs, body };
}

// ---------------------------------------------------------------- monochrome knock-out glyph
function knockout(size, tileR, e, v) {
  const c = size / 2;
  const T = squircle(c, c, tileR, e, 96);
  const V = vSlabs(c, v.top, v.bottom, v.hw, v.D);
  return { d: T + roundedPoly(V.union, v.r ?? 0), V };
}

// ---------------------------------------------------------------- wordmark
// Units: x-height 100, baseline y = 0, stem 18. Geometric monoline, square terminals.
function wordmark() {
  const S = 18;
  const XH = 100;
  const OS = 1.5;
  const body = [];
  const dots = [];
  let x = 0;
  const track = 2;
  const glyph = (lsb, adv, rsb, draw) => {
    x += lsb;
    draw(x);
    x += adv + rsb + track;
  };
  const v = (x0) => {
    const hw = 19.6;
    const D = 36;
    body.push(poly(vSlabs(x0 + D + hw / 2, -XH, 0, hw, D).union));
  };
  const i = (x0) => {
    body.push(rect(x0, -XH, S, XH));
    dots.push(roundedPoly([[x0 - 1, -133], [x0 + S + 1, -133], [x0 + S + 1, -113], [x0 - 1, -113]], 3.5));
  };
  const t = (x0) => {
    body.push(rect(x0 + 19, -126, S, 126));
    body.push(rect(x0, -XH, 56, 16));
  };
  const r = (x0) => {
    body.push(rect(x0, -XH, S, XH));
    const R = 40;
    const cx = x0 + R;
    const cy = -XH - OS + R;
    const ri = R - S;
    body.push(`M${pt([x0, cy])}${A(R, 0, 1, [cx, cy - R])}L${pt([cx + 8, cy - R])}L${pt([cx + 8, cy - ri])}L${pt([cx, cy - ri])}${A(ri, 0, 0, [x0 + S, cy])}Z`);
  };
  const n = (x0) => {
    body.push(rect(x0, -XH, S, XH));
    const R = 44;
    const cx = x0 + R;
    const cy = -XH - OS + R;
    const ri = R - S;
    body.push(`M${pt([x0, 0])}L${pt([x0, cy])}${A(R, 0, 1, [cx + R, cy])}L${pt([cx + R, 0])}L${pt([cx + ri, 0])}L${pt([cx + ri, cy])}${A(ri, 0, 0, [cx - ri, cy])}L${pt([cx - ri, 0])}Z`);
  };
  const e = (x0) => {
    const R = 51.5;
    const ri = R - S;
    const cx = x0 + R;
    const cy = -50;
    const half = 8;
    const t0 = -(Math.asin(half / R) * 180) / Math.PI;
    const term = 318;
    body.push(`M${pt(P(cx, cy, R, term))}${A(R, 1, 1, P(cx, cy, R, t0))}L${pt(P(cx, cy, ri, t0))}${A(ri, 1, 0, P(cx, cy, ri, term))}Z`);
    const xr = cx + Math.sqrt(R * R - half * half);
    body.push(rect(cx - ri - 1, cy - half, xr - (cx - ri - 1), half * 2));
  };
  glyph(3, 91.6, 3, v);
  glyph(13, 18, 13, i);
  glyph(3, 56, 3, t);
  glyph(13, 48, 4, r);
  glyph(13, 18, 13, i);
  glyph(13, 88, 13, n);
  glyph(9, 103, 9, e);
  return { body: body.join(''), dots, width: x - track, top: -133, bottom: OS };
}

const WM = wordmark();

// ---------------------------------------------------------------- lockup
function lockup({ id, H, text, dots }) {
  const m = markFull(id);
  const k = H / 464; // tile is 464 units
  const s = (H * 0.46) / 100;
  const gap = H * 0.3;
  const wx = H + gap;
  const baseline = H / 2 + (100 * s) / 2 + H * 0.02;
  const body = `
  <g transform="translate(${fmt(-24 * k)} ${fmt(-24 * k)}) scale(${fmt(k * 10000) / 10000})">${m.body}
  </g>
  <g transform="translate(${fmt(wx)} ${fmt(baseline)}) scale(${fmt(s * 10000) / 10000})">
    <path d="${WM.body}" ${text}/>
    <path d="${WM.dots[0]}" fill="${dots[0]}"/>
    <path d="${WM.dots[1]}" fill="${dots[1]}"/>
  </g>`;
  return { defs: m.defs, body, width: wx + WM.width * s, height: 470 * k };
}

// ---------------------------------------------------------------- write: icons
{
  const m = markFull('v');
  write('logo.svg', svg(512, 512, `<title>Vitrine</title>\n<defs>${m.defs}\n</defs>${m.body}`));
}
{
  const m = markSmall('vs');
  write('logo-small.svg', svg(32, 32, `<title>Vitrine</title>\n<defs>${m.defs}\n</defs>${m.body}`));
}
{
  const k = knockout(16, 7.7, 4.6, { top: 3.9, bottom: 12.3, hw: 3.7, D: 3.3, r: 0.25 });
  write('logo-symbolic.svg', svg(16, 16, `<title>Vitrine</title>\n<path d="${k.d}" fill="currentColor" fill-rule="evenodd"/>`));
}
{
  const k = knockout(22, 9.6, 4.6, { top: 5.9, bottom: 16.6, hw: 4.6, D: 4.1, r: 0.3 });
  write('tray.svg', svg(22, 22, `<title>Vitrine</title>\n<path d="${k.d}" fill="${C.frost}" fill-rule="evenodd"/>`));
  const dot = { cx: 18.5, cy: 3.5, r: 3.3, gap: 1.35 };
  write(
    'tray-unread.svg',
    svg(
      22,
      22,
      `<title>Vitrine (unread)</title>
<defs>
  <mask id="badge-gap" maskUnits="userSpaceOnUse" x="0" y="0" width="22" height="22">
    <rect width="22" height="22" fill="#fff"/>
    <circle cx="${dot.cx}" cy="${dot.cy}" r="${dot.r + dot.gap}" fill="#000"/>
  </mask>
</defs>
<path d="${k.d}" fill="${C.frost}" fill-rule="evenodd" mask="url(#badge-gap)"/>
<circle cx="${dot.cx}" cy="${dot.cy}" r="${dot.r}" fill="${C.orchid}"/>`,
    ),
  );
}

// ---------------------------------------------------------------- write: wordmark + lockups
{
  const pad = 2;
  const w = WM.width + pad * 2;
  const h = WM.bottom - WM.top + pad * 2;
  write(
    'wordmark.svg',
    svg(
      w,
      h,
      `<title>vitrine</title>
<style>
  .ink { fill: ${C.inkText}; }
  @media (prefers-color-scheme: dark) { .ink { fill: ${C.frost}; } }
</style>
<g transform="translate(${pad} ${fmt(pad - WM.top)})">
  <path class="ink" d="${WM.body}"/>
  <path d="${WM.dots[0]}" fill="${C.lagoonDeep}"/>
  <path d="${WM.dots[1]}" fill="${C.orchidDeep}"/>
</g>`,
    ),
  );
}
for (const [name, text, dots, style] of [
  ['lockup.svg', 'class="ink"', [C.lagoonDeep, C.orchidDeep], `<style>\n  .ink { fill: ${C.inkText}; }\n  @media (prefers-color-scheme: dark) { .ink { fill: ${C.frost}; } }\n</style>\n`],
  ['lockup-dark.svg', `fill="${C.frost}"`, [C.lagoon, C.orchid], ''],
  ['lockup-light.svg', `fill="${C.inkText}"`, [C.lagoonDeep, C.orchidDeep], ''],
]) {
  const l = lockup({ id: 'v', H: 128, text, dots });
  write(name, svg(l.width, l.height, `<title>Vitrine</title>\n${style}<defs>${l.defs}\n</defs>${l.body}`));
}

export { markFull, markSmall, lockup, WM, wordmark, squircle, roundedPoly, vSlabs, poly, rect, fmt, pt, svg, write, auroraStops };

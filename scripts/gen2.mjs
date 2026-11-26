// Vitrine brand generator, part 2: lab icon, offline illustration, banners, social preview.
import { C, markFull, WM, squircle, roundedPoly, poly, rect, fmt, pt, svg, write, auroraStops } from './gen.mjs';

// ---------------------------------------------------------------- lab icon
{
  const T = squircle(256, 256, 232);
  const Td = squircle(256, 263, 232);
  const pivot = [256, 374];
  const cw = 108;
  const top = -252;
  const bot = 26;
  const rr = 24;
  const x0 = -cw / 2;
  const x1 = cw / 2;
  const s1 = -176;
  const s2 = -100;
  const s3 = -22;
  const card = (ramp, angle) => {
    const topStripe = `M${x0} ${top + rr}A${rr} ${rr} 0 0 1 ${x0 + rr} ${top}H${x1 - rr}A${rr} ${rr} 0 0 1 ${x1} ${top + rr}V${s1}H${x0}Z`;
    const label = `M${x0} ${s3}H${x1}V${bot - rr}A${rr} ${rr} 0 0 1 ${x1 - rr} ${bot}H${x0 + rr}A${rr} ${rr} 0 0 1 ${x0} ${bot - rr}Z`;
    const outline = `M${x0} ${top + rr}A${rr} ${rr} 0 0 1 ${x0 + rr} ${top}H${x1 - rr}A${rr} ${rr} 0 0 1 ${x1} ${top + rr}V${bot - rr}A${rr} ${rr} 0 0 1 ${x1 - rr} ${bot}H${x0 + rr}A${rr} ${rr} 0 0 1 ${x0} ${bot - rr}Z`;
    return `
  <g transform="translate(${pivot[0]} ${pivot[1]}) rotate(${angle})">
    <path d="${outline}" fill="${C.ink950}" fill-opacity=".28" transform="translate(0 5)"/>
    <path d="${topStripe}" fill="${ramp[0]}"/>
    <path d="${rect(x0, s1, cw, s2 - s1)}" fill="${ramp[1]}"/>
    <path d="${rect(x0, s2, cw, s3 - s2)}" fill="${ramp[2]}"/>
    <path d="${label}" fill="${C.frost}"/>
    <path d="${outline}" fill="none" stroke="#fff" stroke-opacity=".45" stroke-width="3"/>
  </g>`;
  };
  const lagoon = ['#A9F5EA', C.lagoon, '#119C8A'];
  const peri = ['#CDD3FF', C.peri, '#5361DC'];
  const orchid = ['#F0C8FC', C.orchid, '#9A3CCB'];
  const body = `<title>Vitrine Theme Lab</title>
<defs>
  <linearGradient id="lab-tile" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#1D2152"/><stop offset=".55" stop-color="${C.ink900}"/><stop offset="1" stop-color="${C.ink950}"/>
  </linearGradient>
  <linearGradient id="lab-depth" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#1A7C80"/><stop offset=".5" stop-color="#3B46B0"/><stop offset="1" stop-color="#8A3FB0"/>
  </linearGradient>
  <radialGradient id="lab-g1" gradientUnits="userSpaceOnUse" cx="256" cy="380" r="300">
    <stop offset="0" stop-color="${C.peri}" stop-opacity=".34"/><stop offset="1" stop-color="${C.peri}" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="lab-rim" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset=".3" stop-color="#fff" stop-opacity=".08"/><stop offset=".8" stop-color="#fff" stop-opacity=".04"/><stop offset="1" stop-color="#fff" stop-opacity=".16"/>
  </linearGradient>
</defs>
<path d="${Td}" fill="url(#lab-depth)"/>
<path d="${T}" fill="url(#lab-tile)"/>
<path d="${T}" fill="url(#lab-g1)"/>
<path d="${T}" fill="none" stroke="url(#lab-rim)" stroke-width="3"/>
${card(lagoon, -26)}
${card(orchid, 26)}
${card(peri, 0)}
<circle cx="${pivot[0]}" cy="${pivot[1]}" r="13" fill="${C.ink900}"/>
<circle cx="${pivot[0]}" cy="${pivot[1]}" r="5" fill="${C.frost}"/>`;
  write('lab.svg', svg(512, 512, body));
}

// ---------------------------------------------------------------- offline illustration
{
  const accent = C.peri;
  const body = `<title>Offline</title>
<!-- floor -->
<ellipse cx="100" cy="147" rx="72" ry="5" fill="currentColor" opacity=".1"/>
<!-- plinth -->
<rect x="46" y="125" width="108" height="19" rx="5" fill="currentColor" opacity=".18"/>
<rect x="38" y="117" width="124" height="10" rx="5" fill="currentColor" opacity=".34"/>
<!-- the case -->
<rect x="51" y="32" width="98" height="85" rx="9" fill="currentColor" fill-opacity=".05" stroke="currentColor" stroke-opacity=".8" stroke-width="3"/>
<rect x="44" y="23" width="112" height="10" rx="5" fill="currentColor" opacity=".34"/>
<!-- a sleepy cloud, behind glass -->
<path class="accent" d="M78 103H121A13 13 0 0 0 124 77.4A19 19 0 0 0 88.4 71.6A16 16 0 0 0 78 103Z" fill="${accent}" fill-opacity=".22"/>
<path class="accent-line" d="M78 103H121A13 13 0 0 0 124 77.4A19 19 0 0 0 88.4 71.6A16 16 0 0 0 78 103Z" stroke="${accent}" stroke-width="3" stroke-linejoin="round" fill="none"/>
<path class="accent-line" d="M89 88q4 4 8 0M105 88q4 4 8 0M98.5 95.5q2.5 2 5 0" stroke="${accent}" stroke-width="2.5" stroke-linecap="round" fill="none"/>
<path class="accent-line" d="M123 55h7l-7 8h7M134 42h10l-10 11h10" stroke="${accent}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
<!-- reflections on the pane -->
<path d="M60 70L82 48M60 84L68 76" stroke="currentColor" stroke-opacity=".3" stroke-width="3" stroke-linecap="round" fill="none"/>`;
  write('offline.svg', svg(200, 160, body));
}

// ---------------------------------------------------------------- scenes (banner + social)
const THEMES = {
  dark: {
    bg: ['#15184A', '#0B0C24', C.ink950],
    glow: [0.34, 0.3, 0.22],
    ribbon: 0.78,
    tint: '#FFFFFF',
    tintO: 0.06,
    focusO: 0.1,
    rim: '#FFFFFF',
    rimO: 0.16,
    hair: null,
    content: C.frost,
    k: 1,
    text: C.frost,
    sub: '#AEB4D8',
    aurora: [C.lagoon, C.peri, C.orchid],
    textAurora: [C.lagoon, C.peri, C.orchid],
    shadowO: 0.5,
    shadow: '#000',
    lines: 0.1,
    dots: [C.lagoon, C.orchid],
    word: C.frost,
  },
  light: {
    bg: ['#FBFBFF', C.mist, '#E2E6F6'],
    glow: [0.36, 0.3, 0.26],
    ribbon: 0.62,
    tint: '#FFFFFF',
    tintO: 0.42,
    focusO: 0.6,
    rim: '#FFFFFF',
    rimO: 0.95,
    hair: C.inkText,
    content: C.inkText,
    k: 0.85,
    text: C.inkText,
    sub: C.slate,
    aurora: ['#2CCDB6', '#7E8DFA', '#C86CEB'],
    textAurora: [C.lagoonDeep, C.periDeep, C.orchidDeep],
    shadowO: 0.16,
    shadow: '#2A2F6A',
    lines: 0.12,
    dots: [C.lagoonDeep, C.orchidDeep],
    word: C.inkText,
  },
};

function wallpaper(id, W, H, t) {
  const f = (x, y) => `${fmt(x * W)} ${fmt(y * H)}`;
  const ribbonA = `M${f(0.3, 1.1)}C${f(0.46, 0.84)} ${f(0.6, 0.98)} ${f(0.76, 0.6)}S${f(0.93, 0.02)} ${f(1.06, 0.06)}L${f(1.06, 0.4)}C${f(0.96, 0.36)} ${f(0.9, 0.62)} ${f(0.81, 0.82)}S${f(0.56, 1.16)} ${f(0.44, 1.12)}Z`;
  const ribbonB = `M${f(0.48, -0.06)}C${f(0.6, 0.26)} ${f(0.72, 0.1)} ${f(0.84, 0.3)}S${f(0.99, 0.6)} ${f(1.06, 0.52)}L${f(1.06, 0.66)}C${f(0.97, 0.72)} ${f(0.9, 0.48)} ${f(0.81, 0.43)}S${f(0.6, 0.38)} ${f(0.44, -0.06)}Z`;
  let lines = '';
  for (let i = 0; i < 7; i++) {
    const o = i * 0.07;
    lines += `M${f(0.34, 1.02 - o)}C${f(0.5, 0.7 - o)} ${f(0.7, 0.95 - o)} ${f(0.86, 0.45 - o)}S${f(1.0, 0.2 - o)} ${f(1.04, 0.16 - o)}`;
  }
  const defs = `
  <linearGradient id="${id}-bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${t.bg[0]}"/><stop offset=".55" stop-color="${t.bg[1]}"/><stop offset="1" stop-color="${t.bg[2]}"/>
  </linearGradient>
  <radialGradient id="${id}-gl" gradientUnits="userSpaceOnUse" cx="${fmt(0.62 * W)}" cy="${fmt(1.05 * H)}" r="${fmt(0.42 * W)}">
    <stop offset="0" stop-color="${C.lagoon}" stop-opacity="${t.glow[0]}"/><stop offset="1" stop-color="${C.lagoon}" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="${id}-go" gradientUnits="userSpaceOnUse" cx="${fmt(0.98 * W)}" cy="${fmt(0 * H)}" r="${fmt(0.36 * W)}">
    <stop offset="0" stop-color="${C.orchid}" stop-opacity="${t.glow[1]}"/><stop offset="1" stop-color="${C.orchid}" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="${id}-gp" gradientUnits="userSpaceOnUse" cx="${fmt(0.18 * W)}" cy="${fmt(0.2 * H)}" r="${fmt(0.4 * W)}">
    <stop offset="0" stop-color="${C.peri}" stop-opacity="${t.glow[2]}"/><stop offset="1" stop-color="${C.peri}" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="${id}-ra" gradientUnits="userSpaceOnUse" x1="${fmt(0.35 * W)}" y1="${fmt(H)}" x2="${fmt(W)}" y2="0">
    <stop offset="0" stop-color="${t.aurora[0]}" stop-opacity="0"/><stop offset=".35" stop-color="${t.aurora[0]}"/><stop offset="1" stop-color="${t.aurora[1]}"/>
  </linearGradient>
  <linearGradient id="${id}-rb" gradientUnits="userSpaceOnUse" x1="${fmt(0.45 * W)}" y1="0" x2="${fmt(W)}" y2="${fmt(0.6 * H)}">
    <stop offset="0" stop-color="${t.aurora[1]}" stop-opacity="0"/><stop offset=".4" stop-color="${t.aurora[1]}"/><stop offset="1" stop-color="${t.aurora[2]}"/>
  </linearGradient>
  <radialGradient id="${id}-orb" cx=".35" cy=".3" r=".8">
    <stop offset="0" stop-color="#fff" stop-opacity=".9"/><stop offset=".35" stop-color="${t.aurora[1]}"/><stop offset="1" stop-color="${t.aurora[2]}"/>
  </radialGradient>
  <g id="${id}-wall">
    <rect width="${W}" height="${H}" fill="url(#${id}-bg)"/>
    <rect width="${W}" height="${H}" fill="url(#${id}-gp)"/>
    <rect width="${W}" height="${H}" fill="url(#${id}-gl)"/>
    <rect width="${W}" height="${H}" fill="url(#${id}-go)"/>
    <path d="${lines}" fill="none" stroke="${t.content}" stroke-opacity="${t.lines}" stroke-width="1.5"/>
    <path d="${ribbonA}" fill="url(#${id}-ra)" opacity="${t.ribbon}"/>
    <path d="${ribbonB}" fill="url(#${id}-rb)" opacity="${t.ribbon}"/>
    <circle cx="${fmt(0.865 * W)}" cy="${fmt(0.24 * H)}" r="${fmt(0.12 * H)}" fill="url(#${id}-orb)"/>
  </g>`;
  return defs;
}

// Stylised app content inside a column.
function content(kind, x, y, w, h, t, id) {
  const c = (o) => `fill="${t.content}" fill-opacity="${fmt(o * t.k * 100) / 100}"`;
  const hues = [t.aurora[0], t.aurora[1], t.aurora[2]];
  const pad = 16;
  let s = '';
  const bar = (bx, by, bw, bh, o) => `<rect x="${fmt(bx)}" y="${fmt(by)}" width="${fmt(bw)}" height="${fmt(bh)}" rx="${fmt(bh / 2)}" ${c(o)}/>`;
  if (kind === 'chat') {
    s += `<circle cx="${x + pad + 13}" cy="${y + pad + 13}" r="13" fill="url(#${id}-aur)"/>`;
    s += bar(x + pad + 36, y + pad + 4, w * 0.34, 8, 0.7);
    s += bar(x + pad + 36, y + pad + 17, w * 0.2, 6, 0.32);
    s += `<rect x="${x}" y="${y + pad + 40}" width="${w}" height="1" ${c(0.1)}/>`;
    const list = [['in', 0.62, 30], ['in', 0.42, 30], ['out', 0.56, 30], ['in', 0.74, 46], ['out', 0.38, 30], ['out', 0.66, 46], ['in', 0.5, 30], ['out', 0.6, 30]];
    let by = y + pad + 58;
    for (const [side, frac, bh] of list) {
      if (by + bh > y + h - pad - 48) break;
      const bw = (w - 2 * pad) * frac;
      const bx = side === 'in' ? x + pad : x + w - pad - bw;
      s +=
        side === 'in'
          ? `<rect x="${fmt(bx)}" y="${by}" width="${fmt(bw)}" height="${bh}" rx="14" ${c(0.12)}/>`
          : `<rect x="${fmt(bx)}" y="${by}" width="${fmt(bw)}" height="${bh}" rx="14" fill="url(#${id}-aur)" fill-opacity=".9"/>`;
      by += bh + 10;
    }
    s += `<rect x="${x + pad}" y="${y + h - pad - 34}" width="${w - 2 * pad - 44}" height="34" rx="17" ${c(0.07)}/>`;
    s += `<circle cx="${x + w - pad - 17}" cy="${y + h - pad - 17}" r="17" fill="url(#${id}-aur)"/>`;
  } else if (kind === 'mail') {
    s += `<rect x="${x + pad}" y="${y + pad}" width="${w - 2 * pad}" height="26" rx="13" ${c(0.08)}/>`;
    let ry = y + pad + 44;
    const widths = [[0.62, 0.86], [0.48, 0.72], [0.7, 0.8], [0.4, 0.66], [0.56, 0.9], [0.5, 0.7], [0.64, 0.78]];
    widths.forEach(([a, b], i) => {
      if (ry + 34 > y + h - pad) return;
      if (i === 1) s += `<rect x="${x + 7}" y="${ry - 7}" width="${w - 14}" height="44" rx="11" ${c(0.07)}/>`;
      s += `<circle cx="${x + pad + 11}" cy="${ry + 15}" r="11" fill="${hues[i % 3]}" fill-opacity=".75"/>`;
      const lx = x + pad + 30;
      const lw = w - 2 * pad - 30;
      s += bar(lx, ry + 5, lw * a, 7, 0.55);
      s += bar(lx, ry + 19, lw * b, 6, 0.22);
      ry += 50;
    });
  } else if (kind === 'cal') {
    s += bar(x + pad, y + pad + 2, w * 0.42, 9, 0.6);
    s += `<circle cx="${x + w - pad - 26}" cy="${y + pad + 6}" r="6" ${c(0.14)}/><circle cx="${x + w - pad - 6}" cy="${y + pad + 6}" r="6" ${c(0.14)}/>`;
    const cols = 7;
    const cell = (w - 2 * pad) / cols;
    for (let r = 0; r < 5; r++) {
      for (let k = 0; k < cols; k++) {
        const cx = x + pad + k * cell;
        const cy = y + pad + 30 + r * cell;
        const today = r === 1 && k === 3;
        s += today
          ? `<rect x="${fmt(cx + 2)}" y="${fmt(cy + 2)}" width="${fmt(cell - 4)}" height="${fmt(cell - 4)}" rx="${fmt((cell - 4) / 2)}" fill="url(#${id}-aur)"/>`
          : `<rect x="${fmt(cx + 2)}" y="${fmt(cy + 2)}" width="${fmt(cell - 4)}" height="${fmt(cell - 4)}" rx="6" ${c(0.06)}/>`;
        if ((r * 7 + k) % 5 === 2 && !today) s += `<circle cx="${fmt(cx + cell / 2)}" cy="${fmt(cy + cell - 7)}" r="2" fill="${hues[(r + k) % 3]}"/>`;
      }
    }
    let ey = y + pad + 30 + 5 * cell + 14;
    for (let i = 0; i < 4; i++) {
      if (ey + 30 > y + h - pad) break;
      s += `<rect x="${x + pad}" y="${fmt(ey)}" width="${w - 2 * pad}" height="30" rx="9" fill="${hues[i % 3]}" fill-opacity=".16"/>`;
      s += `<rect x="${x + pad}" y="${fmt(ey)}" width="4" height="30" rx="2" fill="${hues[i % 3]}"/>`;
      s += bar(x + pad + 14, ey + 11, (w - 2 * pad) * [0.5, 0.36, 0.6, 0.42][i], 7, 0.45);
      ey += 40;
    }
  } else if (kind === 'doc') {
    let ly = y + pad + 4;
    s += bar(x + pad, ly, w * 0.5, 11, 0.55);
    ly += 30;
    const ws = [0.86, 0.92, 0.7, 0, 0.9, 0.8, 0.88, 0.5, 0, 0.84, 0.9, 0.62, 0.78, 0.9, 0.7];
    for (const k of ws) {
      if (ly > y + h - pad - 8) break;
      if (k) s += bar(x + pad, ly, (w - 2 * pad) * k, 7, 0.22);
      ly += k ? 17 : 14;
    }
  }
  return s;
}

function scene({ id, W, H, t, cols, frost, rx, top, height, hero }) {
  let defs = wallpaper(id, W, H, t);
  defs += `
  <linearGradient id="${id}-aur" x1="0" y1="0" x2="1" y2="1">${auroraStops(t.aurora[0], t.aurora[1], t.aurora[2])}</linearGradient>
  <linearGradient id="${id}-ring" gradientUnits="objectBoundingBox" x1="0" y1="0" x2="1" y2="1">${auroraStops(t.aurora[0], t.aurora[1], t.aurora[2])}</linearGradient>
  <linearGradient id="${id}-sheen" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#fff" stop-opacity="${t === THEMES.dark ? 0.1 : 0.5}"/><stop offset=".25" stop-color="#fff" stop-opacity="0"/>
  </linearGradient>
  <filter id="${id}-frost" x="-5%" y="-5%" width="110%" height="110%" color-interpolation-filters="sRGB">
    <feGaussianBlur stdDeviation="${frost}"/>
  </filter>
  <filter id="${id}-shadow" x="-30%" y="-30%" width="160%" height="160%">
    <feGaussianBlur stdDeviation="16"/>
  </filter>
  <filter id="${id}-glow" x="-30%" y="-30%" width="160%" height="160%">
    <feGaussianBlur stdDeviation="9"/>
  </filter>`;
  let body = `<use href="#${id}-wall"/>`;
  cols.forEach((col, i) => {
    const { x, w } = col;
    const y = top;
    const h = height;
    const cid = `${id}-c${i}`;
    defs += `\n  <clipPath id="${cid}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/></clipPath>`;
    let g = '';
    g += `<rect x="${x}" y="${y + 12}" width="${w}" height="${h}" rx="${rx}" fill="${t.shadow}" opacity="${t.shadowO}" filter="url(#${id}-shadow)"/>`;
    if (col.focus) g += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="none" stroke="url(#${id}-ring)" stroke-width="8" opacity=".55" filter="url(#${id}-glow)"/>`;
    g += `<g clip-path="url(#${cid})">`;
    g += `<use href="#${id}-wall" filter="url(#${id}-frost)"/>`;
    g += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${t.tint}" fill-opacity="${col.focus ? t.focusO : t.tintO}"/>`;
    g += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#${id}-sheen)"/>`;
    g += col.kind === 'hero' ? hero(x, y, w, h) : content(col.kind, x, y, w, h, t, id);
    g += `</g>`;
    if (t.hair) g += `<rect x="${x - 0.5}" y="${y - 0.5}" width="${w + 1}" height="${h + 1}" rx="${rx + 0.5}" fill="none" stroke="${t.hair}" stroke-opacity=".1"/>`;
    g += col.focus
      ? `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="none" stroke="url(#${id}-ring)" stroke-width="2.5"/>`
      : `<rect x="${x + 0.5}" y="${y + 0.5}" width="${w - 1}" height="${h - 1}" rx="${rx - 0.5}" fill="none" stroke="${t.rim}" stroke-opacity="${t.rimO}"/>`;
    if (col.fade) {
      defs += `\n  <linearGradient id="${cid}-fade" gradientUnits="userSpaceOnUse" x1="${x - 40}" y1="0" x2="${x + w}" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff"/></linearGradient>
  <mask id="${cid}-m" maskUnits="userSpaceOnUse" x="${x - 60}" y="0" width="${w + 120}" height="${H}"><rect x="${x - 60}" y="0" width="${w + 120}" height="${H}" fill="url(#${cid}-fade)"/></mask>`;
      body += `\n<g mask="url(#${cid}-m)">${g}</g>`;
    } else body += `\n<g>${g}</g>`;
  });
  return { defs, body };
}

function lockupAt({ id, x, y, H, word, dots }) {
  const m = markFull(id);
  const k = H / 464;
  const s = (H * 0.46) / 100;
  const wx = H * 1.3;
  const baseline = H / 2 + (100 * s) / 2 + H * 0.02;
  const body = `
<g transform="translate(${fmt(x)} ${fmt(y)})">
  <g transform="translate(${fmt(-24 * k)} ${fmt(-24 * k)}) scale(${fmt(k * 10000) / 10000})">${m.body}
  </g>
  <g transform="translate(${fmt(wx)} ${fmt(baseline)}) scale(${fmt(s * 10000) / 10000})">
    <path d="${WM.body}" fill="${word}"/>
    <path d="${WM.dots[0]}" fill="${dots[0]}"/>
    <path d="${WM.dots[1]}" fill="${dots[1]}"/>
  </g>
</g>`;
  return { defs: m.defs, body, width: wx + WM.width * s };
}

const FONT = `font-family="Inter, 'Segoe UI', system-ui, sans-serif"`;

// ---------------------------------------------------------------- banners
for (const mode of ['dark', 'light']) {
  const t = THEMES[mode];
  const W = 1280;
  const H = 420;
  const id = 'b';
  const sc = scene({
    id,
    W,
    H,
    t,
    frost: 14,
    rx: 18,
    top: 40,
    height: 340,
    cols: [
      { x: 604, w: 148, kind: 'mail', fade: true },
      { x: 770, w: 266, kind: 'chat', focus: true },
      { x: 1054, w: 172, kind: 'cal' },
      { x: 1244, w: 200, kind: 'doc' },
    ],
  });
  const lk = lockupAt({ id: 'bm', x: 72, y: 112, H: 84, word: t.word, dots: t.dots });
  const body = `<title>Vitrine: web apps, behind glass</title>
<defs>${sc.defs}${lk.defs}
  <linearGradient id="b-text" gradientUnits="userSpaceOnUse" x1="290" y1="0" x2="585" y2="0">${auroraStops(...t.textAurora)}</linearGradient>
  <clipPath id="b-frame"><rect width="${W}" height="${H}" rx="24"/></clipPath>
</defs>
<g clip-path="url(#b-frame)">
${sc.body}
${lk.body}
<text x="72" y="262" ${FONT} font-size="38" font-weight="700" letter-spacing="-0.6" fill="${t.text}">Web apps, <tspan fill="url(#b-text)">behind glass.</tspan></text>
<text x="73" y="300" ${FONT} font-size="18" fill="${t.sub}">Frameless, translucent web apps for niri and Wayland,</text>
<text x="73" y="325" ${FONT} font-size="18" fill="${t.sub}">themed from your wallpaper.</text>
</g>`;
  write(`banner-${mode}.svg`, svg(W, H, body));
}

// ---------------------------------------------------------------- social preview
{
  const t = THEMES.dark;
  const W = 1280;
  const H = 640;
  const id = 's';
  const lkH = 96;
  const lkW = lkH * 1.3 + WM.width * ((lkH * 0.46) / 100);
  const heroX = 360;
  const heroW = 560;
  const hero = (x, y, w, h) => {
    const lk = lockupAt({ id: 'sm', x: x + (w - lkW) / 2, y: y + 70, H: lkH, word: t.word, dots: t.dots });
    heroDefs = lk.defs;
    const cx = x + w / 2;
    return `${lk.body}
<text x="${cx}" y="${y + 296}" text-anchor="middle" ${FONT} font-size="60" font-weight="700" letter-spacing="-1" fill="${t.text}">Web apps,</text>
<text x="${cx}" y="${y + 366}" text-anchor="middle" ${FONT} font-size="60" font-weight="700" letter-spacing="-1" fill="url(#s-text)">behind glass.</text>
<text x="${cx}" y="${y + 432}" text-anchor="middle" ${FONT} font-size="21" fill="${t.sub}">Frameless, translucent web apps for niri,</text>
<text x="${cx}" y="${y + 461}" text-anchor="middle" ${FONT} font-size="21" fill="${t.sub}">themed from your wallpaper.</text>`;
  };
  let heroDefs = '';
  const sc = scene({
    id,
    W,
    H,
    t,
    frost: 18,
    rx: 22,
    top: 56,
    height: 528,
    hero,
    cols: [
      { x: -96, w: 214, kind: 'doc' },
      { x: 138, w: 202, kind: 'mail' },
      { x: heroX, w: heroW, kind: 'hero', focus: true },
      { x: 940, w: 210, kind: 'chat' },
      { x: 1170, w: 220, kind: 'cal' },
    ],
  });
  const body = `<title>Vitrine: web apps, behind glass</title>
<defs>${sc.defs}${heroDefs}
  <linearGradient id="s-text" gradientUnits="userSpaceOnUse" x1="${heroX + 110}" y1="0" x2="${heroX + heroW - 110}" y2="0">${auroraStops(...t.textAurora)}</linearGradient>
</defs>
${sc.body}`;
  write('social-preview.svg', svg(W, H, body));
}

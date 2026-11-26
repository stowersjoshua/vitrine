#!/usr/bin/env node
// Compose docs/media/hero.png: real Vitrine window captures on a niri-style desktop.
//
//   node scripts/make-hero.mjs [captures-dir] [out.png]
//
// Honest by construction: the windows are unmodified PNG captures of Vitrine
// (`vitrine ctl <id> screenshot`, transparency included; see scripts/smoke-docker.sh `hero`).
// Only what the compositor would add is simulated here:
//   - a wallpaper in the brand palette (docs/brand.md: ink base, aurora lagoon → periwinkle
//     → orchid from bottom-left to top-right, glass slabs, a fine dot grid);
//   - niri's blur: the wallpaper, Gaussian-blurred and clipped to each window's rectangle
//     (what `blur { xray true }` shows through a transparent window);
//   - niri's layout: columns in a strip with 24 px gaps, 14 px rounded corners
//     (geometry-corner-radius + clip-to-geometry), a soft shadow, and a focus ring on the
//     focused column. The strip runs off the right edge, the way niri scrolls.
// The captures are drawn on top as they are; nothing is painted over or into them.
//
// Uses @resvg/resvg-js (dev dependency): one SVG with <image href="data:image/png;base64,…">,
// feGaussianBlur and clipPath.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pngSize } from './png-stats.mjs';

const { Resvg } = await import('@resvg/resvg-js');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const capturesDir = process.argv[2] ?? join(root, 'docs/media/captures');
const outFile = process.argv[3] ?? join(root, 'docs/media/hero.png');

const W = 1600;
const H = 900;
const GAP = 24; // niri `gaps`
const RADIUS = 14; // vitrine niri corner-radius
const RING = 3; // focus-ring width

const C = {
  ink950: '#07081A',
  ink900: '#0D0F27',
  ink700: '#1D2152',
  lagoon: '#3FE0C9',
  periwinkle: '#8C9BFF',
  orchid: '#D57CF5',
  frost: '#F3F5FF',
};

/** Columns, left to right. `x` is derived; the last one runs off the right edge. */
const columns = [
  { file: 'messages-470x852.png', focused: false },
  { file: 'mail-840x852.png', focused: true },
  { file: 'palette-520x852.png', focused: false },
];

let x = GAP;
const windows = columns.map((col, i) => {
  const png = readFileSync(join(capturesDir, col.file));
  const { width, height } = pngSize(png);
  const win = { ...col, i, x, y: Math.round((H - height) / 2), width, height, data: png.toString('base64') };
  x += width + GAP;
  return win;
});

const r = (n) => Math.round(n * 100) / 100;

/** The wallpaper, drawn oversized so the blur has real pixels to pull in at the canvas edges. */
const wallpaper = `
  <rect x="-200" y="-200" width="${W + 400}" height="${H + 400}" fill="url(#base)"/>
  <ellipse cx="${W * 0.12}" cy="${H * 0.95}" rx="${W * 0.5}" ry="${H * 0.75}" fill="url(#lagoon)"/>
  <ellipse cx="${W * 0.5}" cy="${H * 0.55}" rx="${W * 0.42}" ry="${H * 0.6}" fill="url(#periwinkle)"/>
  <ellipse cx="${W * 0.92}" cy="${H * 0.05}" rx="${W * 0.48}" ry="${H * 0.75}" fill="url(#orchid)"/>
  <ellipse cx="${W * 0.3}" cy="${H * 0.15}" rx="${W * 0.25}" ry="${H * 0.3}" fill="url(#periwinkle)" opacity="0.6"/>
  <ellipse cx="${W * 0.72}" cy="${H * 0.88}" rx="${W * 0.28}" ry="${H * 0.32}" fill="url(#lagoon)" opacity="0.55"/>
  <g transform="translate(${W * 0.27} ${H * 1.04}) skewX(-22)">
    <rect x="-140" y="-800" width="200" height="800" rx="18" fill="${C.lagoon}" fill-opacity="0.22" stroke="${C.frost}" stroke-opacity="0.3" stroke-width="2"/>
  </g>
  <g transform="translate(${W * 0.45} ${H * 1.04}) skewX(22)">
    <rect x="-60" y="-800" width="200" height="800" rx="18" fill="${C.orchid}" fill-opacity="0.24" stroke="${C.frost}" stroke-opacity="0.3" stroke-width="2"/>
  </g>
  <g transform="translate(${W * 0.82} ${H * 0.98}) skewX(-22)">
    <rect x="-100" y="-560" width="140" height="560" rx="14" fill="${C.periwinkle}" fill-opacity="0.22" stroke="${C.frost}" stroke-opacity="0.26" stroke-width="2"/>
  </g>
  <g transform="translate(${W * 0.93} ${H * 0.98}) skewX(22)">
    <rect x="-40" y="-560" width="140" height="560" rx="14" fill="${C.orchid}" fill-opacity="0.2" stroke="${C.frost}" stroke-opacity="0.26" stroke-width="2"/>
  </g>
  <path d="M -100 ${H * 0.34} C ${W * 0.25} ${H * 0.2}, ${W * 0.55} ${H * 0.52}, ${W + 100} ${H * 0.26}" fill="none" stroke="url(#streak)" stroke-width="3"/>
  <path d="M -100 ${H * 0.4} C ${W * 0.3} ${H * 0.27}, ${W * 0.6} ${H * 0.6}, ${W + 100} ${H * 0.33}" fill="none" stroke="url(#streak)" stroke-width="1.5" stroke-opacity="0.75"/>
  <rect x="-200" y="-200" width="${W + 400}" height="${H + 400}" fill="url(#dots)"/>
  <rect x="-200" y="-200" width="${W + 400}" height="${H + 400}" fill="url(#vignette)"/>`;

const defs = `
  <linearGradient id="base" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${C.ink700}"/>
    <stop offset="0.45" stop-color="${C.ink900}"/>
    <stop offset="1" stop-color="${C.ink950}"/>
  </linearGradient>
  <radialGradient id="lagoon"><stop offset="0" stop-color="${C.lagoon}" stop-opacity="0.85"/><stop offset="1" stop-color="${C.lagoon}" stop-opacity="0"/></radialGradient>
  <radialGradient id="periwinkle"><stop offset="0" stop-color="${C.periwinkle}" stop-opacity="0.75"/><stop offset="1" stop-color="${C.periwinkle}" stop-opacity="0"/></radialGradient>
  <radialGradient id="orchid"><stop offset="0" stop-color="${C.orchid}" stop-opacity="0.85"/><stop offset="1" stop-color="${C.orchid}" stop-opacity="0"/></radialGradient>
  <radialGradient id="vignette" cx="0.5" cy="0.45" r="0.75"><stop offset="0.6" stop-color="${C.ink950}" stop-opacity="0"/><stop offset="1" stop-color="${C.ink950}" stop-opacity="0.4"/></radialGradient>
  <linearGradient id="streak" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="${C.lagoon}" stop-opacity="0"/>
    <stop offset="0.3" stop-color="${C.lagoon}" stop-opacity="0.55"/>
    <stop offset="0.6" stop-color="${C.periwinkle}" stop-opacity="0.6"/>
    <stop offset="1" stop-color="${C.orchid}" stop-opacity="0"/>
  </linearGradient>
  <pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse">
    <circle cx="11" cy="11" r="1.1" fill="${C.frost}" fill-opacity="0.09"/>
  </pattern>
  <g id="wall">${wallpaper}</g>
  <filter id="niri-blur" filterUnits="userSpaceOnUse" x="-200" y="-200" width="${W + 400}" height="${H + 400}" color-interpolation-filters="sRGB">
    <feGaussianBlur stdDeviation="26"/>
    <feColorMatrix type="saturate" values="1.15"/>
  </filter>
  <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
    <feGaussianBlur stdDeviation="16"/>
  </filter>
  ${windows
    .map((w) => `<clipPath id="clip${w.i}"><rect x="${w.x}" y="${w.y}" width="${w.width}" height="${w.height}" rx="${RADIUS}"/></clipPath>`)
    .join('\n  ')}`;

const windowSvg = windows
  .map((w) => {
    const ring = w.focused
      ? `<rect x="${r(w.x - RING / 2 - 1)}" y="${r(w.y - RING / 2 - 1)}" width="${w.width + RING + 2}" height="${w.height + RING + 2}" rx="${RADIUS + RING / 2 + 1}" fill="none" stroke="${C.periwinkle}" stroke-opacity="0.9" stroke-width="${RING}"/>`
      : '';
    return `
  <g>
    <rect x="${w.x}" y="${w.y + 14}" width="${w.width}" height="${w.height}" rx="${RADIUS}" fill="#000" fill-opacity="${w.focused ? 0.5 : 0.38}" filter="url(#shadow)"/>
    <g clip-path="url(#clip${w.i})"><use href="#wall" filter="url(#niri-blur)"/></g>
    <image x="${w.x}" y="${w.y}" width="${w.width}" height="${w.height}" preserveAspectRatio="none" clip-path="url(#clip${w.i})" href="data:image/png;base64,${w.data}"/>
    <rect x="${w.x + 0.5}" y="${w.y + 0.5}" width="${w.width - 1}" height="${w.height - 1}" rx="${RADIUS - 0.5}" fill="none" stroke="${C.frost}" stroke-opacity="0.1"/>
    ${ring}
  </g>`;
  })
  .join('');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>${defs}
</defs>
<use href="#wall"/>${windowSvg}
</svg>`;

const png = new Resvg(svg, { fitTo: { mode: 'original' }, font: { loadSystemFonts: false } }).render().asPng();
writeFileSync(outFile, png);
console.log(`${relative(root, outFile)}: ${W}×${H}, ${(png.length / 1024).toFixed(0)} KB from ${windows.map((w) => w.file).join(', ')}`);

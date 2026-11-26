#!/usr/bin/env node
// Render the brand SVGs in assets/brand/ to the PNGs in assets/brand/png/.
//
//   npm run brand                      # everything
//   node scripts/render-brand.mjs icon # only outputs whose name contains "icon"
//
// The SVGs are the source of truth; the PNGs are committed so packaging, the tray and
// GitHub never need a rasteriser. Small icons (16–32 px) come from logo-small.svg, which is
// drawn for the pixel grid; everything larger comes from logo.svg.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const { Resvg } = await import('@resvg/resvg-js');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const brand = join(root, 'assets', 'brand');
const outDir = join(brand, 'png');

/** @type {{ src: string, out: string, width: number, text?: boolean }[]} */
const jobs = [
  ...[16, 24, 32].map((s) => ({ src: 'logo-small.svg', out: `icon-${s}.png`, width: s })),
  ...[48, 64, 96, 128, 256, 512].map((s) => ({ src: 'logo.svg', out: `icon-${s}.png`, width: s })),
  ...[22, 44].map((s) => ({ src: 'tray.svg', out: `tray-${s}.png`, width: s })),
  ...[22, 44].map((s) => ({ src: 'tray-unread.svg', out: `tray-unread-${s}.png`, width: s })),
  ...[128, 256].map((s) => ({ src: 'lab.svg', out: `lab-${s}.png`, width: s })),
  { src: 'social-preview.svg', out: 'social-preview.png', width: 1280, text: true },
  { src: 'banner-dark.svg', out: 'banner-dark.png', width: 1280, text: true },
];

// Text only appears in the banner and social preview. The SVGs ask for Inter first; the
// fallback chain ends in sans-serif, which we pin to DejaVu Sans so renders are repeatable.
const textFonts = {
  loadSystemFonts: true,
  defaultFontFamily: 'DejaVu Sans',
  sansSerifFamily: 'DejaVu Sans',
};

const filter = process.argv.slice(2);
const selected = filter.length ? jobs.filter((j) => filter.some((f) => j.out.includes(f))) : jobs;
if (!selected.length) {
  console.error(`No outputs match: ${filter.join(' ')}`);
  process.exit(1);
}

await mkdir(outDir, { recursive: true });
const sources = new Map();
const started = Date.now();

for (const job of selected) {
  if (!sources.has(job.src)) sources.set(job.src, await readFile(join(brand, job.src), 'utf8'));
  const resvg = new Resvg(sources.get(job.src), {
    fitTo: { mode: 'width', value: job.width },
    font: job.text ? textFonts : { loadSystemFonts: false },
    shapeRendering: 2, // geometricPrecision: anti-aliased edges
    textRendering: 1, // optimizeLegibility
    imageRendering: 0, // optimizeQuality
  });
  const png = resvg.render();
  const dest = join(outDir, job.out);
  await writeFile(dest, png.asPng());
  console.log(`${relative(root, dest).padEnd(40)} ${png.width}×${png.height}  ← ${job.src}`);
}

console.log(`Rendered ${selected.length} PNG(s) in ${Date.now() - started} ms.`);

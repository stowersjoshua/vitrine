#!/usr/bin/env node
// Post-build check for Vitrine's bundled local pages.
//
// Nothing is copied: the main process serves the pages straight from assets/ through the
// privileged vitrine: scheme (vitrine://lab/… → assets/lab/, vitrine://app/… → assets/pages/,
// vitrine://brand/… → assets/brand/). This script only makes sure every page exists and that
// every local file they reference (relative src/href, vitrine:// URLs) is present.
//
//   node scripts/copy-assets.mjs           # report problems, always exit 0
//   node scripts/copy-assets.mjs --strict  # exit 1 if anything is missing

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOSTS = { lab: 'assets/lab', app: 'assets/pages', brand: 'assets/brand' };
const PAGES = ['assets/lab/index.html', 'assets/pages/offline.html', 'assets/pages/about.html'];

const problems = [];
const seen = new Set();

function check(file, from) {
  if (seen.has(file)) return;
  seen.add(file);
  if (!existsSync(file)) {
    problems.push(`missing ${relative(root, file)}${from ? ` (referenced by ${relative(root, from)})` : ''}`);
    return;
  }
  if (!/\.(html|css|js)$/.test(file)) return;
  const text = readFileSync(file, 'utf8');
  for (const [, host, path] of text.matchAll(/vitrine:\/\/(lab|app|brand)\/([\w.-]+(?:\/[\w.-]+)*\.\w+)/g)) {
    check(join(root, HOSTS[host], path), file);
  }
  if (file.endsWith('.html')) {
    for (const [, ref] of text.matchAll(/\s(?:src|href)="(?!vitrine:|[a-z]+:|\/\/|#)([^"?#]+)/g)) {
      check(resolve(dirname(file), ref), file);
    }
  }
}

for (const page of PAGES) check(join(root, page));

if (problems.length) {
  for (const p of problems) console.warn(`copy-assets: ${p}`);
  if (process.argv.includes('--strict')) process.exit(1);
} else {
  console.log(`copy-assets: ${PAGES.length} pages and ${seen.size - PAGES.length} referenced files present (served from assets/, nothing to copy)`);
}

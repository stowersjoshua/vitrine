#!/usr/bin/env node
// Vitrine CLI launcher. Kept tiny: `vitrine focus <id>` runs on every keybind press.
'use strict';

const path = require('node:path');

let cli;
try {
  cli = require(path.join(__dirname, '..', 'dist', 'cli', 'index.js'));
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND' && String(err.message).includes(path.join('dist', 'cli', 'index.js'))) {
    process.stderr.write('vitrine: the CLI is not built yet; run `npm run build` in ' + path.resolve(__dirname, '..') + '\n');
    process.exitCode = 1;
    return;
  }
  throw err;
}

cli.main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = typeof code === 'number' && code >= 0 ? code : 1;
  },
  (err) => {
    process.stderr.write(`vitrine: ${err && err.stack ? err.stack : err}\n`);
    process.exitCode = 1;
  },
);

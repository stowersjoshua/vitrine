#!/usr/bin/env node
// Alpha and colour statistics for a PNG (8-bit RGB or RGBA, non-interlaced: what Electron's
// capturePage().toPNG() writes). Used by scripts/smoke-docker.sh to prove a capture really is
// translucent, and by scripts/make-hero.mjs to read sizes. No dependencies.
//
//   node scripts/png-stats.mjs file.png [--region x,y,w,h]...
//
// Prints JSON: size, colour type, alpha min/max/mean, the share of pixels with alpha < 255
// and alpha = 0, the mean un-premultiplied colour, and the same for each --region.

import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

/** Decode an 8-bit RGB/RGBA PNG to { width, height, channels, data } (straight alpha). */
export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const depth = body[8];
      colorType = body[9];
      if (depth !== 8 || (colorType !== 6 && colorType !== 2) || body[12] !== 0) {
        throw new Error(`unsupported PNG (depth ${depth}, colour type ${colorType}, interlace ${body[12]})`);
      }
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const data = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = data.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? data.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? out[i - channels] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= channels ? prev[i - channels] : 0;
      let v = src[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[i] = v & 0xff;
    }
  }
  return { width, height, channels, data };
}

export function pngSize(buf) {
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

export function stats(img, region) {
  const { width, height, channels, data } = img;
  const [x0, y0, w, h] = region ?? [0, 0, width, height];
  let n = 0;
  let amin = 255;
  let amax = 0;
  let asum = 0;
  let translucent = 0;
  let clear = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let wsum = 0;
  for (let y = Math.max(0, y0); y < Math.min(height, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(width, x0 + w); x++) {
      const i = (y * width + x) * channels;
      const a = channels === 4 ? data[i + 3] : 255;
      n++;
      amin = Math.min(amin, a);
      amax = Math.max(amax, a);
      asum += a;
      if (a < 255) translucent++;
      if (a === 0) clear++;
      r += data[i] * a;
      g += data[i + 1] * a;
      b += data[i + 2] * a;
      wsum += a;
    }
  }
  const hex = (v) => Math.round(v).toString(16).padStart(2, '0');
  return {
    pixels: n,
    alpha: { min: amin, max: amax, mean: n ? Math.round((asum / n) * 10) / 10 : 0 },
    translucentShare: n ? Math.round((translucent / n) * 1000) / 1000 : 0,
    clearShare: n ? Math.round((clear / n) * 1000) / 1000 : 0,
    meanColor: wsum ? `#${hex(r / wsum)}${hex(g / wsum)}${hex(b / wsum)}` : null,
  };
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const argv = process.argv.slice(2);
  const file = argv.shift();
  if (!file) {
    process.stderr.write('usage: png-stats.mjs file.png [--region x,y,w,h]...\n');
    process.exit(2);
  }
  const regions = [];
  while (argv.length) {
    const flag = argv.shift();
    if (flag === '--region') regions.push(argv.shift().split(',').map(Number));
  }
  const img = decodePng(readFileSync(file));
  const out = { file, width: img.width, height: img.height, hasAlpha: img.channels === 4, ...stats(img) };
  if (regions.length) out.regions = regions.map((r) => ({ region: r, ...stats(img, r) }));
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}

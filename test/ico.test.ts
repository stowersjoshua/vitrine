import { describe, expect, it } from 'vitest';
import * as zlib from 'node:zlib';
import { decodeIcoBmp, encodePng, icoEntries, isIco, largestIcoPng } from '../src/core/ico';
import { sniffImage } from '../src/core/manifest';

/** An ICO with the given images (raw entry bytes) and directory sizes. */
function ico(entries: { w: number; h: number; bpp: number; data: Uint8Array }[]): Uint8Array {
  const header = 6 + entries.length * 16;
  const total = header + entries.reduce((n, e) => n + e.data.length, 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint16(2, 1, true);
  dv.setUint16(4, entries.length, true);
  let at = header;
  entries.forEach((e, i) => {
    const d = 6 + i * 16;
    out[d] = e.w >= 256 ? 0 : e.w;
    out[d + 1] = e.h >= 256 ? 0 : e.h;
    dv.setUint16(d + 4, 1, true);
    dv.setUint16(d + 6, e.bpp, true);
    dv.setUint32(d + 8, e.data.length, true);
    dv.setUint32(d + 12, at, true);
    out.set(e.data, at);
    at += e.data.length;
  });
  return out;
}

/** A 32 bpp BMP entry, bottom-up BGRA, with an all-opaque AND mask. */
function bmp32(w: number, h: number, pixel: (x: number, y: number) => [number, number, number, number]): Uint8Array {
  const row = w * 4;
  const mask = Math.ceil(w / 32) * 4;
  const out = new Uint8Array(40 + row * h + mask * h);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 40, true);
  dv.setInt32(4, w, true);
  dv.setInt32(8, h * 2, true);
  dv.setUint16(12, 1, true);
  dv.setUint16(14, 32, true);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = pixel(x, y);
      const o = 40 + (h - 1 - y) * row + x * 4;
      out.set([b, g, r, a], o);
    }
  }
  return out;
}

/** A 4 bpp paletted BMP entry with an AND mask making the left column transparent. */
function bmp4(w: number, h: number): Uint8Array {
  const palette = 16 * 4;
  const row = Math.ceil((w * 4) / 32) * 4;
  const mask = Math.ceil(w / 32) * 4;
  const out = new Uint8Array(40 + palette + row * h + mask * h);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 40, true);
  dv.setInt32(4, w, true);
  dv.setInt32(8, h * 2, true);
  dv.setUint16(14, 4, true);
  out.set([0, 0, 255, 0], 40 + 1 * 4); // index 1 = red (BGR0)
  const xor = 40 + palette;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x += 2) out[xor + y * row + x / 2] = 0x11; // every pixel index 1
  const and = xor + row * h;
  for (let y = 0; y < h; y++) out[and + y * mask] = 0x80; // x = 0 transparent
  return out;
}

/** Decode our own PNG output back to RGBA (8-bit RGBA, filter 0 only). */
function decodePng(png: Uint8Array): { w: number; h: number; rgba: Uint8Array } {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const w = dv.getUint32(16);
  const h = dv.getUint32(20);
  let at = 8;
  const idat: Uint8Array[] = [];
  while (at < png.length) {
    const len = dv.getUint32(at);
    const type = new TextDecoder().decode(png.subarray(at + 4, at + 8));
    if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) rgba.set(raw.subarray(y * (1 + w * 4) + 1, (y + 1) * (1 + w * 4)), y * w * 4);
  return { w, h, rgba };
}

describe('ICO', () => {
  it('recognises ICO directories and nothing else', () => {
    const file = ico([{ w: 16, h: 16, bpp: 32, data: bmp32(16, 16, () => [1, 2, 3, 255]) }]);
    expect(isIco(file)).toBe(true);
    expect(icoEntries(file)).toEqual([{ width: 16, height: 16, bitCount: 32, offset: 22, size: 40 + 16 * 16 * 4 + 4 * 16 }]);
    expect(isIco(new TextEncoder().encode('<!doctype html><html>…</html>'))).toBe(false);
    expect(largestIcoPng(new Uint8Array(10))).toBeUndefined();
  });

  it('returns an embedded PNG entry as it is, preferring the largest entry', () => {
    const png = encodePng(new Uint8Array(256 * 256 * 4).fill(200), 256, 256);
    const file = ico([
      { w: 16, h: 16, bpp: 32, data: bmp32(16, 16, () => [0, 0, 0, 255]) },
      { w: 256, h: 256, bpp: 32, data: png },
    ]);
    const r = largestIcoPng(file)!;
    expect(r).toMatchObject({ width: 256, height: 256 });
    expect(Buffer.from(r.png)).toEqual(Buffer.from(png));
    expect(sniffImage(r.png)).toEqual({ kind: 'png', width: 256, height: 256 });
  });

  it('converts a 32 bpp BMP entry, top row first, keeping its alpha', () => {
    const file = ico([{ w: 2, h: 2, bpp: 32, data: bmp32(2, 2, (x, y) => [x * 100, y * 100, 7, x === 1 && y === 1 ? 0 : 255]) }]);
    const r = largestIcoPng(file)!;
    expect(sniffImage(r.png)).toEqual({ kind: 'png', width: 2, height: 2 });
    const { rgba } = decodePng(r.png);
    expect([...rgba]).toEqual([0, 0, 7, 255, 100, 0, 7, 255, 0, 100, 7, 255, 100, 100, 7, 0]);
  });

  it('converts a paletted entry and takes transparency from the AND mask', () => {
    const file = ico([{ w: 4, h: 2, bpp: 4, data: bmp4(4, 2) }]);
    const bmp = decodeIcoBmp(file, icoEntries(file)[0]!)!;
    expect(bmp).toMatchObject({ width: 4, height: 2 });
    expect([...bmp.rgba.subarray(0, 8)]).toEqual([255, 0, 0, 0, 255, 0, 0, 255]); // x=0 transparent, x=1 opaque red
  });

  it('skips entries that point outside the file or are malformed', () => {
    const file = ico([{ w: 32, h: 32, bpp: 32, data: new Uint8Array(12) }]);
    expect(largestIcoPng(file)).toBeUndefined();
    const cut = ico([{ w: 16, h: 16, bpp: 32, data: bmp32(16, 16, () => [0, 0, 0, 255]) }]).subarray(0, 40);
    expect(icoEntries(cut)).toEqual([]);
  });
});

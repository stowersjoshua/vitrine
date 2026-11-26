/**
 * Windows ICO files (favicon.ico) → PNG, so a site whose only public icon is a favicon.ico
 * (Teams, many sign-in-walled apps) still gets its own launcher, tray and window icon.
 *
 * An ICO is a directory of images, each either a complete PNG (common for the 256 px entry
 * since Windows Vista) or a headerless BMP: BITMAPINFOHEADER, optional palette, bottom-up
 * XOR rows, then a 1-bit AND (transparency) mask. PNG entries are returned as they are;
 * BMP entries at 1, 4, 8, 24 and 32 bits per pixel are converted to an RGBA PNG.
 *
 * Node built-ins only (zlib).
 */
import * as zlib from 'node:zlib';

export interface IcoEntry {
  width: number;
  height: number;
  bitCount: number;
  offset: number;
  size: number;
}

export interface IcoImage {
  png: Uint8Array;
  width: number;
  height: number;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_SIDE = 1024;

function view(b: Uint8Array): DataView {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

function isPngAt(b: Uint8Array, at: number): boolean {
  return PNG_SIG.every((v, i) => b[at + i] === v);
}

/** Does this look like an ICO (type 1) directory? */
export function isIco(bytes: Uint8Array): boolean {
  if (bytes.length < 22) return false;
  const dv = view(bytes);
  const count = dv.getUint16(4, true);
  return dv.getUint16(0, true) === 0 && dv.getUint16(2, true) === 1 && count > 0 && 6 + count * 16 <= bytes.length;
}

/** The directory entries that point inside the file. */
export function icoEntries(bytes: Uint8Array): IcoEntry[] {
  if (!isIco(bytes)) return [];
  const dv = view(bytes);
  const out: IcoEntry[] = [];
  const count = dv.getUint16(4, true);
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16;
    const offset = dv.getUint32(at + 12, true);
    const size = dv.getUint32(at + 8, true);
    if (size === 0 || offset < 6 + count * 16 || offset + size > bytes.length) continue;
    out.push({
      width: bytes[at]! || 256,
      height: bytes[at + 1]! || 256,
      bitCount: dv.getUint16(at + 6, true),
      offset,
      size,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// PNG encoding
// ---------------------------------------------------------------------------------------

let crcTable: Uint32Array | undefined;

function crc32(chunks: readonly Uint8Array[]): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const b of chunks) for (let i = 0; i < b.length; i++) crc = crcTable[(crc ^ b[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = view(out);
  const t = new TextEncoder().encode(type);
  dv.setUint32(0, data.length);
  out.set(t, 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32([t, data]));
  return out;
}

/** Encode straight (non-premultiplied) RGBA pixels, top row first, as a PNG. */
export function encodePng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  if (rgba.length !== width * height * 4) throw new Error('encodePng: pixel buffer size does not match the dimensions');
  const ihdr = new Uint8Array(13);
  const dv = view(ihdr);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA, deflate, no filter method, no interlace
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (1 + width * 4) + 1);
  const idat = new Uint8Array(zlib.deflateSync(raw));
  const parts = [new Uint8Array(PNG_SIG), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// BMP entries
// ---------------------------------------------------------------------------------------

/** Decode a BMP-style ICO entry to RGBA (top row first), or undefined when unsupported. */
export function decodeIcoBmp(bytes: Uint8Array, entry: IcoEntry): { rgba: Uint8Array; width: number; height: number } | undefined {
  const b = bytes.subarray(entry.offset, entry.offset + entry.size);
  if (b.length < 40) return undefined;
  const dv = view(b);
  const headerSize = dv.getUint32(0, true);
  const width = dv.getInt32(4, true);
  const height = Math.abs(dv.getInt32(8, true)) / 2; // XOR + AND masks
  const bpp = dv.getUint16(14, true);
  const compression = dv.getUint32(16, true);
  if (headerSize < 40 || compression !== 0 || width <= 0 || height <= 0 || !Number.isInteger(height)) return undefined;
  if (width > MAX_SIDE || height > MAX_SIDE || ![1, 4, 8, 24, 32].includes(bpp)) return undefined;

  let at = headerSize;
  let palette: Uint8Array | undefined;
  if (bpp <= 8) {
    const colours = dv.getUint32(32, true) || 1 << bpp;
    palette = b.subarray(at, at + colours * 4);
    if (palette.length < colours * 4) return undefined;
    at += colours * 4;
  }
  const rowBytes = ((width * bpp + 31) >>> 5) * 4;
  const maskRowBytes = ((width + 31) >>> 5) * 4;
  const xorStart = at;
  const andStart = xorStart + rowBytes * height;
  if (andStart > b.length) return undefined;
  const hasMask = andStart + maskRowBytes * height <= b.length;

  const rgba = new Uint8Array(width * height * 4);
  let anyAlpha = false;
  for (let y = 0; y < height; y++) {
    const row = xorStart + (height - 1 - y) * rowBytes; // bottom-up
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let r: number, g: number, bl: number, a = 255;
      if (bpp === 32) {
        bl = b[row + x * 4]!;
        g = b[row + x * 4 + 1]!;
        r = b[row + x * 4 + 2]!;
        a = b[row + x * 4 + 3]!;
        if (a !== 0) anyAlpha = true;
      } else if (bpp === 24) {
        bl = b[row + x * 3]!;
        g = b[row + x * 3 + 1]!;
        r = b[row + x * 3 + 2]!;
      } else {
        const bitPos = x * bpp;
        const byte = b[row + (bitPos >>> 3)]!;
        const idx = (byte >>> (8 - bpp - (bitPos & 7))) & ((1 << bpp) - 1);
        bl = palette![idx * 4] ?? 0;
        g = palette![idx * 4 + 1] ?? 0;
        r = palette![idx * 4 + 2] ?? 0;
      }
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = bl;
      rgba[o + 3] = a;
    }
  }
  // Below 32 bpp (or a 32 bpp image with an all-zero alpha channel) the AND mask is the alpha.
  if (hasMask && (bpp !== 32 || !anyAlpha)) {
    for (let y = 0; y < height; y++) {
      const row = andStart + (height - 1 - y) * maskRowBytes;
      for (let x = 0; x < width; x++) {
        const transparent = (b[row + (x >>> 3)]! >>> (7 - (x & 7))) & 1;
        rgba[(y * width + x) * 4 + 3] = transparent ? 0 : 255;
      }
    }
  }
  return { rgba, width, height };
}

/**
 * The largest image in an ICO as a PNG: the entries are tried from the largest (and deepest
 * colour) down, and the first one that decodes wins. Undefined for anything else.
 */
export function largestIcoPng(bytes: Uint8Array): IcoImage | undefined {
  const entries = icoEntries(bytes).sort((a, b) => b.width * b.height - a.width * a.height || b.bitCount - a.bitCount);
  for (const e of entries) {
    if (isPngAt(bytes, e.offset)) {
      const png = bytes.slice(e.offset, e.offset + e.size);
      if (png.length < 24) continue;
      const dv = view(png);
      return { png, width: dv.getUint32(16), height: dv.getUint32(20) };
    }
    try {
      const bmp = decodeIcoBmp(bytes, e);
      if (bmp) return { png: encodePng(bmp.rgba, bmp.width, bmp.height), width: bmp.width, height: bmp.height };
    } catch {
      /* try the next entry */
    }
  }
  return undefined;
}

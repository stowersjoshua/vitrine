/**
 * Draw an unread badge into a raw icon bitmap, for the tray icon.
 *
 * Waybar (and most SNI hosts on niri) ignore `app.setBadgeCount` (LauncherEntry), so the
 * unread count has to be part of the tray icon itself (docs/research/niri-electron.md §13, §E).
 *
 * Pure: no Electron, no canvas. Works on a straight 4-bytes-per-pixel buffer, either RGBA or
 * BGRA (what Electron's `nativeImage.toBitmap()` returns on Linux), optionally with
 * premultiplied alpha (Skia's N32 premul, which is what `toBitmap()` produces).
 *
 * The badge sits in the top-right corner: an anti-aliased filled circle for a single digit,
 * stretching into a pill for wider labels ("12", "99+"), with the count drawn from a tiny
 * built-in 3×5 pixel font scaled to an integer factor so it stays crisp. A count of -1
 * ("unread, count unknown") draws a plain dot.
 */

export interface BadgeOptions {
  /** Badge fill colour, `#rgb` or `#rrggbb`. Default a legible red. */
  color?: string;
  /** Text colour. Default: white or near-black, whichever contrasts with `color`. */
  textColor?: string;
  /** The bitmap is BGRA (Electron/Skia on little-endian Linux) instead of RGBA. */
  bgra?: boolean;
  /** The bitmap uses premultiplied alpha (Electron's toBitmap/createFromBitmap do). */
  premultiplied?: boolean;
  /** Knock a thin transparent ring out of the icon around the badge, to separate the two. Default true. */
  gap?: boolean;
}

export const DEFAULT_BADGE_COLOR = '#e5484d';

/** 3×5 glyphs, one string per row, '#' = lit. */
const GLYPHS: Record<string, readonly string[]> = {
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '.##', '..#', '###'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '..#', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'],
  '+': ['...', '.#.', '###', '.#.', '...'],
};
const GLYPH_W = 3;
const GLYPH_H = 5;

/** The text drawn for a count: "" for the dot (-1) or nothing to show, "1"…"99", then "99+". */
export function badgeLabel(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '';
  const n = Math.floor(count);
  return n > 99 ? '99+' : String(n);
}

/** `#rgb` / `#rrggbb` → [r, g, b], or null. */
export function parseHexColor(color: string | undefined): [number, number, number] | null {
  if (!color) return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return null;
  let hex = m[1]!;
  if (hex.length === 3) hex = hex.replace(/./g, (c) => c + c);
  return [Number.parseInt(hex.slice(0, 2), 16), Number.parseInt(hex.slice(2, 4), 16), Number.parseInt(hex.slice(4, 6), 16)];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * Text colour for a badge background: white whenever it reaches 3:1 (WCAG AA for large/bold
 * text, and what badges conventionally use on reds and blues), else whichever contrasts more.
 */
function contrastText(bg: [number, number, number]): [number, number, number] {
  const L = relativeLuminance(bg);
  const vsWhite = 1.05 / (L + 0.05);
  const vsBlack = (L + 0.05) / 0.05;
  return vsWhite >= 3 || vsWhite >= vsBlack ? [255, 255, 255] : [17, 17, 17];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Badge geometry for an icon of `size` px (min of width and height). Exported for tests. */
export function badgeGeometry(
  width: number,
  height: number,
  count: number,
): { x0: number; y0: number; w: number; h: number; scale: number; label: string } {
  const size = Math.min(width, height);
  const label = count === -1 ? '' : badgeLabel(count);
  if (label === '') {
    const d = Math.max(3, Math.round(size * 0.42));
    return { x0: width - d, y0: 0, w: d, h: d, scale: 0, label };
  }
  const h = Math.max(7, Math.round(size * 0.6));
  const scale = Math.max(1, Math.floor((h - 2 * h * 0.2) / GLYPH_H));
  const textW = label.length * GLYPH_W * scale + (label.length - 1) * scale;
  const padX = Math.max(scale * 1.5, h * 0.22);
  const w = Math.min(width, Math.max(h, Math.ceil(textW + 2 * padX)));
  return { x0: width - w, y0: 0, w, h, scale, label };
}

/**
 * Return a copy of `bitmap` (width × height, 4 bytes per pixel) with an unread badge drawn
 * in the top-right corner. `count` > 0 draws the number ("99+" above 99), -1 draws a dot,
 * anything else returns an unchanged copy. The input is never modified.
 */
export function drawBadge(
  bitmap: Uint8Array,
  width: number,
  height: number,
  count: number,
  opts: BadgeOptions = {},
): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`drawBadge: invalid size ${width}x${height}`);
  }
  const bytes = width * height * 4;
  if (bitmap.length < bytes) {
    throw new RangeError(`drawBadge: bitmap has ${bitmap.length} bytes, expected ${bytes} for ${width}x${height}`);
  }
  const out = new Uint8Array(bitmap.subarray(0, bytes));
  if (!(count === -1 || (Number.isFinite(count) && count >= 1))) return out;

  const fill = parseHexColor(opts.color) ?? parseHexColor(DEFAULT_BADGE_COLOR)!;
  const text = parseHexColor(opts.textColor) ?? contrastText(fill);
  const [ri, gi, bi] = opts.bgra ? [2, 1, 0] : [0, 1, 2];
  const premul = opts.premultiplied === true;

  const g = badgeGeometry(width, height, count);
  const r = g.h / 2;
  // Capsule: a segment between the two cap centres, inflated by r. A circle when w === h.
  const cy = g.y0 + r;
  const cxA = g.x0 + r;
  const cxB = g.x0 + g.w - r;
  const ring = opts.gap === false ? 0 : Math.max(1, Math.round(g.h * 0.08));

  /** Signed distance from a pixel centre to the capsule edge (negative inside). */
  const sdf = (px: number, py: number): number => {
    const x = px + 0.5;
    const y = py + 0.5;
    const nx = x < cxA ? cxA : x > cxB ? cxB : x;
    return Math.hypot(x - nx, y - cy) - r;
  };

  /** Source-over composite of an opaque colour with coverage `a` onto pixel `i`. */
  const blend = (i: number, rgb: readonly [number, number, number], a: number): void => {
    if (a <= 0) return;
    const da = out[i + 3]! / 255;
    if (premul) {
      out[i + ri] = Math.round(rgb[0] * a + out[i + ri]! * (1 - a));
      out[i + gi] = Math.round(rgb[1] * a + out[i + gi]! * (1 - a));
      out[i + bi] = Math.round(rgb[2] * a + out[i + bi]! * (1 - a));
    } else {
      const oa = a + da * (1 - a);
      if (oa > 0) {
        out[i + ri] = Math.round((rgb[0] * a + out[i + ri]! * da * (1 - a)) / oa);
        out[i + gi] = Math.round((rgb[1] * a + out[i + gi]! * da * (1 - a)) / oa);
        out[i + bi] = Math.round((rgb[2] * a + out[i + bi]! * da * (1 - a)) / oa);
      }
    }
    out[i + 3] = Math.round((a + da * (1 - a)) * 255);
  };

  const yMax = Math.min(height, Math.ceil(g.y0 + g.h + ring + 1));
  const xMin = Math.max(0, Math.floor(g.x0 - ring - 1));
  for (let y = Math.max(0, Math.floor(g.y0 - ring - 1)); y < yMax; y++) {
    for (let x = xMin; x < width; x++) {
      const d = sdf(x, y);
      const i = (y * width + x) * 4;
      if (ring > 0) {
        // Knock out the icon under a slightly larger capsule, so a ring of transparency
        // separates badge and icon.
        const knock = clamp01(0.5 - (d - ring));
        if (knock > 0) {
          const keep = 1 - knock;
          out[i + 3] = Math.round(out[i + 3]! * keep);
          if (premul) {
            out[i + 0] = Math.round(out[i + 0]! * keep);
            out[i + 1] = Math.round(out[i + 1]! * keep);
            out[i + 2] = Math.round(out[i + 2]! * keep);
          }
        }
      }
      blend(i, fill, clamp01(0.5 - d));
    }
  }

  if (g.label !== '') {
    const s = g.scale;
    const textW = g.label.length * GLYPH_W * s + (g.label.length - 1) * s;
    const tx = Math.round(g.x0 + (g.w - textW) / 2);
    const ty = Math.round(g.y0 + (g.h - GLYPH_H * s) / 2);
    for (let c = 0; c < g.label.length; c++) {
      const glyph = GLYPHS[g.label[c]!];
      if (!glyph) continue;
      const gx = tx + c * (GLYPH_W + 1) * s;
      for (let row = 0; row < GLYPH_H; row++) {
        for (let col = 0; col < GLYPH_W; col++) {
          if (glyph[row]![col] !== '#') continue;
          for (let dy = 0; dy < s; dy++) {
            const y = ty + row * s + dy;
            if (y < 0 || y >= height) continue;
            for (let dx = 0; dx < s; dx++) {
              const x = gx + col * s + dx;
              if (x < 0 || x >= width) continue;
              blend((y * width + x) * 4, text, 1);
            }
          }
        }
      }
    }
  }
  return out;
}

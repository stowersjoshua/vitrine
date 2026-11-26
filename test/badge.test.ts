import { describe, expect, it } from 'vitest';
import { badgeGeometry, badgeLabel, drawBadge, parseHexColor } from '../src/core/badge';

const W = 44;
const H = 44;

function solid(w: number, h: number, rgba: [number, number, number, number]): Uint8Array {
  const buf = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) buf.set(rgba, i * 4);
  return buf;
}

function px(buf: Uint8Array, w: number, x: number, y: number): number[] {
  const i = (y * w + x) * 4;
  return Array.from(buf.subarray(i, i + 4));
}

describe('badgeLabel', () => {
  it.each([
    [1, '1'],
    [9, '9'],
    [42, '42'],
    [99, '99'],
    [100, '99+'],
    [12345, '99+'],
    [0, ''],
    [-1, ''],
    [Number.NaN, ''],
  ])('%s → %j', (n, label) => {
    expect(badgeLabel(n)).toBe(label);
  });
});

describe('parseHexColor', () => {
  it('parses #rgb and #rrggbb', () => {
    expect(parseHexColor('#fff')).toEqual([255, 255, 255]);
    expect(parseHexColor('#1A73e8')).toEqual([0x1a, 0x73, 0xe8]);
  });
  it('rejects anything else', () => {
    expect(parseHexColor('red')).toBeNull();
    expect(parseHexColor('#12345')).toBeNull();
    expect(parseHexColor(undefined)).toBeNull();
  });
});

describe('badgeGeometry', () => {
  it('is a circle in the top-right for one digit', () => {
    const g = badgeGeometry(W, H, 3);
    expect(g.w).toBe(g.h);
    expect(g.x0 + g.w).toBe(W);
    expect(g.y0).toBe(0);
    expect(g.scale).toBeGreaterThanOrEqual(2);
  });
  it('grows into a pill for wider labels but never exceeds the icon', () => {
    const one = badgeGeometry(W, H, 3);
    const two = badgeGeometry(W, H, 42);
    const many = badgeGeometry(W, H, 500);
    expect(two.w).toBeGreaterThan(one.w);
    expect(many.w).toBeLessThanOrEqual(W);
    expect(many.label).toBe('99+');
  });
  it('draws a smaller dot for -1', () => {
    const dot = badgeGeometry(W, H, -1);
    expect(dot.label).toBe('');
    expect(dot.w).toBeLessThan(badgeGeometry(W, H, 1).w);
  });
});

describe('drawBadge', () => {
  const icon = solid(W, H, [0, 128, 0, 255]);

  it('does not modify the input and returns a new buffer', () => {
    const before = icon.slice();
    const out = drawBadge(icon, W, H, 5);
    expect(out).not.toBe(icon);
    expect(icon).toEqual(before);
  });

  it.each([null as unknown as number, 0, -2, Number.NaN])('returns an unchanged copy for count %s', (count) => {
    const out = drawBadge(icon, W, H, count);
    expect(out).toEqual(icon);
    expect(out).not.toBe(icon);
  });

  it('fills the top-right with the badge colour and leaves the bottom-left alone', () => {
    const out = drawBadge(icon, W, H, 7, { color: '#ff0000' });
    const g = badgeGeometry(W, H, 7);
    // Just inside the circle's right edge, vertically centred: red, not text.
    expect(px(out, W, W - 3, Math.floor(g.h / 2))).toEqual([255, 0, 0, 255]);
    expect(px(out, W, 0, H - 1)).toEqual([0, 128, 0, 255]);
    expect(px(out, W, 2, 2)).toEqual([0, 128, 0, 255]);
  });

  it('draws the count in a contrasting colour', () => {
    const out = drawBadge(icon, W, H, 8, { color: '#ff0000' });
    const g = badgeGeometry(W, H, 8);
    // '8' has a lit top-left pixel; find white pixels inside the badge.
    let white = 0;
    for (let y = g.y0; y < g.y0 + g.h; y++) {
      for (let x = g.x0; x < g.x0 + g.w; x++) {
        const [r, gg, b] = px(out, W, x, y);
        if (r === 255 && gg === 255 && b === 255) white++;
      }
    }
    expect(white).toBeGreaterThan(10);
  });

  it('uses dark text on a light badge', () => {
    const out = drawBadge(icon, W, H, 8, { color: '#ffee00' });
    const g = badgeGeometry(W, H, 8);
    let dark = 0;
    for (let y = g.y0; y < g.y0 + g.h; y++) {
      for (let x = g.x0; x < g.x0 + g.w; x++) {
        const [r] = px(out, W, x, y);
        if (r === 17) dark++;
      }
    }
    expect(dark).toBeGreaterThan(10);
  });

  it('draws no text for the dot', () => {
    const out = drawBadge(icon, W, H, -1, { color: '#ff0000' });
    for (let i = 0; i < out.length; i += 4) {
      expect(out[i] === 255 && out[i + 1] === 255 && out[i + 2] === 255).toBe(false);
    }
    const g = badgeGeometry(W, H, -1);
    expect(px(out, W, W - Math.floor(g.w / 2), Math.floor(g.h / 2))).toEqual([255, 0, 0, 255]);
  });

  it('writes channels in BGRA order when asked', () => {
    const rgba = drawBadge(solid(W, H, [0, 0, 0, 0]), W, H, -1, { color: '#ff0000' });
    const bgra = drawBadge(solid(W, H, [0, 0, 0, 0]), W, H, -1, { color: '#ff0000', bgra: true });
    const g = badgeGeometry(W, H, -1);
    const x = W - Math.floor(g.w / 2);
    const y = Math.floor(g.h / 2);
    expect(px(rgba, W, x, y)).toEqual([255, 0, 0, 255]);
    expect(px(bgra, W, x, y)).toEqual([0, 0, 255, 255]);
  });

  it('anti-aliases the edge (partial alpha on a transparent icon)', () => {
    const out = drawBadge(solid(W, H, [0, 0, 0, 0]), W, H, 3, { gap: false });
    const alphas = new Set<number>();
    for (let i = 3; i < out.length; i += 4) alphas.add(out[i]!);
    const partial = [...alphas].filter((a) => a > 0 && a < 255);
    expect(partial.length).toBeGreaterThan(0);
  });

  it('keeps premultiplied output valid (colour ≤ alpha)', () => {
    const out = drawBadge(solid(W, H, [0, 0, 0, 0]), W, H, 3, { color: '#ffffff', premultiplied: true, bgra: true });
    for (let i = 0; i < out.length; i += 4) {
      expect(out[i]!).toBeLessThanOrEqual(out[i + 3]!);
      expect(out[i + 1]!).toBeLessThanOrEqual(out[i + 3]!);
      expect(out[i + 2]!).toBeLessThanOrEqual(out[i + 3]!);
    }
  });

  it('knocks a transparent gap into the icon around the badge', () => {
    const out = drawBadge(icon, W, H, 3, { color: '#ff0000' });
    const g = badgeGeometry(W, H, 3);
    // Just left of the circle, at its vertical centre: inside the ring, so the icon is cut out.
    const x = g.x0 - 1;
    const y = Math.floor(g.h / 2);
    expect(px(out, W, x, y)[3]).toBeLessThan(255);
    const noGap = drawBadge(icon, W, H, 3, { color: '#ff0000', gap: false });
    expect(px(noGap, W, x, y)).toEqual([0, 128, 0, 255]);
  });

  it('works on tiny icons', () => {
    const out = drawBadge(solid(16, 16, [10, 10, 10, 255]), 16, 16, 120);
    expect(out.length).toBe(16 * 16 * 4);
  });

  it('accepts a larger buffer but rejects a short one or a bad size', () => {
    expect(drawBadge(new Uint8Array(W * H * 4 + 8), W, H, 1).length).toBe(W * H * 4);
    expect(() => drawBadge(new Uint8Array(10), W, H, 1)).toThrow(RangeError);
    expect(() => drawBadge(icon, 0, H, 1)).toThrow(RangeError);
    expect(() => drawBadge(icon, 4.5, H, 1)).toThrow(RangeError);
  });
});

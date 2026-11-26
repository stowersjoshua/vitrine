import { describe, expect, it } from 'vitest';
import {
  bestContrast,
  composite,
  contrastRatio,
  cssColor,
  ensureContrast,
  formatAlpha,
  hueDistance,
  isColor,
  isDark,
  lstarFromY,
  maxInGamutChroma,
  mix,
  mixRgba,
  normalizeHex,
  oklabToRgb,
  oklchToHex,
  oklchToRgb,
  parseColor,
  parseHex,
  relativeLuminance,
  rgbToOklab,
  rgbToOklch,
  tonalRamp,
  toHex,
  toneColor,
  toneOf,
  toRgbaString,
  toRgbTriplet,
  withAlpha,
  withTone,
  yFromLstar,
} from '../src/core/color';

const close = (a: number, b: number, eps = 1e-3): boolean => Math.abs(a - b) <= eps;

describe('parseHex', () => {
  it('parses 3, 4, 6 and 8 digit forms, with or without #', () => {
    expect(parseHex('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseHex('#0f08')).toEqual({ r: 0, g: 255, b: 0, a: 136 / 255 });
    expect(parseHex('#1A2b3C')).toEqual({ r: 26, g: 43, b: 60, a: 1 });
    expect(parseHex('1a2b3c80')).toEqual({ r: 26, g: 43, b: 60, a: 128 / 255 });
  });
  it('rejects other lengths and non-hex characters', () => {
    expect(parseHex('#12')).toBeUndefined();
    expect(parseHex('#12345')).toBeUndefined();
    expect(parseHex('#ggg')).toBeUndefined();
    expect(parseHex('')).toBeUndefined();
  });
});

describe('parseColor', () => {
  it('parses hex and bare 6/8-digit hex', () => {
    expect(toHex(parseColor('#ABCDEF')!)).toBe('#abcdef');
    expect(toHex(parseColor('abcdef')!)).toBe('#abcdef');
    expect(parseColor('abc')).toBeUndefined();
  });
  it('parses rgb()/rgba() in comma and space syntax, with percentages and alpha', () => {
    expect(parseColor('rgb(255, 0, 128)')).toEqual({ r: 255, g: 0, b: 128, a: 1 });
    expect(parseColor('rgba(255,0,128,0.5)')).toEqual({ r: 255, g: 0, b: 128, a: 0.5 });
    expect(parseColor('rgb(255 0 128 / 50%)')).toEqual({ r: 255, g: 0, b: 128, a: 0.5 });
    expect(parseColor('rgb(100% 0% 50%)')).toEqual({ r: 255, g: 0, b: 127.5, a: 1 });
    expect(parseColor('RGB(1 2 3)')).toEqual({ r: 1, g: 2, b: 3, a: 1 });
    expect(parseColor('rgb(300, -5, 0)')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
  });
  it('parses hsl()/hsla() with angle units', () => {
    expect(toHex(parseColor('hsl(0 100% 50%)')!)).toBe('#ff0000');
    expect(toHex(parseColor('hsl(120, 100%, 25%)')!)).toBe('#008000');
    expect(toHex(parseColor('hsla(240deg, 100%, 50%, 0.3)')!)).toBe('#0000ff');
    expect(parseColor('hsla(240deg, 100%, 50%, 0.3)')!.a).toBeCloseTo(0.3);
    expect(toHex(parseColor('hsl(0.5turn 100% 50%)')!)).toBe('#00ffff');
    expect(toHex(parseColor('hsl(0 0% 100%)')!)).toBe('#ffffff');
  });
  it('parses oklch()', () => {
    expect(toHex(parseColor('oklch(0.62796 0.25768 29.234)')!)).toBe('#ff0000');
    expect(toHex(parseColor('oklch(100% 0 0)')!)).toBe('#ffffff');
    expect(parseColor('oklch(0.5 0.1 200 / 0.25)')!.a).toBeCloseTo(0.25);
  });
  it('knows black, white and transparent, and rejects the rest', () => {
    expect(parseColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(toHex(parseColor('White')!)).toBe('#ffffff');
    expect(parseColor('var(--x)')).toBeUndefined();
    expect(parseColor('rebeccapurple')).toBeUndefined();
    expect(parseColor('rgb(1, 2)')).toBeUndefined();
    expect(parseColor('rgb(a, b, c)')).toBeUndefined();
    expect(parseColor('')).toBeUndefined();
    expect(parseColor(42 as unknown as string)).toBeUndefined();
    expect(isColor('#123')).toBe(true);
    expect(isColor('nope')).toBe(false);
  });
});

describe('formatting', () => {
  it('formats hex in lower case, optionally with alpha', () => {
    expect(toHex({ r: 255.4, g: 0.4, b: 16 })).toBe('#ff0010');
    expect(toHex('#ABC')).toBe('#aabbcc');
    expect(toHex({ r: 0, g: 0, b: 0, a: 0.5 }, true)).toBe('#00000080');
    expect(normalizeHex('rgb(1,2,3)')).toBe('#010203');
    expect(normalizeHex('bogus')).toBeUndefined();
  });
  it('formats rgba() and alpha', () => {
    expect(toRgbaString('#ff8000', 0.5)).toBe('rgba(255, 128, 0, 0.5)');
    expect(withAlpha('#000', 0.12345)).toBe('rgba(0, 0, 0, 0.123)');
    expect(withAlpha('#000', 2)).toBe('rgba(0, 0, 0, 1)');
    expect(formatAlpha(0.5)).toBe('0.5');
    expect(formatAlpha(1)).toBe('1');
    expect(toRgbTriplet('#0a0b0c')).toBe('10, 11, 12');
  });
  it('cssColor picks hex, transparent or rgba', () => {
    expect(cssColor({ r: 1, g: 2, b: 3, a: 1 })).toBe('#010203');
    expect(cssColor({ r: 1, g: 2, b: 3, a: 0 })).toBe('transparent');
    expect(cssColor({ r: 1, g: 2, b: 3, a: 0.4 })).toBe('rgba(1, 2, 3, 0.4)');
  });
});

describe('OKLab / OKLCH', () => {
  it('matches reference values', () => {
    const w = rgbToOklab('#ffffff');
    expect(close(w.l, 1)).toBe(true);
    expect(close(w.a, 0)).toBe(true);
    expect(close(w.b, 0)).toBe(true);
    const r = rgbToOklab('#ff0000');
    expect(r.l).toBeCloseTo(0.628, 3);
    expect(r.a).toBeCloseTo(0.2249, 3);
    expect(r.b).toBeCloseTo(0.1258, 3);
    const lch = rgbToOklch('#ff0000');
    expect(lch.c).toBeCloseTo(0.2577, 3);
    expect(lch.h).toBeCloseTo(29.23, 1);
    expect(rgbToOklch('#808080').c).toBeLessThan(1e-4);
    expect(rgbToOklch('#808080').h).toBe(0);
  });
  it('round-trips sRGB through OKLab and OKLCH', () => {
    for (const hex of ['#000000', '#ffffff', '#8c9bff', '#3fe0c9', '#d57cf5', '#0d0f27', '#ff0000', '#00ff00', '#0000ff', '#7f7f7f', '#123456']) {
      expect(toHex(oklabToRgb(rgbToOklab(hex)))).toBe(hex);
      expect(oklchToHex(rgbToOklch(hex))).toBe(hex);
    }
  });
  it('maps out-of-gamut OKLCH into sRGB by reducing chroma, keeping hue', () => {
    const rgb = oklchToRgb({ l: 0.7, c: 0.4, h: 150 });
    for (const ch of [rgb.r, rgb.g, rgb.b]) {
      expect(ch).toBeGreaterThanOrEqual(0);
      expect(ch).toBeLessThanOrEqual(255);
    }
    expect(hueDistance(rgbToOklch(rgb).h, 150)).toBeLessThan(2);
    expect(rgbToOklch(rgb).l).toBeCloseTo(0.7, 2);
    expect(maxInGamutChroma({ l: 0.7, c: 0.4, h: 150 })).toBeLessThan(0.4);
    expect(maxInGamutChroma({ l: 0.7, c: 0.01, h: 150 })).toBe(0.01);
    expect(maxInGamutChroma({ l: 1, c: 0.1, h: 0 })).toBe(0);
  });
  it('measures hue distance on the circle', () => {
    expect(hueDistance(10, 350)).toBe(20);
    expect(hueDistance(0, 180)).toBe(180);
    expect(hueDistance(90, 90)).toBe(0);
  });
});

describe('mix and composite', () => {
  it('mixes in OKLab', () => {
    expect(mix('#ff0000', '#0000ff', 0)).toBe('#ff0000');
    expect(mix('#ff0000', '#0000ff', 1)).toBe('#0000ff');
    // OKLab midpoint of black and white is L = 0.5, i.e. #636363, darker than sRGB's #808080.
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#636363');
    expect(mix('#000', '#fff', -1)).toBe('#000000');
    expect(mix('#000', '#fff', 2)).toBe('#ffffff');
  });
  it('interpolates alpha and returns rgba when translucent', () => {
    expect(mixRgba('rgba(0,0,0,0)', '#000', 0.5).a).toBeCloseTo(0.5);
    expect(mix('rgba(0,0,0,0)', '#000000', 0.5)).toBe('rgba(0, 0, 0, 0.5)');
  });
  it('composites source-over in sRGB', () => {
    expect(toHex(composite('#ff0000', '#00ff00'))).toBe('#ff0000');
    expect(composite('rgba(0,0,0,0)', '#123456')).toEqual({ r: 0x12, g: 0x34, b: 0x56, a: 1 });
    const half = composite('rgba(255,255,255,0.5)', '#000000');
    expect(toHex(half)).toBe('#808080');
    expect(half.a).toBe(1);
    const both = composite('rgba(255,0,0,0.5)', 'rgba(0,0,255,0.5)');
    expect(both.a).toBeCloseTo(0.75);
    expect(composite('transparent', 'transparent').a).toBe(0);
  });
});

describe('luminance, contrast and tone', () => {
  it('computes WCAG relative luminance', () => {
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1);
    expect(relativeLuminance('#000000')).toBe(0);
    expect(relativeLuminance('#808080')).toBeCloseTo(0.2159, 3);
  });
  it('computes WCAG contrast', () => {
    expect(contrastRatio('#000', '#fff')).toBeCloseTo(21);
    expect(contrastRatio('#fff', '#000')).toBeCloseTo(21);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
    expect(contrastRatio('#abc', '#abc')).toBe(1);
  });
  it('converts between L* and luminance', () => {
    expect(lstarFromY(1)).toBeCloseTo(100);
    expect(lstarFromY(0)).toBe(0);
    for (const l of [0, 5, 8, 20, 50, 80, 100]) expect(lstarFromY(yFromLstar(l))).toBeCloseTo(l, 6);
    expect(toneOf('#ffffff')).toBeCloseTo(100);
    expect(toneOf('#000000')).toBe(0);
    expect(toneOf('#777777')).toBeCloseTo(50, 0);
    expect(isDark('#0d0f27')).toBe(true);
    expect(isDark('#f3f5ff')).toBe(false);
  });
  it('builds colours at a given tone', () => {
    for (const t of [5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 95]) {
      for (const [h, c] of [
        [275, 0.15],
        [29, 0.25],
        [150, 0.12],
        [0, 0],
      ] as const) {
        expect(Math.abs(toneOf(toneColor(h, c, t)) - t)).toBeLessThan(0.7);
      }
    }
    expect(toneColor(200, 0.1, 0)).toBe('#000000');
    expect(toneColor(200, 0.1, 100)).toBe('#ffffff');
    expect(hueDistance(rgbToOklch(toneColor(275, 0.12, 50)).h, 275)).toBeLessThan(3);
    expect(Math.abs(toneOf(withTone('#8c9bff', 40)) - 40)).toBeLessThan(0.7);
  });
  it('tone differences of 50 give at least 4.5:1, whatever the hue', () => {
    for (const h of [0, 60, 120, 180, 240, 300]) {
      expect(contrastRatio(toneColor(h, 0.15, 40), toneColor(h, 0.02, 90))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(toneColor(h, 0.15, 80), toneColor(h, 0.02, 30))).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('builds monotonic tonal ramps', () => {
    const ramp = tonalRamp('#8c9bff');
    const tones = Object.keys(ramp)
      .map(Number)
      .sort((a, b) => a - b);
    let prev = -1;
    for (const t of tones) {
      const tone = toneOf(ramp[t]!);
      expect(tone).toBeGreaterThan(prev);
      prev = tone;
    }
    expect(ramp[0]).toBe('#000000');
    expect(ramp[100]).toBe('#ffffff');
    expect(Object.keys(tonalRamp('#8c9bff', [10, 90]))).toEqual(['10', '90']);
  });
});

describe('ensureContrast', () => {
  it('returns the colour unchanged when it already passes', () => {
    expect(ensureContrast('#FFFFFF', '#000000', 4.5)).toBe('#ffffff');
    expect(ensureContrast('#8c9bff', '#0d0f27', 4.5)).toBe('#8c9bff');
  });
  it('nudges lightness until the minimum is met, keeping the hue', () => {
    for (const [fg, bg] of [
      ['#3f51b5', '#0d0f27'],
      ['#8c9bff', '#ffffff'],
      ['#777777', '#888888'],
      ['#3fe0c9', '#f7f8fe'],
      ['#ff0000', '#ff4040'],
    ] as const) {
      for (const min of [3, 4.5, 7]) {
        const out = ensureContrast(fg, bg, min);
        const reachable = Math.max(contrastRatio('#000', bg), contrastRatio('#fff', bg));
        if (reachable < min) {
          // #888 can't reach 7:1 with anything: the best extreme comes back.
          expect(out).toBe(bestContrast(bg, '#000000', '#ffffff'));
          continue;
        }
        expect(contrastRatio(out, bg)).toBeGreaterThanOrEqual(min);
        if (rgbToOklch(fg).c > 0.05 && rgbToOklch(out).c > 0.03) expect(hueDistance(rgbToOklch(out).h, rgbToOklch(fg).h)).toBeLessThan(12);
      }
    }
  });
  it('moves the short way: lighter on dark backgrounds, darker on light ones', () => {
    expect(toneOf(ensureContrast('#404040', '#101010', 7))).toBeGreaterThan(toneOf('#404040'));
    expect(toneOf(ensureContrast('#c0c0c0', '#f0f0f0', 7))).toBeLessThan(toneOf('#c0c0c0'));
  });
  it('falls back to black or white when nothing else reaches the minimum', () => {
    expect(ensureContrast('#777777', '#777777', 21)).toMatch(/^#(000000|ffffff)$/);
    expect(bestContrast('#000000', '#111111', '#eeeeee')).toBe('#eeeeee');
    expect(bestContrast('#ffffff', '#111111', '#eeeeee')).toBe('#111111');
  });
});

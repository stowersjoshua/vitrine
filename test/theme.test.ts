import { describe, expect, it } from 'vitest';
import type { AdapterId, AppSpec, Palette, ThemeContext, ThemeSettings } from '../src/core/types';
import { composite, contrastRatio, parseColor, toneOf } from '../src/core/color';
import { BUILTIN_PALETTES, PALETTE_ROLES, kebabRole, paletteFromAccent } from '../src/core/palette/index';
import {
  ADAPTERS,
  GLASS_FLOAT_MIN,
  SUBFRAME_ATTR,
  buildCss,
  colorsFor,
  effectiveOpacity,
  glassAlphas,
  paletteCssVars,
  themeContext,
} from '../src/core/theme/index';
import { fontStack, rule, safeValue } from '../src/core/theme/css';
import { OUTLOOK_KEYTIP, OUTLOOK_KEYTIP_BOX, OUTLOOK_RIBBON_MENU_ICONS } from '../src/core/theme/fluent';
import { safeBodySelectors } from '../src/core/theme/generic';

// ---------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------

const DUSK = BUILTIN_PALETTES['vitrine-dusk']!;
const DAWN = BUILTIN_PALETTES['vitrine-dawn']!;

function app(adapters: AdapterId[], over: Partial<AppSpec> = {}): AppSpec {
  return {
    id: 'test',
    name: 'Test',
    url: 'https://example.com/',
    domains: ['example.com'],
    authDomains: [],
    adapters,
    css: [],
    theming: true,
    userAgent: 'chrome',
    permissions: [],
    tray: false,
    keepAlive: false,
    categories: [],
    zoom: 1,
    spellcheck: [],
    niri: {},
    ...over,
  };
}

const THEME: ThemeSettings = { source: 'builtin', scheme: 'auto', opacity: 0.78, radius: 10, fallback: 'vitrine-dusk', watch: true };

function ctxOf(adapters: AdapterId[], palette: Palette = DUSK, theme: Partial<ThemeSettings> = {}, appOver: Partial<AppSpec> = {}): ThemeContext {
  return themeContext(app(adapters, appOver), { ...THEME, ...theme }, palette);
}

interface Declaration {
  selector: string;
  prop: string;
  value: string;
  important: boolean;
}

/** A flat CSS parser good enough for our output (no at-rules, no nesting). */
function parse(css: string): Declaration[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  expect(src).not.toMatch(/@/);
  const out: Declaration[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let consumed = '';
  for (let m = re.exec(src); m; m = re.exec(src)) {
    consumed += m[0];
    const selector = m[1]!.trim();
    for (const raw of m[2]!.split(';')) {
      const d = raw.trim();
      if (!d) continue;
      const i = d.indexOf(':');
      expect(i, `declaration without colon: ${d}`).toBeGreaterThan(0);
      const prop = d.slice(0, i).trim();
      let value = d.slice(i + 1).trim();
      const important = /!important$/.test(value);
      value = value.replace(/\s*!important$/, '');
      out.push({ selector, prop, value, important });
    }
  }
  // Nothing outside rules (except whitespace).
  expect(src.replace(re, '').trim()).toBe('');
  return out;
}

function valueOf(decls: Declaration[], prop: string, selectorPart?: string): string | undefined {
  return decls.find((d) => d.prop === prop && (selectorPart === undefined || d.selector.includes(selectorPart)))?.value;
}

function alphaOf(v: string): number {
  if (v === 'transparent') return 0;
  const c = parseColor(v);
  if (!c) throw new Error(`not a colour: ${v}`);
  return c.a;
}

const ALL_ADAPTERS: AdapterId[] = ['fluent', 'material', 'generic', 'none'];

// ---------------------------------------------------------------------------------------
// Glass model
// ---------------------------------------------------------------------------------------

describe('glass model', () => {
  it('uses the window opacity for glass-0 and constant layer alphas over it', () => {
    expect(glassAlphas(0.78)).toEqual([0.78, 0.2, 0.55, 0.978]);
    expect(glassAlphas(0.15)[0]).toBe(0.15);
    expect(glassAlphas(0.15)[3]).toBe(GLASS_FLOAT_MIN);
    expect(glassAlphas(1)).toEqual([1, 1, 1, 1]);
    expect(glassAlphas(0.9995)).toEqual([1, 1, 1, 1]);
  });
  it('clamps opacity to 0.15–1', () => {
    expect(glassAlphas(0)[0]).toBe(0.15);
    expect(glassAlphas(5)).toEqual([1, 1, 1, 1]);
    expect(glassAlphas(Number.NaN)).toEqual([1, 1, 1, 1]);
  });
  it('makes inner layers progressively more opaque, floating surfaces ≥ 0.92', () => {
    for (const o of [0.15, 0.3, 0.5, 0.78, 0.95]) {
      const [e0, e1, e2, e3] = effectiveOpacity(o);
      expect(e0).toBeCloseTo(o);
      expect(e1).toBeGreaterThan(e0);
      expect(e2).toBeGreaterThan(e1);
      expect(e3).toBeGreaterThanOrEqual(0.92);
      // Content stays legible even at the lowest opacity.
      expect(e2).toBeGreaterThan(0.6);
    }
  });
  it('emits rgba glass layers when translucent and solid colours when opaque', () => {
    const glassy = parse(paletteCssVars(ctxOf(['none'], DUSK, { opacity: 0.6 })));
    expect(alphaOf(valueOf(glassy, '--vitrine-glass-0')!)).toBeCloseTo(0.6);
    expect(alphaOf(valueOf(glassy, '--vitrine-glass-3')!)).toBeGreaterThanOrEqual(0.92);
    for (const scheme of [DUSK, DAWN]) {
      const opaque = parse(paletteCssVars(ctxOf(['none'], scheme, { opacity: 1 })));
      for (const l of [0, 1, 2, 3]) {
        const v = valueOf(opaque, `--vitrine-glass-${l}`)!;
        expect(v).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });
  it('lifts dark layers and keeps light panes bright', () => {
    const d = colorsFor(ctxOf(['none'], DUSK, { opacity: 1 }));
    const tones = [0, 1, 2, 3].map((l) => toneOf(d.glass(l as 0 | 1 | 2 | 3)));
    expect(tones[1]!).toBeGreaterThan(tones[0]!);
    expect(tones[2]!).toBeGreaterThan(tones[1]!);
    expect(tones[3]!).toBeGreaterThan(tones[2]!);
    const l = colorsFor(ctxOf(['none'], DAWN, { opacity: 1 }));
    expect(l.glass(2)).toBe('#ffffff');
  });
});

// ---------------------------------------------------------------------------------------
// themeContext
// ---------------------------------------------------------------------------------------

describe('themeContext', () => {
  it('takes opacity from the override, then the app, then the theme', () => {
    expect(themeContext(app(['none']), THEME, DUSK).opacity).toBe(0.78);
    expect(themeContext(app(['none'], { opacity: 0.5 }), THEME, DUSK).opacity).toBe(0.5);
    expect(themeContext(app(['none'], { opacity: 0.5 }), THEME, DUSK, { opacity: 0.9 }).opacity).toBe(0.9);
  });
  it('clamps opacity and radius; theming off means opaque', () => {
    expect(themeContext(app(['none']), { ...THEME, opacity: 0.01 }, DUSK).opacity).toBe(0.15);
    expect(themeContext(app(['none']), { ...THEME, opacity: 3 }, DUSK).opacity).toBe(1);
    expect(themeContext(app(['none'], { theming: false }), THEME, DUSK).opacity).toBe(1);
    expect(themeContext(app(['none']), { ...THEME, radius: 99 }, DUSK).radius).toBe(48);
    expect(themeContext(app(['none']), { ...THEME, radius: -3 }, DUSK).radius).toBe(0);
  });
  it('passes fonts through, trimmed, and drops empty ones', () => {
    const c = themeContext(app(['none']), { ...THEME, font: '  Inter ', monoFont: '' }, DUSK);
    expect(c.font).toBe('Inter');
    expect('monoFont' in c).toBe(false);
    expect(c.palette).toBe(DUSK);
  });
});

// ---------------------------------------------------------------------------------------
// buildCss: properties that must hold for every adapter, scheme and opacity
// ---------------------------------------------------------------------------------------

describe('buildCss invariants', () => {
  const palettes = [DUSK, DAWN, paletteFromAccent('#e66100', 'dark', 'x'), paletteFromAccent('#2e7de9', 'light', 'y')];
  const cases: [AdapterId[], Palette, number][] = [];
  for (const a of [...ALL_ADAPTERS.map((x) => [x]), ['fluent', 'material'] as AdapterId[], [] as AdapterId[]]) {
    for (const p of palettes) for (const o of [0.15, 0.78, 1]) cases.push([a as AdapterId[], p, o]);
  }

  it('every declaration carries !important, and the CSS parses flat', () => {
    for (const [adapters, palette, opacity] of cases) {
      const css = buildCss(ctxOf(adapters, palette, { opacity, font: 'Inter', monoFont: 'JetBrains Mono' }));
      const decls = parse(css);
      expect(decls.length).toBeGreaterThan(40);
      const bad = decls.filter((d) => !d.important);
      expect(bad, `${adapters.join('+')} ${palette.scheme} ${opacity}`).toEqual([]);
      expect(css).not.toMatch(/undefined|NaN|\[object/);
      expect((css.match(/\{/g) ?? []).length).toBe((css.match(/\}/g) ?? []).length);
    }
  });

  it('every colour value is valid CSS', () => {
    for (const [adapters, palette, opacity] of cases) {
      for (const d of parse(buildCss(ctxOf(adapters, palette, { opacity })))) {
        if (!/^--|color|background$/.test(d.prop) || d.prop === 'color-scheme') continue;
        if (/^(transparent|none|\d+px|0|[\d.]+|thin|dark|light|".*)$/.test(d.value) || d.value.includes(' ') || d.value.includes('px')) continue;
        expect(parseColor(d.value), `${d.prop}: ${d.value}`).toBeDefined();
      }
    }
  });

  it('opacity 1 emits no translucent glass at all', () => {
    for (const p of palettes) {
      const decls = parse(buildCss(ctxOf(['fluent', 'material', 'generic'], p, { opacity: 1 })));
      for (let l = 0; l <= 3; l++) expect(valueOf(decls, `--vitrine-glass-${l}`)).toMatch(/^#[0-9a-f]{6}$/);
      expect(valueOf(decls, 'background', 'html:root')).toMatch(/^#[0-9a-f]{6}$/);
      // The big surfaces are solid too.
      for (const t of ['--colorNeutralBackground1', '--colorNeutralBackground3', '--colorNeutralBackground4', '--mat-sys-surface', '--mat-sys-surface-container']) {
        expect(valueOf(decls, t), t).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

  it('is a pure function of the context', () => {
    const c = ctxOf(['fluent', 'material']);
    expect(buildCss(c)).toBe(buildCss(c));
    expect(buildCss(c)).toBe(buildCss(ctxOf(['fluent', 'material'])));
    // Mutating a palette object in place and rebuilding gives fresh colours.
    const p: Palette = { ...DUSK };
    const before = buildCss(ctxOf(['fluent'], p));
    p.primary = '#ff0000';
    const after = buildCss(ctxOf(['fluent'], p));
    expect(after).not.toBe(before);
    expect(after).toContain('--colorBrandBackground: #ff0000 !important');
  });

  it('returns nothing when theming is off', () => {
    expect(buildCss(ctxOf(['fluent'], DUSK, {}, { theming: false }))).toBe('');
  });
});

describe('buildCss structure', () => {
  it('starts with a header comment and the base CSS', () => {
    const css = buildCss(ctxOf(['none']));
    expect(css.startsWith('/* Vitrine theme for test: builtin:vitrine-dusk, dark, opacity 0.78, adapters none */')).toBe(true);
    expect(css.indexOf(':root {\n  --vitrine-primary')).toBeGreaterThan(0);
  });
  it('emits base CSS only for [] and ["none"]', () => {
    const base = buildCss(ctxOf([])).split('\n').slice(1).join('\n');
    const none = buildCss(ctxOf(['none'])).split('\n').slice(1).join('\n');
    expect(none).toBe(base);
    expect(base).not.toContain('fui-FluentProvider');
    expect(base).not.toContain('--mat-sys');
  });
  it('applies adapters in order, once each', () => {
    const fm = buildCss(ctxOf(['fluent', 'material']));
    const mf = buildCss(ctxOf(['material', 'fluent']));
    expect(fm.indexOf('fui-FluentProvider')).toBeLessThan(fm.indexOf('--mat-sys-primary'));
    expect(mf.indexOf('--mat-sys-primary')).toBeLessThan(mf.indexOf('fui-FluentProvider'));
    const twice = buildCss(ctxOf(['fluent', 'fluent']));
    expect(twice.split('--colorNeutralForeground1:').length).toBe(buildCss(ctxOf(['fluent'])).split('--colorNeutralForeground1:').length);
    expect(buildCss(ctxOf(['bogus' as AdapterId]))).toContain('--vitrine-primary');
  });
  it('the source in the header cannot close the comment early', () => {
    const css = buildCss(ctxOf(['none'], { ...DUSK, source: 'evil */ body { display: none } /*' }));
    expect(parse(css).some((d) => d.prop === 'display')).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------
// Variable contract and base CSS
// ---------------------------------------------------------------------------------------

describe('--vitrine-* contract', () => {
  it('declares every palette role and the glass, opacity, radius, font and scheme variables on :root', () => {
    const decls = parse(paletteCssVars(ctxOf(['none'], DUSK, { font: 'Inter', monoFont: 'Iosevka' })));
    expect(new Set(decls.map((d) => d.selector))).toEqual(new Set([':root']));
    for (const role of PALETTE_ROLES) expect(valueOf(decls, `--vitrine-${kebabRole(role)}`)).toBe(DUSK[role]);
    for (const l of [0, 1, 2, 3]) expect(valueOf(decls, `--vitrine-glass-${l}`)).toBeDefined();
    expect(valueOf(decls, '--vitrine-surface-container-high')).toBe(DUSK.surfaceContainerHigh);
    expect(valueOf(decls, '--vitrine-opacity')).toBe('0.78');
    expect(valueOf(decls, '--vitrine-radius')).toBe('10px');
    expect(valueOf(decls, '--vitrine-font')).toBe('"Inter", system-ui, sans-serif');
    expect(valueOf(decls, '--vitrine-mono-font')).toBe('"Iosevka", ui-monospace, monospace');
    expect(valueOf(decls, '--vitrine-scheme')).toBe('dark');
    expect(valueOf(parse(paletteCssVars(ctxOf(['none'], DAWN))), '--vitrine-scheme')).toBe('light');
  });
  it('has system font defaults when no font is set', () => {
    const decls = parse(paletteCssVars(ctxOf(['none'])));
    expect(valueOf(decls, '--vitrine-font')).toBe('system-ui, sans-serif');
    expect(valueOf(decls, '--vitrine-mono-font')).toBe('ui-monospace, monospace');
  });
  it('is included in buildCss', () => {
    expect(buildCss(ctxOf(['fluent']))).toContain(paletteCssVars(ctxOf(['fluent'])));
  });
});

describe('base CSS', () => {
  const decls = parse(buildCss(ctxOf(['none'], DUSK, { opacity: 0.7 })));
  it('paints glass-0 on html, clears it in sub-frames', () => {
    expect(alphaOf(valueOf(decls, 'background', 'html:root')!)).toBeCloseTo(0.7);
    expect(valueOf(decls, 'background', `[${SUBFRAME_ATTR}]`)).toBe('transparent');
  });
  it('sets color-scheme, accent, scrollbars, selection and focus from the palette', () => {
    expect(valueOf(decls, 'color-scheme')).toBe('dark');
    expect(valueOf(parse(buildCss(ctxOf(['none'], DAWN))), 'color-scheme')).toBe('light');
    expect(valueOf(decls, 'accent-color')).toBe(DUSK.primary);
    expect(valueOf(decls, 'scrollbar-width')).toBe('thin');
    expect(valueOf(decls, 'scrollbar-color')).toMatch(/^rgba\(.+\) transparent$/);
    expect(valueOf(decls, 'background-color', '::selection')).toBe(DUSK.primaryContainer);
    expect(valueOf(decls, 'color', '::selection')).toBe(DUSK.onPrimaryContainer);
    expect(contrastRatio(DUSK.onPrimaryContainer, DUSK.primaryContainer)).toBeGreaterThanOrEqual(4.5);
    expect(valueOf(decls, 'outline-color', ':focus-visible')).toBe(DUSK.primary);
  });
  it('overrides fonts only when set, and never on icon buttons', () => {
    expect(decls.some((d) => d.prop === 'font-family')).toBe(false);
    const withFont = parse(buildCss(ctxOf(['none'], DUSK, { font: 'Inter', monoFont: 'Iosevka' })));
    const ui = withFont.find((d) => d.prop === 'font-family' && d.selector.includes('body'))!;
    expect(ui.value).toBe('"Inter", system-ui, sans-serif');
    expect(ui.selector).toContain('button:not([class*="icon" i])');
    expect(valueOf(withFont, 'font-family', 'code')).toBe('"Iosevka", ui-monospace, monospace');
  });
});

describe('css helpers', () => {
  it('quotes font names and keeps stacks', () => {
    expect(fontStack('Inter', 'sans-serif')).toBe('"Inter", sans-serif');
    expect(fontStack('"Fira Sans", Inter, system-ui', 'sans-serif')).toBe('"Fira Sans", "Inter", system-ui');
    expect(fontStack('monospace', 'x')).toBe('monospace');
    expect(fontStack('  ', 'x')).toBeUndefined();
    expect(fontStack(undefined, 'x')).toBeUndefined();
  });
  it('cannot be used to inject CSS', () => {
    const evil = 'Inter; } body { display: none } x {';
    const css = buildCss(ctxOf(['fluent', 'material'], DUSK, { font: evil, monoFont: evil }));
    expect(parse(css).some((d) => d.prop === 'display')).toBe(false);
    expect(safeValue('red; } a {')).toBe('red a');
    expect(safeValue('x !important')).toBe('x');
    expect(rule('a', [])).toBe('');
  });
});

// ---------------------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------------------

describe('ADAPTERS', () => {
  it('has the four adapters with matching ids and descriptions', () => {
    expect(Object.keys(ADAPTERS).sort()).toEqual(['fluent', 'generic', 'material', 'none']);
    for (const [id, a] of Object.entries(ADAPTERS)) {
      expect(a.id).toBe(id);
      expect(a.description.length).toBeGreaterThan(10);
    }
    expect(ADAPTERS.none.css(ctxOf(['none']))).toBe('');
  });
});

describe('fluent adapter', () => {
  const css = ADAPTERS.fluent.css(ctxOf(['fluent']));
  const decls = parse(css);
  const tokens = decls.filter((d) => d.selector.includes(':root,\n[class*="fui-FluentProvider"]'));
  const tok = (n: string): string => tokens.find((d) => d.prop === n)!.value;

  it('paints only real KeyTips as chips, not ribbon dropdown menus', () => {
    // A menu callout also holds a lone container-N (role="menu"); only a KeyTip's holds just the letter.
    expect(OUTLOOK_KEYTIP_BOX).toContain(':has(> span[class^="root-"]:only-child)');
    expect(OUTLOOK_KEYTIP).toMatch(/> span\[class\^="root-"\]:only-child$/);
    expect(decls.some((d) => d.selector === OUTLOOK_KEYTIP_BOX && d.prop === 'background-color')).toBe(true);
  });
  it('gives ribbon dropdown icons a readable colour, leaving inline-coloured ones alone', () => {
    const icon = decls.find((d) => d.selector === OUTLOOK_RIBBON_MENU_ICONS.join(',\n') && d.prop === 'color')!;
    expect(icon.value).toBe(tok('--colorNeutralForeground2'));
    expect(contrastRatio(icon.value, DUSK.surface)).toBeGreaterThanOrEqual(4.5);
    for (const sel of OUTLOOK_RIBBON_MENU_ICONS) expect(sel).toContain(':not([style*="color"])');
  });
  it('targets the provider elements and :root', () => {
    expect(css).toContain('[class*="fui-FluentProvider"]');
    expect(tokens.length).toBeGreaterThan(250);
  });
  it('makes provider roots transparent (but not html) so nested providers do not stack', () => {
    const roots = decls.find((d) => d.selector.includes(':not([data-portal-node])') && d.prop === 'background-color')!;
    expect(roots.value).toBe('transparent');
    expect(roots.selector).toContain(':not(html)');
  });
  it('maps the background ladder onto glass levels', () => {
    expect(alphaOf(tok('--colorNeutralBackground1'))).toBeCloseTo(0.55);
    expect(alphaOf(tok('--colorNeutralBackground3'))).toBeCloseTo(0.55);
    expect(alphaOf(tok('--colorNeutralBackground4'))).toBeCloseTo(0.2);
    expect(tok('--colorNeutralBackground7')).toBe('transparent');
    expect(tok('--backgroundCanvas')).toBe('transparent');
    expect(tok('--colorSubtleBackground')).toBe('transparent');
    expect(tok('--colorTransparentBackgroundHover')).toBe('transparent');
  });
  it('lifts surfaces to glass-3 inside portals', () => {
    const portal = decls.filter((d) => d.selector.includes('[data-portal-node][class*="fui-FluentProvider"]'));
    expect(alphaOf(portal.find((d) => d.prop === '--colorNeutralBackground1')!.value)).toBeGreaterThanOrEqual(0.92);
    const floating = decls.find((d) => d.selector.includes('.fui-MenuPopover'))!;
    expect(alphaOf(floating.value)).toBeGreaterThanOrEqual(0.92);
  });
  it('gives hover / pressed / selected visible but subtle deltas', () => {
    for (const p of [DUSK, DAWN]) {
      for (const o of [0.78, 1]) {
        const t = parse(ADAPTERS.fluent.css(ctxOf(['fluent'], p, { opacity: o })));
        const get = (n: string): string => t.find((d) => d.prop === n)!.value;
        for (const base of ['--colorNeutralBackground1', '--colorNeutralBackground3', '--colorSubtleBackground']) {
          // Compare what is visible: each value painted over the surface.
          const seen = (x: string): { r: number; g: number; b: number } => composite(parseColor(x === 'transparent' ? 'rgba(0,0,0,0)' : x)!, p.surface);
          const rest = seen(get(base));
          for (const s of ['Hover', 'Pressed', 'Selected']) {
            const v = seen(get(`${base}${s}`));
            const delta = Math.abs(v.r - rest.r) + Math.abs(v.g - rest.g) + Math.abs(v.b - rest.b);
            expect(delta, `${base}${s} ${p.scheme} ${o}`).toBeGreaterThan(6);
            expect(delta, `${base}${s} ${p.scheme} ${o}`).toBeLessThan(120);
          }
        }
        // Pressed is stronger than hover.
        expect(alphaOf(get('--colorSubtleBackgroundPressed'))).toBeGreaterThan(alphaOf(get('--colorSubtleBackgroundHover')));
      }
    }
  });
  it('maps foregrounds, brand and strokes to the palette', () => {
    expect(tok('--colorNeutralForeground1')).toBe(DUSK.onSurface);
    expect(tok('--colorNeutralForeground3')).toBe(DUSK.onSurfaceVariant);
    expect(tok('--colorBrandBackground')).toBe(DUSK.primary);
    expect(tok('--colorNeutralForegroundOnBrand')).toBe(DUSK.onPrimary);
    expect(tok('--colorBrandBackground2')).toBe(DUSK.primaryContainer);
    expect(tok('--colorCompoundBrandBackground')).toBe(DUSK.primary);
    expect(tok('--colorNeutralStroke1')).toBe(DUSK.outlineVariant);
    expect(tok('--colorNeutralStrokeAccessible')).toBe(DUSK.outline);
    expect(tok('--colorStrokeFocus2')).toBe(DUSK.primary);
    expect(tok('--colorStatusDangerBackground3')).toBe(DUSK.error);
    expect(tok('--colorNeutralBackgroundInverted')).toBe(DUSK.inverseSurface);
    expect(contrastRatio(tok('--colorNeutralForeground4'), DUSK.surface)).toBeGreaterThanOrEqual(4.5);
  });
  it('rebuilds the composite shadow tokens from the palette shadow', () => {
    expect(tok('--shadow4')).toBe('0 0 2px rgba(0, 0, 0, 0.24), 0 2px 4px rgba(0, 0, 0, 0.28)');
    expect(tok('--shadow64Brand')).toBe('0 0 8px rgba(0, 0, 0, 0.3), 0 32px 64px rgba(0, 0, 0, 0.25)');
    const light = parse(ADAPTERS.fluent.css(ctxOf(['fluent'], DAWN)));
    expect(light.find((d) => d.prop === '--shadow4')!.value).toBe('0 0 2px rgba(0, 0, 0, 0.12), 0 2px 4px rgba(0, 0, 0, 0.14)');
  });
  it('covers the Outlook legacy slots and never remaps --white/--black at :root', () => {
    expect(tok('--themePrimary')).toBe(DUSK.primary);
    expect(tok('--neutralPrimary')).toBe(DUSK.onSurface);
    expect(tok('--headerTextIcons')).toBe(DUSK.onSurface);
    expect(tok('--headerButtonsBackground')).toBe('transparent');
    expect(alphaOf(tok('--neutralSecondarySurface'))).toBeCloseTo(0.55);
    expect(tok('--richUserContentBackground')).toBe('transparent');
    const whites = decls.filter((d) => d.prop === '--white' || d.prop === '--black');
    expect(whites.length).toBeGreaterThan(0);
    for (const w of whites) {
      expect(w.prop).toBe('--white');
      for (const sel of w.selector.split(',\n')) expect(sel).toMatch(/^\[data-app-section/);
    }
    expect(valueOf(decls, 'background-color', '[data-app-section="MessageList"] [role="option"]')).toBe('transparent');
  });
  it('repaints the Microsoft 365 suite header, whose colours are baked into class rules', () => {
    // Outlook's top bar ships `.o365sx-navbar { background-color: rgb(15, 108, 189) }` and the
    // same blue on every header button, out of reach of the --header* tokens.
    expect(valueOf(decls, 'background-color', '.o365sx-navbar')).toBe(tok('--headerBackground'));
    expect(valueOf(decls, 'background-image', '.o365sx-navbar')).toBe('none');
    for (const sel of ['.o365cs-base .o365sx-button', '.o365cs-base .o365sx-appName']) {
      expect(valueOf(decls, 'background-color', sel)).toBe('transparent');
      expect(valueOf(decls, 'color', sel)).toBe(DUSK.onSurface);
    }
    expect(valueOf(decls, 'background-color', '.o365cs-base .o365sx-button:hover')).toBe(tok('--headerButtonsBackgroundHover'));
    expect(valueOf(decls, 'background-color', '.o365sx-navbar [id^="searchBoxId"]')).toBe(tok('--headerSearchBoxBackground'));
  });
  it('darkens the panes Outlook resets to its light fallbacks, and inverts mail text in dark mode only', () => {
    const fallback = (n: string) => decls.find((d) => d.selector === ':root' && d.prop === `--fallback-${n}`)?.value;
    expect(fallback('neutralPrimarySurface')).toBe(tok('--neutralPrimarySurface'));
    expect(fallback('neutralPrimary')).toBe(DUSK.onSurface);
    const region = decls.filter((d) => d.selector.includes('[data-app-section="MailReadCompose"]'));
    expect(region.find((d) => d.prop === '--fallback-white')!.value).toBe(region.find((d) => d.prop === '--white')!.value);
    for (const sel of ['[id^="UniqueMessageBody"]', '[id^="editorParent"] [role="textbox"][contenteditable="true"]']) {
      expect(decls.find((d) => d.selector.split(',\n').includes(sel) && d.prop === 'filter')!.value).toBe('invert(1) hue-rotate(180deg)');
      expect(decls.find((d) => d.selector.split(',\n').includes(`${sel} img`) && d.prop === 'filter')).toBeDefined();
    }
    const light = parse(ADAPTERS.fluent.css(ctxOf(['fluent'], DAWN)));
    expect(light.some((d) => d.selector.includes('UniqueMessageBody'))).toBe(false);
  });
  it('covers the Teams extras and CKEditor', () => {
    expect(tok('--colorDefaultBackground7')).toMatch(/^rgba/);
    expect(tok('--colorTeamsBrand1Hover')).toMatch(/^#/);
    expect(tok('--colorAvatarBackground')).toBe(DUSK.primaryContainer);
    expect(tok('--colorTeamsCompositeActiveShadow1')).toBe('rgba(140, 155, 255, 0.2)');
    const ck = decls.filter((d) => d.selector === ':root' && d.prop.startsWith('--ck-color-'));
    expect(ck.find((d) => d.prop === '--ck-color-base-text')!.value).toBe(DUSK.onSurface);
    expect(ck.find((d) => d.prop === '--ck-color-focus-border')!.value).toBe(DUSK.primary);
    expect(ck.find((d) => d.prop === '--ck-color-tooltip-text')!.value).toBe(DUSK.inverseOnSurface);
  });
  it('clears the big Outlook / Teams wrappers', () => {
    const clear = decls.find((d) => d.selector.includes('#appContainer') && d.prop === 'background-color')!;
    expect(clear.value).toBe('transparent');
    for (const s of ['body', '#root', '[data-tid="experience-layout"]', '[data-tid="title-bar"]']) expect(clear.selector.split(',\n')).toContain(s);
  });
  it('maps radius and fonts', () => {
    const d = parse(ADAPTERS.fluent.css(ctxOf(['fluent'], DUSK, { radius: 8, font: 'Inter', monoFont: 'Iosevka' })));
    const get = (n: string): string | undefined => d.find((x) => x.prop === n)?.value;
    // radius 8 reproduces Fluent's own scale.
    expect([get('--borderRadiusSmall'), get('--borderRadiusMedium'), get('--borderRadiusLarge'), get('--borderRadiusXLarge')]).toEqual(['2px', '4px', '6px', '8px']);
    expect(get('--fontFamilyBase')).toBe('"Inter", system-ui, sans-serif');
    expect(get('--fontFamilyMonospace')).toBe('"Iosevka", ui-monospace, monospace');
    expect(get('--borderRadiusCircular')).toBeUndefined();
    expect(tokens.some((x) => x.prop === '--fontFamilyBase')).toBe(false);
  });
});

describe('material adapter', () => {
  const decls = parse(ADAPTERS.material.css(ctxOf(['material'], DAWN)));
  const sys = decls.filter((d) => d.selector === ':root,\nbody');
  const get = (n: string): string => sys.find((d) => d.prop === n)!.value;

  it('maps Material 3 system colours under --mat-sys-, --gm3-sys-color- and --cal-sys-color-', () => {
    for (const prefix of ['--mat-sys-', '--gm3-sys-color-', '--cal-sys-color-']) {
      expect(get(`${prefix}primary`)).toBe(DAWN.primary);
      expect(get(`${prefix}on-surface`)).toBe(DAWN.onSurface);
      expect(get(`${prefix}outline-variant`)).toBe(DAWN.outlineVariant);
      expect(get(`${prefix}background`)).toBe('transparent');
    }
    expect(get('--gm3-sys-color-primary-rgb')).toBe('85, 99, 224');
    expect(get('--gm3-sys-color-surface-rgb')).toBe('247, 248, 254');
    expect(sys.some((d) => d.prop === '--mat-sys-primary-rgb')).toBe(false);
  });
  it('turns surfaces into glass and clears the page background', () => {
    expect(alphaOf(get('--mat-sys-surface'))).toBeCloseTo(0.55);
    expect(alphaOf(get('--mat-sys-surface-container'))).toBeCloseTo(0.2);
    expect(valueOf(decls, '--body-bg-color')).toBe('transparent');
    expect(valueOf(decls, 'background-color', 'body')).toBe('transparent');
  });
  it('declares component variables on the Messages host elements', () => {
    expect(alphaOf(valueOf(decls, '--conv-container-host-bg-color', 'mw-conversation-container')!)).toBeCloseTo(0.55);
    expect(alphaOf(valueOf(decls, '--main-nav-host-bg-color', 'mw-main-nav')!)).toBeCloseTo(0.2);
    expect(valueOf(decls, '--rcs-outgoing-bg-color', 'mws-message-part-content')).toBe(DAWN.primary);
    expect(valueOf(decls, '--rcs-outgoing-color', 'mws-message-part-content')).toBe(DAWN.onPrimary);
    expect(alphaOf(valueOf(decls, '--box-bg-color', 'mws-picker-wrapper')!)).toBeGreaterThanOrEqual(0.92);
    const picker = decls.find((d) => d.prop === '--box-bg-color')!;
    expect(picker.selector.split(',\n')).toEqual(['mws-picker-wrapper', 'mw-reactions-picker-wrapper']);
  });
  it('re-declares Angular Material tokens on component hosts, leaving accent and warn alone', () => {
    // GM2 dark theme: `.dark-theme .gmat-mdc-button.mat-primary { --mat-button-filled-container-color: #8ab4f8 }`
    // beats a value inherited from <body>, so the hosts get the table too.
    const host = decls.filter((d) => d.selector.includes('.gmat-mdc-button:not(.mat-accent):not(.mat-warn)'));
    expect(host.find((d) => d.prop === '--mat-button-filled-container-color')!.value).toBe(DAWN.primary);
    expect(host.find((d) => d.prop === '--mat-button-filled-label-text-color')!.value).toBe(DAWN.onPrimary);
    expect(host.find((d) => d.prop === '--mat-form-field-outlined-caret-color')!.value).toBe(DAWN.primary);
    expect(host[0]!.selector.split(',\n')).toContain('.mat-primary:not(.mat-accent):not(.mat-warn)');
    expect(host[0]!.selector).not.toMatch(/(^|,\n)\.mat-(accent|warn)\b/);
  });
  it('themes the public landing and welcome pages', () => {
    expect(valueOf(decls, '--welcome-page-font-color', 'mw-welcome-page-container')).toBe(DAWN.onSurface);
    expect(valueOf(decls, '--welcome-page-subtitle-color', 'mw-welcome-page-container')).toBe(DAWN.onSurfaceVariant);
    expect(valueOf(decls, '--landing-page-footer-font-color', 'mw-landing-page-footer')).toBe(DAWN.onSurfaceVariant);
    expect(valueOf(decls, '--logo-text-color', 'mws-icon')).toBe(DAWN.onSurface);
    expect(valueOf(decls, '--mdc-switch-on-track-color', 'body')).toBe(DAWN.primary);
  });
  it('lifts overlays to glass-3', () => {
    const overlay = decls.filter((d) => d.selector.includes('.cdk-overlay-container'));
    expect(alphaOf(overlay.find((d) => d.prop === '--mat-sys-surface-container')!.value)).toBeGreaterThanOrEqual(0.92);
    expect(alphaOf(overlay.find((d) => d.prop === '--mat-menu-container-color')!.value)).toBeGreaterThanOrEqual(0.92);
    expect(alphaOf(valueOf(decls, 'background-color', '.mat-mdc-menu-panel')!)).toBeGreaterThanOrEqual(0.92);
  });
  it('maps fonts (including the shorthand type tokens) and corner radii', () => {
    const d = parse(ADAPTERS.material.css(ctxOf(['material'], DAWN, { font: 'Inter', radius: 10 })));
    const g = (n: string): string | undefined => d.find((x) => x.prop === n)?.value;
    expect(g('--mat-sys-body-medium-font')).toBe('"Inter", system-ui, sans-serif');
    expect(g('--mat-sys-title-small')).toBe('500 0.875rem/1.25rem "Inter", system-ui, sans-serif');
    expect(g('--mat-sys-corner-medium')).toBe('12px');
    expect(g('--mat-sys-corner-extra-large')).toBe('28px');
    expect(g('--mat-sys-corner-large-top')).toBe('16px 16px 0 0');
    expect(decls.some((x) => x.prop === '--mat-sys-body-medium-font')).toBe(false);
  });
});

describe('generic adapter', () => {
  it('clears body only where the page says it draws in the palette scheme', () => {
    const dark = parse(ADAPTERS.generic.css(ctxOf(['generic'], DUSK)));
    expect(dark).toHaveLength(2);
    expect(dark[0]!.selector).toContain('meta[name="color-scheme" i][content*="dark" i]');
    expect(dark[0]!.selector).toContain('html:is(.theme-dark) > body');
    const light = parse(ADAPTERS.generic.css(ctxOf(['generic'], DAWN)));
    expect(light[0]!.selector).toMatch(/^html:not\(\.dark\)/);
    expect(light[0]!.selector).toContain(':not(:has(> head > meta[name="color-scheme" i]:not([content*="light" i])))');
    expect(safeBodySelectors(true).length).toBeGreaterThan(5);
  });
  it('does not touch site tokens', () => {
    const css = ADAPTERS.generic.css(ctxOf(['generic']));
    expect(css).not.toMatch(/--/);
  });
});

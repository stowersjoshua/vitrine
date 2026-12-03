import { describe, expect, it } from 'vitest';
import {
  chromeMajor,
  chromeVersion,
  cleanUserAgent,
  clientHintBrands,
  formatSecChUa,
  reduceChromeVersion,
  acceptLanguageList,
  navigatorShimFor,
  resolveUserAgent,
} from '../src/core/useragent';

const ELECTRON_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) vitrine/0.1.0 Chrome/144.0.7559.60 Electron/40.1.2 Safari/537.36';
const CLEAN_FULL = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.7559.60 Safari/537.36';
const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36';

describe('cleanUserAgent', () => {
  it('removes Electron and vitrine tokens', () => {
    expect(cleanUserAgent(ELECTRON_UA)).toBe(CLEAN_FULL);
  });

  it('removes per-app vitrine names and is case-insensitive', () => {
    const ua = ELECTRON_UA.replace('vitrine/0.1.0', 'Vitrine-Outlook/0.1.0-beta.1');
    expect(cleanUserAgent(ua)).toBe(CLEAN_FULL);
  });

  it('removes extra tokens by name or exact token', () => {
    const ua = `${CLEAN_FULL} Teams/1.2.3 Foo.Bar/9 Keep/1`;
    expect(cleanUserAgent(ua, ['Teams', 'Foo.Bar/9'])).toBe(`${CLEAN_FULL} Keep/1`);
  });

  it('does not remove tokens that merely contain the name', () => {
    expect(cleanUserAgent(`${CLEAN_FULL} NotElectron/1`)).toBe(`${CLEAN_FULL} NotElectron/1`);
    expect(cleanUserAgent(`${CLEAN_FULL} MyTeams/1`, ['Teams'])).toBe(`${CLEAN_FULL} MyTeams/1`);
  });

  it('collapses whitespace and handles leading tokens', () => {
    expect(cleanUserAgent('Electron/1.0   Mozilla/5.0   Chrome/1 ')).toBe('Mozilla/5.0 Chrome/1');
    expect(cleanUserAgent(CHROME_UA)).toBe(CHROME_UA);
    expect(cleanUserAgent('')).toBe('');
  });

  it('ignores empty extra tokens', () => {
    expect(cleanUserAgent(CLEAN_FULL, ['', '  '])).toBe(CLEAN_FULL);
  });
});

describe('chromeVersion', () => {
  it('returns the full version', () => {
    expect(chromeVersion(ELECTRON_UA)).toBe('144.0.7559.60');
    expect(chromeVersion(CHROME_UA)).toBe('144.0.0.0');
    expect(chromeMajor(ELECTRON_UA)).toBe(144);
  });
  it('returns null without Chrome', () => {
    expect(chromeVersion('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBeNull();
    expect(chromeMajor('')).toBeNull();
  });
  it('does not read CriOS or other look-alikes as Chrome', () => {
    expect(chromeVersion('Mozilla/5.0 NotChrome/12.0')).toBeNull();
  });
});

describe('reduceChromeVersion', () => {
  it('zeroes everything after the major version, like Chrome since v113', () => {
    expect(reduceChromeVersion(CLEAN_FULL)).toBe(CHROME_UA);
    expect(reduceChromeVersion(CHROME_UA)).toBe(CHROME_UA);
    expect(reduceChromeVersion('no chrome here')).toBe('no chrome here');
  });
});

describe('resolveUserAgent', () => {
  it("'chrome' gives a plain, reduced Chrome UA", () => {
    expect(resolveUserAgent({ userAgent: 'chrome' }, ELECTRON_UA)).toBe(CHROME_UA);
    expect(resolveUserAgent({ userAgent: 'Chrome' }, ELECTRON_UA)).toBe(CHROME_UA);
    expect(resolveUserAgent({ userAgent: '' }, ELECTRON_UA)).toBe(CHROME_UA);
  });
  it("'electron' keeps Electron's UA", () => {
    expect(resolveUserAgent({ userAgent: 'electron' }, ELECTRON_UA)).toBe(ELECTRON_UA);
  });
  it('uses anything else verbatim', () => {
    expect(resolveUserAgent({ userAgent: 'Custom/1.0 (test)' }, ELECTRON_UA)).toBe('Custom/1.0 (test)');
  });
});

describe('clientHintBrands', () => {
  // Real sec-ch-ua values sent by desktop Chrome.
  it.each([
    [120, [['Not_A Brand', '8'], ['Chromium', '120'], ['Google Chrome', '120']]],
    [124, [['Chromium', '124'], ['Google Chrome', '124'], ['Not-A.Brand', '99']]],
    [127, [['Not)A;Brand', '99'], ['Google Chrome', '127'], ['Chromium', '127']]],
    [131, [['Google Chrome', '131'], ['Chromium', '131'], ['Not_A Brand', '24']]],
    [138, [['Not)A;Brand', '8'], ['Chromium', '138'], ['Google Chrome', '138']]],
  ] as const)('Chrome %i', (major, expected) => {
    const ua = CHROME_UA.replace('144.0.0.0', `${major}.0.6000.1`);
    expect(clientHintBrands(ua).map((b) => [b.brand, b.version])).toEqual(expected);
  });

  it('never mentions Electron', () => {
    const brands = clientHintBrands(ELECTRON_UA);
    expect(brands).toHaveLength(3);
    expect(brands.map((b) => b.brand)).toEqual(expect.arrayContaining(['Chromium', 'Google Chrome']));
    expect(JSON.stringify(brands)).not.toMatch(/electron/i);
    expect(brands.every((b) => b.version === '144' || /^(8|24|99)$/.test(b.version))).toBe(true);
  });

  it('full version list', () => {
    const brands = clientHintBrands(ELECTRON_UA, { full: true });
    expect(brands.find((b) => b.brand === 'Chromium')?.version).toBe('144.0.7559.60');
    expect(brands.find((b) => b.brand.startsWith('Not'))?.version).toMatch(/^\d+\.0\.0\.0$/);
  });

  it('custom brand', () => {
    expect(clientHintBrands(CHROME_UA, { brand: 'Vivaldi' }).map((b) => b.brand)).toContain('Vivaldi');
  });

  it('returns [] without a Chrome version', () => {
    expect(clientHintBrands('Mozilla/5.0 Firefox/140.0')).toEqual([]);
  });

  it('formats a Sec-CH-UA header', () => {
    const ua = CHROME_UA.replace('144.0.0.0', '124.0.0.0');
    expect(formatSecChUa(clientHintBrands(ua))).toBe('"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"');
  });
});

describe('acceptLanguageList', () => {
  it('drops duplicates and adds base languages like Chrome', () => {
    expect(acceptLanguageList(['en-US', 'en', 'en'])).toBe('en-US,en');
    expect(acceptLanguageList(['de_DE.UTF-8', 'en-US'])).toBe('de-DE,de,en-US,en');
  });
  it('ignores C/POSIX and falls back to en-US', () => {
    expect(acceptLanguageList(['C', 'POSIX', ''])).toBe('en-US,en');
  });
});

describe('navigatorShimFor', () => {
  const FIREFOX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:161.0) Gecko/20100101 Firefox/161.0';
  it('is only for Firefox UAs', () => {
    expect(navigatorShimFor(CHROME_UA)).toBeNull();
    expect(navigatorShimFor(FIREFOX_UA)).toEqual(expect.any(String));
  });
  it('makes a Chromium navigator look like Firefox', () => {
    class Navigator {}
    for (const [k, v] of Object.entries({ userAgentData: { brands: [] }, vendor: 'Google Inc.', appVersion: '5.0 (X11; Linux x86_64) AppleWebKit', productSub: '20030107' })) {
      Object.defineProperty(Navigator.prototype, k, { get: () => v, configurable: true });
    }
    new Function('Navigator', navigatorShimFor(FIREFOX_UA)!)(Navigator);
    const nav = new Navigator() as Record<string, unknown>;
    expect('userAgentData' in nav).toBe(false);
    expect([nav.vendor, nav.appVersion, nav.oscpu, nav.productSub]).toEqual(['', '5.0 (X11)', 'Linux x86_64', '20100101']);
  });
});

import { describe, expect, it } from 'vitest';
import {
  buildDraft,
  cleanStartUrl,
  cleanTitle,
  decodeEntities,
  discoverApp,
  discoverIcons,
  downloadIcon,
  guessAdapter,
  guessCategories,
  idFromHost,
  normalizeHexColor,
  parseAttributes,
  parseHtmlHead,
  parseManifest,
  parseSizes,
  pickIcon,
  rankIcons,
  scoreIcon,
  slugifyId,
  sniffImage,
  type FetchLike,
  type IconCandidate,
} from '../src/core/manifest';

/** Minimal PNG header (signature + IHDR) with the given size; enough for sniffImage. */
export function png(w: number, h = w): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(b.buffer);
  dv.setUint32(16, w);
  dv.setUint32(20, h);
  return b;
}

type Route = { status?: number; body: string | Uint8Array; type?: string; redirect?: string };

/** A fetch that serves fixed routes and records requests. Never touches the network. */
function fakeFetch(routes: Record<string, Route>, log: string[] = []): FetchLike {
  return async (url, init) => {
    log.push(url);
    expect((init?.headers as Record<string, string>)['user-agent']).toMatch(/Chrome\/\d+/);
    let r = routes[url];
    let finalUrl = url;
    if (r?.redirect) {
      finalUrl = r.redirect;
      r = routes[r.redirect];
    }
    if (!r) return new Response('not found', { status: 404 });
    const res = new Response(r.body as BodyInit, { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'text/html' } });
    Object.defineProperty(res, 'url', { value: finalUrl });
    return res;
  };
}

const PAGE = `<!doctype html>
<html><head>
  <meta charset="utf-8">
  <base href="/app/">
  <title>Inbox (3) &ndash; Fastmail</title>
  <meta name="description" content="Fast, private email">
  <meta name="theme-color" content="#69F">
  <!-- <link rel="manifest" href="/wrong.json"> -->
  <script>document.write('<link rel="manifest" href="/also-wrong.json">')</script>
  <link rel=manifest href="manifest.webmanifest" crossorigin="use-credentials">
  <link rel="icon" href="/favicon.ico" sizes="32x32">
  <link rel="apple-touch-icon" href="/apple-touch.png">
  <link rel="stylesheet" href="/static/app.css">
</head><body><div class="x"></div></body></html>`;

const MANIFEST = JSON.stringify({
  name: 'Fastmail',
  short_name: 'Fastmail',
  start_url: './mail/?utm_source=homescreen',
  scope: '/app/',
  display: 'standalone',
  theme_color: '#123ABC',
  background_color: 'white',
  categories: ['productivity'],
  icons: [
    { src: 'icons/mono.svg', type: 'image/svg+xml', sizes: 'any', purpose: 'monochrome' },
    { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
    { src: '/icons/logo.svg', sizes: 'any', type: 'image/svg+xml' },
    { src: 'icons/icon-96.png', sizes: '96x96' },
  ],
});

describe('HTML parsing', () => {
  it('decodes entities and attributes', () => {
    expect(decodeEntities('a &amp; b &#39;c&#x27; &ndash; &bogus;')).toBe("a & b 'c' – &bogus;");
    expect(parseAttributes('<link REL="icon" href=/x.png sizes=\'16x16\' async>')).toEqual({ rel: 'icon', href: '/x.png', sizes: '16x16', async: '' });
  });

  it('finds the manifest, icons, title and meta, ignoring comments and scripts', () => {
    const head = parseHtmlHead(PAGE, 'https://www.fastmail.com/login');
    expect(head.baseUrl).toBe('https://www.fastmail.com/app/');
    expect(head.manifestUrl).toBe('https://www.fastmail.com/app/manifest.webmanifest');
    expect(head.title).toBe('Inbox (3) – Fastmail');
    expect(head.description).toBe('Fast, private email');
    expect(head.themeColor).toBe('#69F');
    expect(head.stylesheets).toEqual(['https://www.fastmail.com/static/app.css']);
    expect(head.icons).toEqual([
      { src: 'https://www.fastmail.com/favicon.ico', sizes: [{ width: 32, height: 32 }], anySize: false, type: 'image/x-icon', purpose: [], source: 'icon' },
      { src: 'https://www.fastmail.com/apple-touch.png', sizes: [{ width: 180, height: 180 }], anySize: false, type: 'image/png', purpose: [], source: 'apple-touch-icon' },
    ]);
  });

  it('handles pages without a head', () => {
    const head = parseHtmlHead('<p>hello</p>', 'https://x.example/');
    expect(head).toEqual({ baseUrl: 'https://x.example/', icons: [], stylesheets: [] });
  });

  it('parses icon sizes', () => {
    expect(parseSizes('16x16 32X32 any')).toEqual({ sizes: [{ width: 16, height: 16 }, { width: 32, height: 32 }], anySize: true });
    expect(parseSizes(undefined)).toEqual({ sizes: [], anySize: false });
  });
});

describe('manifest parsing', () => {
  const doc = 'https://www.fastmail.com/app/';
  const murl = 'https://www.fastmail.com/app/manifest.webmanifest';

  it('resolves start_url, scope and icons against the manifest URL', () => {
    const m = parseManifest(MANIFEST, murl, doc)!;
    expect(m.startUrl).toBe('https://www.fastmail.com/app/mail/?utm_source=homescreen');
    expect(m.scope).toBe('https://www.fastmail.com/app/');
    expect(m.name).toBe('Fastmail');
    expect(m.themeColor).toBe('#123abc');
    expect(m.backgroundColor).toBeUndefined(); // "white" is not hex
    expect(m.icons.map((i) => i.src)).toEqual([
      'https://www.fastmail.com/app/icons/mono.svg',
      'https://www.fastmail.com/app/icons/icon-512.png',
      'https://www.fastmail.com/app/icons/icon-192.png',
      'https://www.fastmail.com/icons/logo.svg',
      'https://www.fastmail.com/app/icons/icon-96.png',
    ]);
    expect(m.icons[2]!.purpose).toEqual(['any', 'maskable']);
    expect(m.icons[4]!.type).toBe('image/png'); // guessed from the extension
  });

  it('falls back to the document URL for a cross-origin start_url and to the start directory for a bad scope', () => {
    const warnings: string[] = [];
    const m = parseManifest({ start_url: 'https://evil.example/', scope: '/other/' }, murl, 'https://www.fastmail.com/app/inbox')!;
    expect(m.startUrl).toBe('https://www.fastmail.com/app/inbox');
    expect(m.scope).toBe('https://www.fastmail.com/app/');
    expect(warnings).toEqual([]);
    const w2: string[] = [];
    parseManifest({ start_url: 'https://evil.example/', scope: '/other/' }, murl, doc, w2);
    expect(w2).toHaveLength(2);
  });

  it('rejects invalid JSON', () => {
    const warnings: string[] = [];
    expect(parseManifest('{nope', murl, doc, warnings)).toBeUndefined();
    expect(warnings[0]).toMatch(/not valid JSON/);
    expect(parseManifest('[1,2]', murl, doc, warnings)).toBeUndefined();
  });

  it('normalises colours', () => {
    expect(normalizeHexColor('#ABC')).toBe('#aabbcc');
    expect(normalizeHexColor('#11223344')).toBe('#112233');
    expect(normalizeHexColor('rgb(1,2,3)')).toBeUndefined();
  });
});

describe('icon selection', () => {
  const icon = (src: string, size: number | 'any', extra: Partial<IconCandidate> = {}): IconCandidate => ({
    src,
    sizes: size === 'any' ? [] : [{ width: size, height: size }],
    anySize: size === 'any',
    purpose: [],
    source: 'manifest',
    ...extra,
  });

  it('prefers a PNG of at least 192 px closest to 256, then SVG, then smaller PNGs', () => {
    const list = [
      icon('a.png', 96, { type: 'image/png' }),
      icon('b.svg', 'any', { type: 'image/svg+xml' }),
      icon('c.png', 512, { type: 'image/png' }),
      icon('d.png', 192, { type: 'image/png' }),
      icon('e.ico', 256, { type: 'image/x-icon' }),
      icon('f.png', 256, { type: 'image/png', purpose: ['monochrome'] }),
    ];
    expect(rankIcons(list).map((i) => i.src)).toEqual(['d.png', 'c.png', 'b.svg', 'a.png']);
    expect(pickIcon([icon('b.svg', 'any', { type: 'image/svg+xml' }), icon('a.png', 96, { type: 'image/png' })])?.src).toBe('b.svg');
  });

  it('ranks maskable-only icons below "any" icons', () => {
    const list = [icon('m.png', 256, { type: 'image/png', purpose: ['maskable'] }), icon('s.svg', 'any', { type: 'image/svg+xml' })];
    expect(pickIcon(list)?.src).toBe('s.svg');
    expect(scoreIcon(icon('m.png', 256, { type: 'image/png', purpose: ['maskable'] }))).toBeGreaterThan(0);
  });

  it('skips non-square PNGs in favour of square ones', () => {
    const wide = { ...icon('w.png', 512, { type: 'image/png' }), sizes: [{ width: 1024, height: 512 }] };
    expect(pickIcon([wide, icon('sq.png', 128, { type: 'image/png' })])?.src).toBe('sq.png');
  });

  it('sniffs PNG and SVG bytes', () => {
    expect(sniffImage(png(192))).toEqual({ kind: 'png', width: 192, height: 192 });
    expect(sniffImage(new TextEncoder().encode('<?xml version="1.0"?>\n<!-- x -->\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toEqual({ kind: 'svg' });
    expect(sniffImage(new TextEncoder().encode('<html>'))).toBeUndefined();
    expect(sniffImage(new Uint8Array([0, 0, 1, 0]))).toBeUndefined(); // ICO
  });
});

describe('drafts', () => {
  it('guesses the adapter from tokens', () => {
    expect(guessAdapter(['<div class="fui-FluentProvider fui-FluentProviderr0">'])).toBe('fluent');
    expect(guessAdapter([':root{--colorNeutralBackground1:#fff;--colorNeutralForeground1:#000}'])).toBe('fluent');
    expect(guessAdapter([':root{--gm3-sys-color-primary:#0b57d0;--gm3-sys-color-surface:#fff}'])).toBe('material');
    expect(guessAdapter(['.a{color:var(--mat-sys-primary)}'])).toBe('material');
    expect(guessAdapter(['body{color:red}'])).toBe('generic');
  });

  it('makes ids, names and categories', () => {
    expect(slugifyId('Café Crème & Co.')).toBe('cafe-creme-and-co');
    expect(slugifyId('---')).toBe('');
    expect(idFromHost('app.fastmail.com')).toBe('fastmail');
    expect(idFromHost('www.notion.so')).toBe('notion');
    expect(idFromHost('messages.google.com')).toBe('messages-google');
    expect(cleanTitle('Inbox (3) – Fastmail')).toBe('Fastmail');
    expect(cleanTitle('(12) Discord')).toBe('Discord');
    expect(guessCategories('Fastmail')).toEqual(['Network', 'Email']);
    expect(guessCategories('Thing', ['social'])).toEqual(['Network', 'Chat']);
    expect(guessCategories('Thing')).toBeUndefined();
    expect(cleanStartUrl('https://a.example/x?utm_source=pwa&keep=1#')).toBe('https://a.example/x?keep=1');
  });

  it('builds a draft from a manifest', () => {
    const head = parseHtmlHead(PAGE, 'https://www.fastmail.com/app/');
    const manifest = parseManifest(MANIFEST, head.manifestUrl!, 'https://www.fastmail.com/app/')!;
    const r = buildDraft({ inputUrl: 'https://fastmail.com/', finalUrl: 'https://www.fastmail.com/app/', head, manifest, sniff: [PAGE] });
    expect(r.draft).toEqual({
      id: 'fastmail',
      name: 'Fastmail',
      url: 'https://www.fastmail.com/app/mail/',
      domains: ['www.fastmail.com'],
      description: 'Fast, private email',
      themeColor: '#123abc',
      categories: ['Network', 'Email'],
      icon: 'https://www.fastmail.com/app/icons/icon-192.png',
    });
    expect(r.adapterReason).toBe('default');
    expect(r.warnings).toEqual([]);
  });

  it('uses overrides and the page title when there is no manifest', () => {
    const head = parseHtmlHead('<title>Board | Acme Tracker</title><link rel="icon" href="/i.svg">', 'https://track.acme.dev/b/1');
    const r = buildDraft({ inputUrl: 'https://track.acme.dev/b/1', finalUrl: 'https://track.acme.dev/b/1', head, overrides: { adapter: 'material' } });
    expect(r.draft).toMatchObject({ id: 'board', name: 'Board', url: 'https://track.acme.dev/b/1', domains: ['track.acme.dev'], adapters: ['material'], icon: 'https://track.acme.dev/i.svg' });
    expect(r.adapterReason).toBe('override');
    expect(r.warnings.join()).toMatch(/no web app manifest/);
    const named = buildDraft({ inputUrl: 'https://track.acme.dev/', head, overrides: { id: 'acme', name: 'Acme' } });
    expect(named.draft).toMatchObject({ id: 'acme', name: 'Acme' });
  });

  it('ignores a sign-in page the URL redirected to', () => {
    const head = parseHtmlHead('<title>Sign in to your account</title><link rel="icon" href="/ms.png" sizes="256x256">', 'https://login.microsoftonline.com/common/oauth2');
    const r = buildDraft({ inputUrl: 'https://outlook.example.com/mail/', finalUrl: 'https://login.microsoftonline.com/common/oauth2', head });
    expect(r.draft.url).toBe('https://outlook.example.com/mail/');
    expect(r.draft.name).toBe('outlook.example.com');
    expect(r.draft.domains).toEqual(['outlook.example.com']);
    expect(r.icons).toEqual([]);
    expect(r.warnings[0]).toMatch(/sign-in page/);
  });
});

describe('discovery with an injected fetch', () => {
  const routes: Record<string, Route> = {
    'https://fastmail.com/': { redirect: 'https://www.fastmail.com/app/' },
    'https://www.fastmail.com/app/': { body: PAGE },
    'https://www.fastmail.com/app/manifest.webmanifest': { body: MANIFEST, type: 'application/manifest+json' },
    'https://www.fastmail.com/static/app.css': { body: ':root{--md-sys-color-primary:#123;--md-sys-color-surface:#fff}', type: 'text/css' },
    'https://www.fastmail.com/app/icons/icon-192.png': { body: png(192), type: 'image/png' },
    'https://www.fastmail.com/app/icons/icon-512.png': { body: new TextEncoder().encode('<html>oops</html>'), type: 'text/html' },
  };

  it('fetches the page, manifest and a stylesheet', async () => {
    const log: string[] = [];
    const d = await discoverApp('fastmail.com', { fetch: fakeFetch(routes, log) });
    expect(log).toEqual([
      'https://fastmail.com/',
      'https://www.fastmail.com/app/manifest.webmanifest',
      'https://www.fastmail.com/static/app.css',
    ]);
    expect(d.finalUrl).toBe('https://www.fastmail.com/app/');
    expect(d.draft).toMatchObject({ id: 'fastmail', url: 'https://www.fastmail.com/app/mail/', adapters: ['material'] });
    expect(d.adapterReason).toBe('sniffed');
    expect(d.manifest?.url).toBe('https://www.fastmail.com/app/manifest.webmanifest');
  });

  it('copes with a missing manifest and a failed page', async () => {
    const page = '<title>Plain</title><link rel="manifest" href="/m.json">';
    const d = await discoverApp('https://plain.example/', { fetch: fakeFetch({ 'https://plain.example/': { body: page } }) });
    expect(d.manifest).toBeUndefined();
    expect(d.draft.name).toBe('Plain');
    expect(d.warnings.join('\n')).toMatch(/could not fetch the manifest https:\/\/plain\.example\/m\.json: HTTP 404/);

    const dead = await discoverApp('https://dead.example/', { fetch: fakeFetch({}) });
    expect(dead.draft).toMatchObject({ id: 'dead', name: 'dead.example', url: 'https://dead.example/' });
    expect(dead.warnings[0]).toMatch(/could not fetch https:\/\/dead\.example\/: HTTP 404/);
  });

  it('rejects non-web URLs', async () => {
    await expect(discoverApp('ftp://x.example/', { fetch: fakeFetch({}) })).rejects.toThrow(/not a web URL/);
  });

  it('finds and downloads the first real image among icon candidates', async () => {
    const f = fakeFetch(routes);
    const icons = await discoverIcons('https://fastmail.com/', { fetch: f });
    expect(icons[0]!.src).toBe('https://www.fastmail.com/app/icons/icon-192.png');
    // The 512 px "PNG" is really HTML: skipped.
    const { icon, errors } = await downloadIcon(['https://www.fastmail.com/app/icons/icon-512.png', ...icons], { fetch: f });
    expect(errors[0]).toMatch(/not a PNG or SVG/);
    expect(icon?.info).toEqual({ kind: 'png', width: 192, height: 192 });
    const svg = await downloadIcon(['data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E'], { fetch: f });
    expect(svg.icon?.info.kind).toBe('svg');
  });

  it('returns no icons for a page that redirects to sign-in', async () => {
    const f = fakeFetch({
      'https://mail.corp.example/': { redirect: 'https://login.microsoftonline.com/x' },
      'https://login.microsoftonline.com/x': { body: '<link rel="icon" href="/ms.png" sizes="256x256">' },
    });
    expect(await discoverIcons('https://mail.corp.example/', { fetch: f })).toEqual([]);
  });
});

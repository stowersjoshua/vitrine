/**
 * Theme CSS: computed here, injected by the preload in every frame.
 *
 * CSS = buildCss(themeContext(app, theme, palette, overrides))   (base glass + adapters)
 *     + the app's user CSS files (read from disk)
 *     + app.inlineCss
 *
 * `webContents.insertCSS` reaches only the main frame and WebFrameMain has no insertCSS
 * (research contradiction #10), so the preload runs in every frame
 * (nodeIntegrationInSubFrames) and inserts the sheet itself with cssOrigin 'user'.
 *
 * IPC:
 *   vitrine:css          invoke, renderer → main   → { css, version }
 *   vitrine:css-update   main → every frame        { css, version }
 *   vitrine:css-applied  renderer → main           (optional ack after the first insertCSS)
 *
 * First paint: the window is shown only once its main frame has the theme CSS
 * ({@link Theming.firstCss}, waited on in window.ts, at most 1.5 s), and that CSS is never
 * empty: the constructor builds it synchronously from the palette these settings produced last
 * time (`cacheDir()/last-palette.json`, src/core/palette/cache.ts) or else the built-in
 * fallback, so a slow palette source (a portal that hangs) only recolours the page later.
 * A request is answered at once, or after at most {@link FIRST_CSS_WAIT_MS} while the real
 * palette is still loading, which avoids a recolour when it is about to arrive. A portal that
 * times out is retried once after {@link PORTAL_RETRY_MS}; its stand-in palette is not cached.
 *
 * Colour scheme: `nativeTheme.themeSource` follows the palette's scheme, so the page's
 * `prefers-color-scheme` agrees with the glass it is painted on. Sites that follow the system
 * (Google Messages' public pages, Teams and Outlook when set to follow the OS) then render
 * their own dark or light variant, and whatever text colour the adapters don't remap still
 * contrasts with the glass. With theming off it is left to the system.
 *
 * Live reload: the palette's source files, the config file and the user CSS files are watched
 * through their *directories* (editors and matugen replace files atomically, which a file
 * watch would miss), debounced 150 ms; a missing directory is watched through its nearest
 * existing ancestor until it appears, and symlinked files are watched at their target too.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ipcMain, nativeTheme, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { loadConfig, resolveApp } from '../core/config';
import { buildCss, themeContext } from '../core/theme';
import { builtinPalette, loadPalette, readCachedPalette, writeCachedPalette } from '../core/palette';
import { configFile, expandHome } from '../core/paths';
import type { Palette } from '../core/types';
import type { AppContext, ThemingService } from './context';
import { clampOpacity, debounce, errorMessage, withTimeout, type Debounced } from './util';

export const CSS_CHANNELS = Object.freeze({ get: 'vitrine:css', update: 'vitrine:css-update', applied: 'vitrine:css-applied' });

/** How long a CSS request waits for a palette that is still loading before taking the stand-in. */
export const FIRST_CSS_WAIT_MS = 250;
/** After serving the first CSS without an ack from the preload, assume it is painted after this long. */
export const CSS_PAINT_GRACE_MS = 100;
/** A portal that timed out at start-up gets one more try after this long. */
export const PORTAL_RETRY_MS = 5000;

export interface CssPayload {
  css: string;
  version: number;
}

function absolute(p: string): string {
  return path.resolve(expandHome(p));
}

function exists(p: string): boolean {
  try {
    fs.statSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * For a file that should be watched, the (directory, basename) pairs to watch: its own
 * directory, or the nearest existing ancestor and the path component that will appear in it;
 * plus the same for a symlink's target.
 */
export function watchTargets(file: string): [string, string][] {
  const out: [string, string][] = [];
  const add = (f: string) => {
    let dir = path.dirname(f);
    let name = path.basename(f);
    while (!exists(dir)) {
      const parent = path.dirname(dir);
      if (parent === dir) return;
      name = path.basename(dir);
      dir = parent;
    }
    out.push([dir, name]);
  };
  add(file);
  try {
    if (fs.lstatSync(file).isSymbolicLink()) add(fs.realpathSync(file));
  } catch {
    /* missing file: the directory watch covers its creation */
  }
  return out;
}

export class Theming implements ThemingService {
  private palette: Palette | null = null;
  private css = '';
  /** Extra CSS for top-level documents only. */
  private topOnly = '';
  private version = 0;
  private glassOn = true;
  private opacityOverride: number | undefined;
  private readonly watchers = new Map<string, fs.FSWatcher>();
  private readonly watchedNames = new Map<string, Set<string>>();
  private paletteWatch: string[] = [];
  private readonly reloadSoon: Debounced;
  private running: Promise<void> | null = null;
  private pending: (() => Promise<void>) | null = null;
  private disposed = false;
  /** The real palette has loaded (until then `palette` is the cached or built-in stand-in). */
  private loaded = false;
  /** The stand-in came from the on-disk cache (better than the built-in on a portal timeout). */
  private fromCache = false;
  private portalRetried = false;
  private retryTimer: NodeJS.Timeout | undefined;
  private firstCssDone: ((how: 'applied' | 'served') => void) | null = null;
  private graceTimer: NodeJS.Timeout | undefined;
  /** Resolves when the first palette load finished (successfully or not). */
  readonly ready: Promise<void>;
  /**
   * Resolves when the main window's top frame has its first theme CSS: on the preload's ack, or
   * {@link CSS_PAINT_GRACE_MS} after the CSS was served when no ack comes.
   */
  readonly firstCss: Promise<'applied' | 'served'>;

  constructor(private readonly ctx: AppContext) {
    this.reloadSoon = debounce(() => void this.reload('file change'), 150);
    this.firstCss = new Promise((resolve) => {
      this.firstCssDone = (how) => {
        this.firstCssDone = null;
        if (this.graceTimer) clearTimeout(this.graceTimer);
        resolve(how);
      };
    });
    this.palette = this.standInPalette();
    this.rebuild();
    this.ready = this.serialize(() => this.load(false)).catch(() => undefined);
  }

  /** The palette to paint with before the real one has loaded: the cached one, else the built-in. */
  private standInPalette(): Palette | null {
    const theme = this.ctx.config.theme;
    try {
      const cached = readCachedPalette(theme);
      if (cached) {
        this.fromCache = true;
        this.ctx.log.debug(`theme: starting with the cached palette (${cached.source})`);
        return cached;
      }
      return builtinPalette(theme.fallback, theme.scheme, []);
    } catch (err) {
      this.ctx.log.warn('theme: no stand-in palette', err);
      return null;
    }
  }

  // ---- ThemingService -----------------------------------------------------------------

  get glass(): boolean {
    return this.glassOn;
  }

  get opacity(): number {
    return this.opacityOverride ?? this.ctx.spec.opacity ?? this.ctx.config.theme.opacity;
  }

  get paletteSource(): string {
    if (!this.palette) return 'loading';
    return this.loaded ? this.palette.source : `${this.palette.source} (still loading)`;
  }

  setGlass(on: boolean): void {
    if (this.glassOn === on) return;
    this.glassOn = on;
    this.ctx.log.info(`glass ${on ? 'on' : 'off'}`);
    this.rebuild();
    this.ctx.changed('glass');
  }

  toggleGlass(): boolean {
    this.setGlass(!this.glassOn);
    return this.glassOn;
  }

  setOpacity(opacity: number | undefined): number {
    this.opacityOverride = opacity === undefined ? undefined : (clampOpacity(opacity) ?? undefined);
    this.ctx.log.info(`opacity override ${this.opacityOverride ?? 'cleared'}`);
    if (!this.glassOn) this.setGlass(true); // changing the opacity implies wanting glass
    else this.rebuild();
    return this.opacity;
  }

  reload(reason: string): Promise<void> {
    return this.serialize(() => this.load(true, reason)).catch((err) => this.ctx.log.error('theme: reload failed', err));
  }

  // ---- IPC ----------------------------------------------------------------------------

  install(): void {
    ipcMain.handle(CSS_CHANNELS.get, async (e: IpcMainInvokeEvent): Promise<CssPayload> => {
      if (!this.trusted(e)) return { css: '', version: -1 };
      // Never hold a page for a slow palette source: the stand-in CSS is ready, and the
      // finished load is pushed to every frame anyway.
      if (!this.loaded) {
        await withTimeout(this.ready, FIRST_CSS_WAIT_MS).catch(() =>
          this.ctx.log.once('css-slow', 'info', `theme: palette still loading after ${FIRST_CSS_WAIT_MS} ms; serving the ${this.fromCache ? 'cached' : 'built-in'} palette meanwhile`),
        );
      }
      const top = this.isTopFrame(e);
      const payload = this.payload(top);
      if (top && this.isMain(e.sender) && this.firstCssDone && !this.graceTimer) {
        this.graceTimer = setTimeout(() => this.firstCssDone?.('served'), CSS_PAINT_GRACE_MS);
      }
      return payload;
    });
    // Optional ack from the preload once its first insertCSS ran: show the window right away.
    ipcMain.on(CSS_CHANNELS.applied, (e: IpcMainEvent) => {
      if (this.trusted(e) && this.isMain(e.sender) && this.isTopFrame(e)) this.firstCssDone?.('applied');
    });
  }

  private isTopFrame(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
    try {
      return e.senderFrame ? e.senderFrame.parent === null : true;
    } catch {
      return true; // frame gone
    }
  }

  private isMain(sender: WebContents): boolean {
    const w = this.ctx.liveWindow();
    return w !== null && w.webContents === sender;
  }

  private trusted(e: { sender: WebContents }): boolean {
    const wins = [this.ctx.liveWindow(), this.ctx.aboutWin];
    return wins.some((w) => w !== null && !w.isDestroyed() && w.webContents === e.sender);
  }

  /** The CSS for a frame: top-level documents also get {@link topOnly}. */
  private payload(topLevel: boolean): CssPayload {
    return { css: topLevel && this.topOnly ? `${this.topOnly}\n${this.css}` : this.css, version: this.version };
  }

  /** Send the current CSS to every frame of our windows. */
  push(): void {
    let frames = 0;
    for (const w of [this.ctx.liveWindow(), this.ctx.aboutWin]) {
      if (!w || w.isDestroyed()) continue;
      let all;
      try {
        all = w.webContents.mainFrame.framesInSubtree;
      } catch {
        continue;
      }
      for (const f of all) {
        try {
          if (f.detached || f.isDestroyed()) continue;
          f.send(CSS_CHANNELS.update, this.payload(f.parent === null));
          frames++;
        } catch {
          /* frame went away mid-iteration */
        }
      }
    }
    this.ctx.log.debug(`theme: pushed CSS v${this.version} (${this.css.length} chars) to ${frames} frame(s)`);
  }

  // ---- Loading and building -----------------------------------------------------------

  /** Run loads one at a time; a request during a load runs once after it (latest wins). */
  private serialize(task: () => Promise<void>): Promise<void> {
    this.pending = task;
    if (this.running) return this.running;
    this.running = (async () => {
      try {
        while (this.pending && !this.disposed) {
          const next = this.pending;
          this.pending = null;
          await next();
        }
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async load(rereadConfig: boolean, reason = 'startup'): Promise<void> {
    if (this.disposed) return;
    const log = this.ctx.log;
    if (rereadConfig) {
      const { config, warnings } = loadConfig();
      for (const w of warnings) log.once(`config:${w}`, 'warn', `config: ${w}`);
      try {
        this.ctx.spec = resolveApp(config, this.ctx.id);
        this.ctx.config = config;
        this.ctx.changed('spec');
      } catch (err) {
        log.warn(`config reload: ${errorMessage(err).split('\n')[0]} Keeping the previous settings.`);
      }
    }
    try {
      const theme = this.ctx.config.theme;
      const result = await loadPalette(theme);
      this.paletteWatch = Array.isArray(result.watch) ? result.watch : [];
      for (const w of result.warnings ?? []) log.once(`palette:${w}`, 'warn', `palette: ${w}`);
      if (result.timedOut) {
        // A hanging portal gave the built-in stand-in. Keep a cached palette instead of
        // downgrading to it, don't cache it, and try once more a little later.
        if (!(this.fromCache && !this.loaded)) this.palette = result.palette;
        log.info(`theme: portal timed out; using ${this.palette?.source ?? 'no palette'} for now (${reason})`);
        if (!this.portalRetried && !this.disposed) {
          this.portalRetried = true;
          this.retryTimer = setTimeout(() => void this.reload('portal retry'), PORTAL_RETRY_MS);
          this.retryTimer.unref?.();
        }
      } else {
        this.palette = result.palette;
        this.fromCache = false;
        writeCachedPalette(theme, result.palette);
        log.info(`theme: palette from ${result.palette.source} (${reason})`);
      }
      this.loaded = true;
    } catch (err) {
      // loadPalette never throws by contract; keep the previous palette if it does anyway.
      log.error('theme: palette load failed', err);
    }
    this.rebuild();
    this.updateWatches();
  }

  /** Recompute the CSS from the cached palette and push it if it changed. */
  rebuild(): void {
    const { spec, config, log } = this.ctx;
    const parts: string[] = [];
    // With theming off the window is still transparent, so a page that leaves its root
    // background unset (relying on the browser's white canvas) would be see-through. This
    // user-origin, non-!important rule only applies where the site sets no html background,
    // and only in top-level documents (iframes are transparent by design).
    const topOnly = spec.theming === false ? '/* vitrine: theming off */\nhtml { background-color: Canvas; }' : '';
    if (this.palette) {
      try {
        const overrides = !this.glassOn ? { opacity: 1 } : this.opacityOverride !== undefined ? { opacity: this.opacityOverride } : undefined;
        const base = buildCss(themeContext(spec, config.theme, this.palette, overrides));
        if (base) parts.push(base);
      } catch (err) {
        log.error('theme: CSS generation failed', err);
      }
    }
    for (const f of spec.css) {
      const p = absolute(f);
      try {
        parts.push(`/* vitrine: ${path.basename(p)} */\n${fs.readFileSync(p, 'utf8')}`);
      } catch (err) {
        log.once(`css:${p}:${(err as NodeJS.ErrnoException).code ?? ''}`, 'warn', `theme: cannot read CSS file ${p}`, err);
      }
    }
    if (spec.inlineCss) parts.push(`/* vitrine: inline-css */\n${spec.inlineCss}`);
    this.applyScheme(spec.theming === false || !this.palette ? 'system' : this.palette.scheme);
    const css = parts.join('\n');
    if (css === this.css && topOnly === this.topOnly) return;
    this.css = css;
    this.topOnly = topOnly;
    this.version++;
    this.push();
  }

  /** Make `prefers-color-scheme` match the palette (see the header). */
  private applyScheme(source: 'system' | 'dark' | 'light'): void {
    try {
      if (nativeTheme.themeSource === source) return;
      nativeTheme.themeSource = source;
      this.ctx.log.debug(`theme: prefers-color-scheme follows ${source}`);
    } catch (err) {
      this.ctx.log.once('native-theme', 'warn', 'theme: could not set the colour scheme', err);
    }
  }

  private updateWatches(): void {
    if (this.disposed) return;
    const files = new Set<string>();
    if (this.ctx.config.theme.watch) for (const f of this.paletteWatch) files.add(absolute(f));
    files.add(this.ctx.config.path ?? configFile());
    for (const f of this.ctx.spec.css) files.add(absolute(f));

    const byDir = new Map<string, Set<string>>();
    for (const f of files) {
      for (const [dir, name] of watchTargets(f)) {
        let names = byDir.get(dir);
        if (!names) byDir.set(dir, (names = new Set()));
        names.add(name);
      }
    }
    for (const [dir, w] of this.watchers) {
      if (byDir.has(dir)) continue;
      w.close();
      this.watchers.delete(dir);
      this.watchedNames.delete(dir);
    }
    for (const [dir, names] of byDir) {
      this.watchedNames.set(dir, names);
      if (this.watchers.has(dir)) continue;
      try {
        const w = fs.watch(dir, { persistent: false }, (_event, filename) => {
          const watched = this.watchedNames.get(dir);
          if (filename === null || watched?.has(String(filename))) this.reloadSoon();
        });
        w.on('error', (err) => {
          this.ctx.log.warn(`theme: watcher for ${dir} failed`, err);
          w.close();
          this.watchers.delete(dir);
        });
        this.watchers.set(dir, w);
        this.ctx.log.debug(`theme: watching ${dir} for ${[...names].join(', ')}`);
      } catch (err) {
        this.ctx.log.once(`watch:${dir}`, 'warn', `theme: cannot watch ${dir}; live reload is off for it`, err);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.reloadSoon.cancel();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.graceTimer) clearTimeout(this.graceTimer);
    for (const w of this.watchers.values()) {
      try {
        w.close();
      } catch {
        /* ignore */
      }
    }
    this.watchers.clear();
  }
}

/**
 * Runtime state of the one app this process runs, shared by the main-process modules.
 * Modules read `ctx.spec` on every use (not once at setup), so a config reload that changes
 * domains, permissions or CSS takes effect without restarting.
 */
import { EventEmitter } from 'node:events';
import type { BrowserWindow, Session } from 'electron';
import type { AppSpec, VitrineConfig } from '../core/types';
import type { Logger } from './log';

/** Services modules expose to each other through the context (set up in main.ts). */
export interface ThemingService {
  readonly glass: boolean;
  /** Effective outer-glass opacity right now (override ?? app ?? theme default). */
  readonly opacity: number;
  readonly paletteSource: string;
  setGlass(on: boolean): void;
  toggleGlass(): boolean;
  /** Set (or with undefined, clear) the session opacity override. Returns the effective opacity. */
  setOpacity(opacity: number | undefined): number;
  /** Re-read config and palette, rebuild and push the CSS. */
  reload(reason: string): Promise<void>;
}

export interface InspectService {
  run(): Promise<import('../core/control').InspectReport>;
}

export interface AppContextInit {
  id: string;
  spec: AppSpec;
  config: VitrineConfig;
  log: Logger;
  session: Session;
  userAgent: string;
  devtools: boolean;
}

export type ContextEvent = 'unread' | 'glass' | 'dnd' | 'spec';

export class AppContext extends EventEmitter {
  readonly id: string;
  spec: AppSpec;
  config: VitrineConfig;
  readonly log: Logger;
  readonly session: Session;
  readonly userAgent: string;
  readonly startedAt = Date.now();
  /** Opened with --devtools. */
  readonly devtools: boolean;

  win: BrowserWindow | null = null;
  aboutWin: BrowserWindow | null = null;
  unread: number | null = null;
  dnd = false;
  quitting = false;
  /** When the user last activated us from outside (notification click, tray click), ms. */
  lastActivation = 0;
  /**
   * How pages raised notifications, for the inspector (research §13: unknown per site).
   * `suppressed`: hidden by do-not-disturb; `throttled`: held back by the rate limit.
   */
  readonly notificationCounts = { window: 0, serviceWorker: 0, suppressed: 0, throttled: 0 };

  theming: ThemingService | null = null;
  inspector: InspectService | null = null;
  /** Tray exists and is showing (keepAlive hides on close only makes sense with a way back). */
  hasTray = false;

  constructor(init: AppContextInit) {
    super();
    this.id = init.id;
    this.spec = init.spec;
    this.config = init.config;
    this.log = init.log;
    this.session = init.session;
    this.userAgent = init.userAgent;
    this.devtools = init.devtools;
  }

  /** The main window, if it still exists. */
  liveWindow(): BrowserWindow | null {
    const w = this.win;
    return w && !w.isDestroyed() ? w : null;
  }

  changed(what: ContextEvent): void {
    this.emit('changed', what);
  }

  setDnd(on: boolean): void {
    if (this.dnd === on) return;
    this.dnd = on;
    this.log.info(`do not disturb ${on ? 'on' : 'off'}`);
    this.changed('dnd');
  }

  /** Unread from the page title. */
  private titleUnread: number | null = null;
  /** Unread from the app's badge element (spec.badgeSelector); undefined while it isn't on the page. */
  private elementUnread: number | null | undefined = undefined;

  setUnread(count: number | null): void {
    if (this.unread === count) return;
    this.unread = count;
    this.changed('unread');
  }

  /** The title's count. Used unless the badge element is on the page. */
  setTitleUnread(count: number | null): void {
    this.titleUnread = count;
    this.setUnread(this.elementUnread !== undefined ? this.elementUnread : count);
  }

  /** The badge element's count, or undefined when the element is gone (the title counts again). */
  setElementUnread(count: number | null | undefined): void {
    this.elementUnread = count;
    this.setUnread(count !== undefined ? count : this.titleUnread);
  }
}

/**
 * Offline recovery for the main window (see core/offline.ts): while the page title matches the
 * app's `offline-title` and its site answers, reload the page, waiting longer after each try.
 * Nothing happens while the network is down; the page is only reloaded once the site answers.
 */
import { net, type WebContents } from 'electron';
import { compileOfflineTitle, OFFLINE_CHECK_MS, OFFLINE_PROBE_TIMEOUT_MS, offlineRetryDelay } from '../core/offline';
import type { AppContext } from './context';
import { sanitizeLogText } from './log';

export function attachOfflineRecovery(ctx: AppContext, wc: WebContents): void {
  const pattern = ctx.spec.offlineTitle ? compileOfflineTitle(ctx.spec.offlineTitle) : null;
  if (!pattern) return;
  const host = new URL(ctx.spec.url).host;
  let tried = 0;
  let timer: NodeJS.Timeout | null = null;
  let checking = false;

  const offline = (): boolean => !wc.isDestroyed() && pattern.test(wc.getTitle());
  const clear = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const schedule = (ms: number): void => {
    clear();
    timer = setTimeout(() => void attempt(), ms);
  };

  // Does the site answer? Any HTTP response counts; only a network error doesn't. A plain
  // request from the main process: the page's service worker (the source of the stale page)
  // isn't involved.
  async function reachable(): Promise<boolean> {
    if (!net.isOnline()) return false;
    try {
      await ctx.session.fetch(ctx.spec.url, {
        method: 'HEAD',
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(OFFLINE_PROBE_TIMEOUT_MS),
      });
      return true;
    } catch {
      return false;
    }
  }

  async function attempt(): Promise<void> {
    timer = null;
    if (checking || ctx.quitting) return;
    checking = true;
    try {
      if (!offline()) return evaluate();
      if (!(await reachable())) return schedule(OFFLINE_CHECK_MS);
      if (!offline()) return evaluate();
      tried++;
      ctx.log.info(`page says it is offline ("${sanitizeLogText(wc.getTitle())}") but ${host} answers: reloading (try ${tried})`);
      wc.reload();
    } finally {
      checking = false;
    }
  }

  function evaluate(): void {
    if (wc.isDestroyed()) return;
    if (offline()) {
      if (!timer && !checking) schedule(offlineRetryDelay(tried));
    } else {
      if (tried > 0) ctx.log.info(`page is back online after ${tried} reload${tried === 1 ? '' : 's'}`);
      tried = 0;
      clear();
    }
  }

  wc.on('page-title-updated', () => evaluate());
  wc.on('did-finish-load', () => evaluate());
  wc.once('destroyed', clear);
}

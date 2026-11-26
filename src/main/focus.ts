/**
 * Raise the app window.
 *
 * On niri, `win.focus()` from a tray or notification click is ignored: the xdg-activation
 * token carries a stale serial because the pointer is on Waybar or the notification popup
 * (research §7). niri IPC `FocusWindow` is a compositor action and always works, so it is
 * the primary path whenever `NIRI_SOCKET` is set. The Wayland client is the browser process,
 * so our own pid identifies our windows; the app-id `vitrine-<id>` is the fallback.
 *
 * Elsewhere, `show()` + `focus()`.
 */
import type { BrowserWindow } from 'electron';
import { wmClass } from '../core/desktop';
import { focusWindow, listWindows, niriSocketPath } from '../core/niri-ipc';
import type { Logger } from './log';
import { pickMainWindow } from './util';

export interface FocusOptions {
  /** App id (for the `vitrine-<id>` app-id fallback). */
  id: string;
  log?: Logger;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Never rejects. Resolves true when niri confirmed the focus. */
export async function focusAppWindow(win: BrowserWindow | null, opts: FocusOptions): Promise<boolean> {
  if (!win || win.isDestroyed()) return false;
  const log = opts.log;
  const wasHidden = !win.isVisible();
  try {
    // A keep-alive window hidden to the tray is unmapped: map it again first.
    if (wasHidden) win.show();
    if (win.isMinimized()) win.restore();
  } catch (err) {
    log?.warn('focus: could not show the window', err);
  }

  if (niriSocketPath()) {
    const appId = wmClass(opts.id);
    // A window that was just mapped takes a moment to appear in niri's window list.
    const attempts = wasHidden ? 6 : 2;
    for (let i = 0; i < attempts; i++) {
      try {
        const windows = await listWindows({ timeoutMs: 1000 });
        const target = pickMainWindow(windows, { pid: process.pid, appId, title: win.isDestroyed() ? undefined : win.getTitle() });
        if (target) {
          if (!target.is_focused) await focusWindow(target.id, { timeoutMs: 1000 });
          log?.debug(`focus: niri FocusWindow ${target.id}`);
          return true;
        }
      } catch (err) {
        log?.once('niri-focus', 'warn', 'focus: niri IPC failed, falling back to win.focus()', err);
        break;
      }
      await sleep(80);
    }
    log?.debug('focus: no matching niri window; falling back to win.focus()');
  }

  try {
    if (!win.isDestroyed()) {
      win.show();
      win.focus();
    }
  } catch (err) {
    log?.warn('focus: win.focus() failed', err);
  }
  return false;
}

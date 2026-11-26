/** Which apps are running: a niri window with their app-id, or an answer on their control socket. */
import { appIdFromWmClass } from '../core/desktop';
import { listWindows, niriSocketPath } from '../core/niri-ipc';
import { probeStatus } from './control-client';
import type { CliContext } from './context';

/** `window`: niri shows a window; `hidden`: only the control socket answers (tray, or no niri); `no`: not running. */
export type RunningState = 'window' | 'hidden' | 'no';

export interface Running {
  state: RunningState;
  windows: number;
}

/** Running state of each id, asked in parallel (niri once, then the control sockets of apps without a window). */
export async function runningState(
  ctx: Pick<CliContext, 'env'>,
  ids: readonly string[],
  opts: { niriTimeoutMs?: number; socketTimeoutMs?: number } = {},
): Promise<Map<string, Running>> {
  const result = new Map<string, Running>();
  const windowCount = new Map<string, number>();
  if (niriSocketPath(ctx.env)) {
    try {
      for (const w of await listWindows({ env: ctx.env, timeoutMs: opts.niriTimeoutMs ?? 800 })) {
        const id = w.app_id ? appIdFromWmClass(w.app_id) : null;
        if (id) windowCount.set(id, (windowCount.get(id) ?? 0) + 1);
      }
    } catch {
      /* fall back to control sockets */
    }
  }
  await Promise.all(
    ids.map(async (id) => {
      const n = windowCount.get(id) ?? 0;
      if (n > 0) {
        result.set(id, { state: 'window', windows: n });
        return;
      }
      const status = await probeStatus(id, ctx.env, opts.socketTimeoutMs ?? 400);
      result.set(id, { state: status ? 'hidden' : 'no', windows: 0 });
    }),
  );
  return result;
}

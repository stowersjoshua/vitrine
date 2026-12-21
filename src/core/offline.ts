/**
 * Offline recovery (`offline-title`). Some sites give up for good when a load happens without a
 * network: Google Messages reloads itself the moment the laptop wakes, before Wi-Fi is back, and
 * its service worker answers with the cached shell, which says "Not connected" and never tries
 * again. While the page title says so and the site answers, Vitrine reloads the page, waiting
 * longer after each try so a page that stays offline for another reason can't loop.
 */

/** Wait before each reload, by how many reloads were already tried; the last value repeats. */
export const OFFLINE_RETRY_MS = [10_000, 60_000, 120_000, 300_000] as const;
/** While the network itself is down: how often to look again (no reload, so no back-off). */
export const OFFLINE_CHECK_MS = 15_000;
/** How long the reachability check may take. */
export const OFFLINE_PROBE_TIMEOUT_MS = 8_000;

/** The `offline-title` pattern, matched case-insensitively; null when it isn't a valid regex. */
export function compileOfflineTitle(pattern: string): RegExp | null {
  if (pattern.trim() === '') return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

/** Wait before reload number `tried + 1`. */
export function offlineRetryDelay(tried: number): number {
  const i = Math.min(Math.max(0, Math.floor(tried)), OFFLINE_RETRY_MS.length - 1);
  return OFFLINE_RETRY_MS[i]!;
}

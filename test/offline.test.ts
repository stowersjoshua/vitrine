import { describe, expect, it } from 'vitest';
import { compileOfflineTitle, OFFLINE_RETRY_MS, offlineRetryDelay } from '../src/core/offline';
import { getPreset } from '../src/presets';

describe('offline-title', () => {
  it('matches any case, and rejects an empty or broken pattern', () => {
    expect(compileOfflineTitle(' - not connected$')!.test('Messages for web - Not Connected')).toBe(true);
    expect(compileOfflineTitle('')).toBeNull();
    expect(compileOfflineTitle('   ')).toBeNull();
    expect(compileOfflineTitle('(')).toBeNull();
  });
  it('backs off after each reload and then stays at the longest wait', () => {
    expect(offlineRetryDelay(0)).toBe(10_000);
    expect(offlineRetryDelay(1)).toBe(60_000);
    expect(offlineRetryDelay(2)).toBe(120_000);
    expect(offlineRetryDelay(3)).toBe(300_000);
    expect(offlineRetryDelay(50)).toBe(OFFLINE_RETRY_MS.at(-1));
    expect(offlineRetryDelay(-1)).toBe(10_000);
    for (let i = 1; i < OFFLINE_RETRY_MS.length; i++) expect(OFFLINE_RETRY_MS[i]!).toBeGreaterThan(OFFLINE_RETRY_MS[i - 1]!);
  });
  it('Google Messages: matches its "Not Connected" title, not its normal ones', () => {
    const re = compileOfflineTitle(getPreset('google-messages')!.offlineTitle!)!;
    expect(re.test('Messages for web - Not Connected')).toBe(true);
    for (const t of ['Google Messages for web: Conversations', 'Messages for web', 'Not Connected - a contact named so']) expect(re.test(t)).toBe(false);
  });
});

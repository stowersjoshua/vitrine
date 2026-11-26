import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger, isDebugEnv } from '../src/main/log';

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-log-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const fixed = () => new Date('2026-11-26T03:00:00.000Z');

describe('createLogger', () => {
  it('writes levelled lines to <dir>/<name>.log with mode 600', () => {
    const dir = tmp();
    const log = createLogger({ dir, name: 'outlook', stderr: false, debug: false, now: fixed });
    log.info('hello');
    log.warn('careful', new Error('boom'));
    log.debug('hidden');
    const text = fs.readFileSync(path.join(dir, 'outlook.log'), 'utf8');
    expect(text).toBe('2026-11-26T03:00:00.000Z INFO  [outlook] hello\n2026-11-26T03:00:00.000Z WARN  [outlook] careful: boom\n');
    expect(fs.statSync(path.join(dir, 'outlook.log')).mode & 0o777).toBe(0o600);
  });

  it('rotates to .log.1 past maxBytes', () => {
    const dir = tmp();
    const log = createLogger({ dir, name: 'x', maxBytes: 200, stderr: false, debug: false, now: fixed });
    for (let i = 0; i < 10; i++) log.info(`line ${i} ${'.'.repeat(20)}`);
    const cur = fs.readFileSync(path.join(dir, 'x.log'), 'utf8');
    const old = fs.readFileSync(path.join(dir, 'x.log.1'), 'utf8');
    expect(Buffer.byteLength(cur)).toBeLessThanOrEqual(200);
    expect(cur).toContain('line 9');
    expect(old.length).toBeGreaterThan(0);
  });

  it('logs once per key and includes debug lines when enabled', () => {
    const dir = tmp();
    const log = createLogger({ dir, name: 'y', stderr: false, debug: true, now: fixed });
    log.once('k', 'warn', 'first');
    log.once('k', 'warn', 'second');
    log.debug('visible');
    const text = fs.readFileSync(path.join(dir, 'y.log'), 'utf8');
    expect(text).toContain('first');
    expect(text).not.toContain('second');
    expect(text).toContain('DEBUG [y] visible');
  });

  it('never throws when the directory is unusable', () => {
    const dir = tmp();
    const file = path.join(dir, 'not-a-dir');
    fs.writeFileSync(file, '');
    const orig = process.stderr.write.bind(process.stderr);
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      const log = createLogger({ dir: path.join(file, 'logs'), name: 'z', stderr: false });
      expect(() => log.error('still fine')).not.toThrow();
      expect(log.file).toBeUndefined();
    } finally {
      process.stderr.write = orig;
    }
  });

  it('reads VITRINE_DEBUG', () => {
    expect(isDebugEnv({ VITRINE_DEBUG: '1' })).toBe(true);
    expect(isDebugEnv({ VITRINE_DEBUG: '0' })).toBe(false);
    expect(isDebugEnv({})).toBe(false);
  });
});

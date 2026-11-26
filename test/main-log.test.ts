import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger, isDebugEnv, sanitizeLogText } from '../src/main/log';
import { envFlag } from '../src/core/env';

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

  it('reads VITRINE_DEBUG like the CLI does (envFlag): "", 0, false, no and off are off', () => {
    for (const v of ['', '0', 'false', 'FALSE', 'no', 'No', 'off', ' off ']) {
      expect(isDebugEnv({ VITRINE_DEBUG: v }), JSON.stringify(v)).toBe(false);
      expect(envFlag('VITRINE_DEBUG', { VITRINE_DEBUG: v }), JSON.stringify(v)).toBe(false);
    }
    for (const v of ['1', 'true', 'yes', 'on', 'verbose', '2']) {
      expect(isDebugEnv({ VITRINE_DEBUG: v }), v).toBe(true);
      expect(envFlag('VITRINE_DEBUG', { VITRINE_DEBUG: v }), v).toBe(true);
    }
    expect(envFlag('VITRINE_DEBUG', {})).toBe(false);
  });
});

describe('first-run review #12 and security I1', () => {
  it('does not mirror into stderr when stderr is the log file (VITRINE_DEBUG=1 wrote every line twice)', () => {
    const dir = tmp();
    const file = path.join(dir, 'app.log');
    fs.writeFileSync(file, '');
    const fd = fs.openSync(file, 'a');
    try {
      const stream = { write: (line: string) => fs.writeSync(fd, line) };
      const log = createLogger({ dir, name: 'app', stderr: true, debug: true, now: fixed, stderrFd: fd, stderrStream: stream });
      log.info('once');
      log.debug('twice?');
      const text = fs.readFileSync(file, 'utf8');
      expect(text.match(/once/g)).toHaveLength(1);
      expect(text.match(/twice\?/g)).toHaveLength(1);
    } finally {
      fs.closeSync(fd);
    }
  });

  it('still mirrors when stderr is another file (the launcher\'s <id>.stdio.log)', () => {
    const dir = tmp();
    const other = path.join(dir, 'app.stdio.log');
    const fd = fs.openSync(other, 'a');
    try {
      const stream = { write: (line: string) => fs.writeSync(fd, line) };
      const log = createLogger({ dir, name: 'app', stderr: true, debug: false, now: fixed, stderrFd: fd, stderrStream: stream });
      log.warn('hello');
      expect(fs.readFileSync(other, 'utf8')).toContain('WARN  [app] hello');
      expect(fs.readFileSync(path.join(dir, 'app.log'), 'utf8')).toContain('WARN  [app] hello');
    } finally {
      fs.closeSync(fd);
    }
  });

  it('neutralises newlines, control and bidi characters in page-controlled text', () => {
    expect(sanitizeLogText('a\nb\r\nc')).toBe('a\\nb\\r\\nc');
    expect(sanitizeLogText('x\u001b[31my\u202ez\u2028')).toBe('x\\u001b[31my\\u202ez\\u2028');
    expect(sanitizeLogText('tab\there')).toBe('tab here');
    expect(sanitizeLogText('é ✓ 日本')).toBe('é ✓ 日本');
    expect(sanitizeLogText('x'.repeat(10), 4)).toBe('xxxx…');
    const dir = tmp();
    const log = createLogger({ dir, name: 'z', stderr: false, debug: false, now: fixed });
    log.warn(`page error: ${sanitizeLogText('boom\n2026-11-26T03:00:00.000Z ERROR [z] forged')}`);
    const lines = fs.readFileSync(path.join(dir, 'z.log'), 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(1);
  });

  it('never lets a carriage return rewrite the start of a line', () => {
    const dir = tmp();
    const log = createLogger({ dir, name: 'cr', stderr: false, debug: false, now: fixed });
    log.info('ok\rERROR fake');
    expect(fs.readFileSync(path.join(dir, 'cr.log'), 'utf8')).toBe('2026-11-26T03:00:00.000Z INFO  [cr] ok\\rERROR fake\n');
  });
});

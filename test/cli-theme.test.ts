import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCli } from '../src/cli/index';
import { makeContext, type CliContext } from '../src/cli/context';
import { contrast, grade, PALETTE_ROWS, renderPalette } from '../src/cli/commands/theme';
import { makeStyle } from '../src/cli/style';
import { BUILTIN_PALETTES } from '../src/core/palette/index';

let tmp: string;

function sink() {
  const chunks: string[] = [];
  return {
    isTTY: false,
    write(s: string) {
      chunks.push(s);
      return true;
    },
    get text() {
      return chunks.join('');
    },
  };
}

function ctxWith(over: Partial<CliContext> = {}) {
  const stdout = sink();
  const stderr = sink();
  const ctx = makeContext({
    env: { HOME: path.join(tmp, 'home'), VITRINE_HOME: path.join(tmp, 'vh'), PATH: '', NO_COLOR: '1' },
    stdout,
    stderr,
    stdinIsTTY: false,
    which: () => undefined,
    root: path.resolve(__dirname, '..'),
    mode: 'node',
    ...over,
  });
  return { ctx, stdout, stderr };
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-theme-'));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('contrast', () => {
  it('computes WCAG ratios and grades', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#777777')).toBeCloseTo(1, 5);
    expect(grade(7.1)).toBe('AAA');
    expect(grade(4.6)).toBe('AA');
    expect(grade(3.2)).toBe('AA large');
    expect(grade(2)).toBe('low');
  });
});

describe('vitrine theme', () => {
  const palette = Object.values(BUILTIN_PALETTES)[0]!;

  it('renders every role as a swatch row', () => {
    const plain = renderPalette(palette, makeStyle({ isTTY: false, write() {} }, {}));
    expect(plain.split('\n')).toHaveLength(PALETTE_ROWS.length);
    expect(plain).toMatch(/^ {2} Aa  primary\s+#[0-9a-f]{6}\s+ Aa  onPrimary\s+#[0-9a-f]{6}\s+\d+\.\d:1 (AAA|AA|AA large|low)$/m);
    const coloured = renderPalette(palette, makeStyle({ isTTY: true, write() {} }, {}));
    expect(coloured).toContain('\x1b[48;2;');
  });

  it('shows the palette, JSON and CSS', async () => {
    const show = ctxWith();
    expect(await runCli(['theme', '--source', 'builtin'], show.ctx)).toBe(0);
    expect(show.stdout.text).toMatch(/^Palette {2}builtin:/);
    expect(show.stdout.text).toContain('surfaceContainerHighest');

    const json = ctxWith();
    expect(await runCli(['theme', '--json', '--source', 'builtin'], json.ctx)).toBe(0);
    const p = JSON.parse(json.stdout.text) as Record<string, string>;
    expect(p.primary).toMatch(/^#[0-9a-f]{6}$/);
    expect(p.source).toMatch(/^builtin:/);

    const css = ctxWith();
    expect(await runCli(['theme', '--css', 'outlook', '--source', 'builtin'], css.ctx)).toBe(0);
    expect(css.stdout.text.length).toBeGreaterThan(100);

    const unknown = ctxWith();
    expect(await runCli(['theme', '--css', 'nope', '--source', 'builtin'], unknown.ctx)).toBe(1);
    expect(unknown.stderr.text).toContain('Unknown app "nope"');
  });
});

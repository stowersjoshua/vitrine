import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const css = fs.readFileSync(path.resolve(__dirname, '..', 'assets', 'lab', 'lab.css'), 'utf8');

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no rule for ${selector}`);
  const out: Record<string, string> = {};
  for (const decl of m[1]!.replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
    const i = decl.indexOf(':');
    if (i > 0) out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
  }
  return out;
}

describe('Theme Lab reading pane', () => {
  it('truncates the sender address instead of breaking it mid-word', () => {
    // <span>&lt;mara@harbor.example&gt;</span> inside .mail-msg-from (lab.js)
    expect(rule('.mail-msg-from span')).toMatchObject({
      display: 'inline-block',
      'max-width': '100%',
      overflow: 'hidden',
      'white-space': 'nowrap',
      'text-overflow': 'ellipsis',
    });
    expect(rule('.mail-msg-from')['overflow-wrap']).not.toBe('anywhere');
    // The container can shrink, so the ellipsis has a width to work against.
    expect(rule('.mail-msg-who')['min-width']).toBe('0');
  });
});

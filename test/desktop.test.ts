import { describe, expect, it } from 'vitest';
import {
  appIdFromWmClass,
  desktopEntry,
  desktopFileAppId,
  desktopFileName,
  escapeDesktopList,
  escapeDesktopString,
  execValue,
  isVitrineDesktopFile,
  quoteExecArg,
  wmClass,
} from '../src/core/desktop';

/** Reference reader: undo string escapes, then split an Exec value per the spec. */
function unescapeString(v: string): string {
  return v.replace(/\\([snrt\\])/g, (_, c: string) => ({ s: ' ', n: '\n', r: '\r', t: '\t', '\\': '\\' })[c]!);
}
function parseExec(value: string): string[] {
  const s = unescapeString(value);
  const args: string[] = [];
  let cur = '';
  let inQuotes = false;
  let started = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (inQuotes) {
      if (c === '\\' && i + 1 < s.length && '"`$\\'.includes(s[i + 1]!)) cur += s[++i];
      else if (c === '"') inQuotes = false;
      else cur += c;
    } else if (c === '"') {
      inQuotes = true;
      started = true;
    } else if (c === ' ') {
      if (started || cur !== '') args.push(cur);
      cur = '';
      started = false;
    } else cur += c;
  }
  if (started || cur !== '') args.push(cur);
  return args.map((a) => a.replace(/%%/g, '%'));
}

describe('app-id convention', () => {
  it('wmClass / desktopFileName / appIdFromWmClass', () => {
    expect(wmClass('outlook')).toBe('vitrine-outlook');
    expect(desktopFileName('google-messages')).toBe('vitrine-google-messages.desktop');
    expect(appIdFromWmClass('vitrine-teams')).toBe('teams');
    expect(appIdFromWmClass('vitrine-')).toBeNull();
    expect(appIdFromWmClass('firefox')).toBeNull();
  });
});

describe('escapeDesktopString', () => {
  it('escapes backslash, newline, tab and carriage return', () => {
    expect(escapeDesktopString('a\\b\nc\td\re')).toBe('a\\\\b\\nc\\td\\re');
  });
  it('protects leading and trailing spaces with \\s', () => {
    expect(escapeDesktopString('  x y ')).toBe('\\s\\sx y\\s');
  });
  it('drops other control characters', () => {
    expect(escapeDesktopString('a\x00b\x07c')).toBe('abc');
  });
  it('leaves ordinary text alone', () => {
    expect(escapeDesktopString('Outlook (work) — ünïcode')).toBe('Outlook (work) — ünïcode');
  });
});

describe('escapeDesktopList', () => {
  it('terminates every item with ; and escapes ; inside items', () => {
    expect(escapeDesktopList(['Network', 'Chat'])).toBe('Network;Chat;');
    expect(escapeDesktopList(['a;b', ''])).toBe('a\\;b;');
    expect(escapeDesktopList([])).toBe('');
  });
});

describe('Exec quoting', () => {
  it('leaves plain arguments bare', () => {
    expect(quoteExecArg('/usr/bin/vitrine')).toBe('/usr/bin/vitrine');
    expect(quoteExecArg('--devtools')).toBe('--devtools');
    expect(quoteExecArg('a=b')).toBe('a=b');
  });

  it('quotes arguments with reserved characters', () => {
    for (const c of [' ', '\t', "'", '>', '<', '~', '|', '&', ';', '*', '?', '#', '(', ')']) {
      expect(quoteExecArg(`a${c}b`), JSON.stringify(c)).toBe(`"a${c}b"`);
    }
  });

  it('backslash-escapes " ` $ and \\ inside quotes', () => {
    expect(quoteExecArg('say "hi"')).toBe('"say \\"hi\\""');
    expect(quoteExecArg('$HOME')).toBe('"\\$HOME"');
    expect(quoteExecArg('a`b')).toBe('"a\\`b"');
    expect(quoteExecArg('a\\b')).toBe('"a\\\\b"');
  });

  it('doubles % so it is never a field code', () => {
    expect(quoteExecArg('100%')).toBe('100%%');
    expect(quoteExecArg('%u')).toBe('%%u');
    expect(quoteExecArg('50% off')).toBe('"50%% off"');
  });

  it('quotes empty arguments', () => {
    expect(quoteExecArg('')).toBe('""');
  });

  it('applies string escaping after quoting (four backslashes, \\\\$)', () => {
    expect(execValue(['/opt/my apps/vitrine', 'run', 'a\\b'])).toBe('"/opt/my apps/vitrine" run "a\\\\\\\\b"');
    expect(execValue(['echo', '$x'])).toBe('echo "\\\\$x"');
    expect(execValue(['echo', 'line1\nline2'])).toBe('echo "line1\\nline2"');
  });

  it('round-trips through a spec-compliant reader', () => {
    const args = [
      '/home/ada/My Apps/vitrine',
      'run',
      'outlook',
      '--url',
      'https://outlook.office.com/mail/?a=1&b=100%',
      `it's "quoted" $HOME \`cmd\` back\\slash`,
      '',
      'tab\there',
      'new\nline',
      '~',
    ];
    expect(parseExec(execValue(args))).toEqual(args);
  });

  it('rejects an empty command', () => {
    expect(() => execValue([])).toThrow();
  });
});

const app = {
  id: 'outlook',
  name: 'Outlook',
  description: 'Microsoft Outlook mail',
  categories: ['Network', 'Email'],
};

describe('desktopEntry', () => {
  const entry = desktopEntry({ app, exec: ['/usr/bin/vitrine', 'run', 'outlook'], icon: 'vitrine-outlook' });
  const lines = entry.split('\n');

  it('writes the required fields', () => {
    expect(lines[0]).toBe('[Desktop Entry]');
    expect(lines).toContain('Type=Application');
    expect(lines).toContain('Version=1.5');
    expect(lines).toContain('Name=Outlook');
    expect(lines).toContain('Comment=Microsoft Outlook mail');
    expect(lines).toContain('Exec=/usr/bin/vitrine run outlook');
    expect(lines).toContain('Icon=vitrine-outlook');
    expect(lines).toContain('Terminal=false');
    expect(lines).toContain('Categories=Network;Email;');
    expect(lines).toContain('StartupNotify=true');
    expect(lines).toContain('StartupWMClass=vitrine-outlook');
    expect(lines).toContain('X-Vitrine-App=outlook');
    expect(entry.endsWith('\n')).toBe(true);
  });

  it('adds keywords from the id and categories', () => {
    const kw = lines.find((l) => l.startsWith('Keywords='))!;
    expect(kw.endsWith(';')).toBe(true);
    expect(kw).toContain('mail;');
    expect(kw).toContain('vitrine;');
    expect(kw).not.toMatch(/(^|[=;])outlook;.*outlook;/); // de-duplicated
  });

  it('has a devtools action', () => {
    expect(lines).toContain('Actions=devtools;');
    expect(lines).toContain('[Desktop Action devtools]');
    expect(lines).toContain('Exec=/usr/bin/vitrine run outlook --devtools');
    // Keys of the main group come before the action group.
    expect(lines.indexOf('X-Vitrine-App=outlook')).toBeLessThan(lines.indexOf('[Desktop Action devtools]'));
  });

  it('omits optional fields unless given', () => {
    expect(entry).not.toMatch(/^GenericName=/m);
    expect(entry).not.toMatch(/^TryExec=/m);
    const full = desktopEntry({
      app: { ...app, description: undefined },
      exec: ['vitrine', 'run', 'outlook'],
      icon: '/icons/o.png',
      genericName: 'Mail Client',
      tryExec: '/usr/bin/vitrine',
      keywords: ['work'],
    });
    expect(full).toMatch(/^GenericName=Mail Client$/m);
    expect(full).toMatch(/^TryExec=\/usr\/bin\/vitrine$/m);
    expect(full).not.toMatch(/^Comment=/m);
    expect(full).toMatch(/^Keywords=.*work;/m);
  });

  it('escapes hostile names and paths', () => {
    const e = desktopEntry({
      app: { id: 'x', name: 'Bad\nName=evil', description: ' lead', categories: ['A;B'] },
      exec: ['/opt/My Apps/vitrine', 'run', 'x'],
      icon: '/icons/x\\y.png',
    });
    expect(e).toMatch(/^Name=Bad\\nName=evil$/m);
    expect(e).toMatch(/^Comment=\\slead$/m);
    expect(e).toMatch(/^Exec="\/opt\/My Apps\/vitrine" run x$/m);
    expect(e).toMatch(/^Icon=\/icons\/x\\\\y\.png$/m);
    expect(e).toMatch(/^Categories=AB;$/m);
    // No injected keys.
    expect(e.split('\n').filter((l) => l.startsWith('Name=')).length).toBe(2); // entry + action
  });

  it('falls back to the Network category', () => {
    expect(desktopEntry({ app: { ...app, categories: [] }, exec: ['v'], icon: 'i' })).toMatch(/^Categories=Network;$/m);
  });
});

describe('isVitrineDesktopFile', () => {
  it('recognises our files', () => {
    const e = desktopEntry({ app, exec: ['vitrine', 'run', 'outlook'], icon: 'i' });
    expect(isVitrineDesktopFile(e)).toBe(true);
    expect(desktopFileAppId(e)).toBe('outlook');
  });

  it('rejects other files', () => {
    expect(isVitrineDesktopFile('[Desktop Entry]\nType=Application\nName=Firefox\nExec=firefox %u\n')).toBe(false);
    expect(isVitrineDesktopFile('')).toBe(false);
  });

  it('only trusts the marker inside [Desktop Entry]', () => {
    expect(isVitrineDesktopFile('[Desktop Entry]\nName=X\n[Desktop Action a]\nX-Vitrine-App=x\n')).toBe(false);
    expect(isVitrineDesktopFile('[Desktop Entry]\nX-Vitrine-App=\n')).toBe(false);
    expect(desktopFileAppId('[Desktop Entry]\r\nName=X\r\nX-Vitrine-App = teams\r\n')).toBe('teams');
  });
});

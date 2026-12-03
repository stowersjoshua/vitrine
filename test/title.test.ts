import { describe, expect, it } from 'vitest';
import { compileBadgePattern, parseBadge, stripBadge } from '../src/core/title';

describe('parseBadge: default patterns', () => {
  it.each([
    ['(3) Inbox - Outlook', 3],
    ['(2) Chat | Microsoft Teams', 2],
    ['(99+) Chat | Microsoft Teams', 99],
    ['[4] Inbox', 4],
    ['(12) WhatsApp', 12],
    ['Inbox (3)', 3],
    ['Inbox (3) - ada@example.com - Gmail', 3],
    ['Inbox (1,234) - ada@example.com - Gmail', 1234],
    ['Posteingang (1.234) – ada@example.com – Gmail', 1234],
    ['Chat (5) | Google', 5],
    ['Chat | 3 new', 3],
    ['Slack | 7 new messages', 7],
    ['3 unread - Notes', 3],
    // Outlook's Inbox folder item (its title attribute), read through badge-selector.
    ['Inbox - 12,345 items (1,234 unread)', 1234],
    ['Inbox - 12 items (0 unread)', null],
  ])('%s → %s', (title, count) => {
    expect(parseBadge(title)).toBe(count);
  });

  it.each([['• Messages'], ['● Discord | #general'], ['  · Messages']])('%s → -1 (unread, unknown count)', (title) => {
    expect(parseBadge(title)).toBe(-1);
  });

  it('prefers a number over a dot', () => {
    expect(parseBadge('• (3) Messages')).toBe(-1); // dot first: no leading count pattern
    expect(parseBadge('(3) • Messages')).toBe(3);
  });

  it.each([
    ['Inbox - Outlook'],
    ['Messages'],
    [''],
    ['Chat | Microsoft Teams'],
    ['Meeting (2024) notes'],
    ['Version 2 is new'],
    ['(0) Inbox'],
    ['Inbox (0) - Gmail'],
    ['Re: (draft) plans - Outlook'],
  ])('%s → null', (title) => {
    expect(parseBadge(title)).toBeNull();
  });
});

describe('parseBadge: custom patterns', () => {
  it('uses the first capture group as the count', () => {
    expect(parseBadge('Mail: 42 waiting', String.raw`(\d+) waiting`)).toBe(42);
    expect(parseBadge('Mail: nothing', String.raw`(\d+) waiting`)).toBeNull();
  });

  it('replaces the defaults', () => {
    expect(parseBadge('(3) Inbox', String.raw`(\d+) waiting`)).toBeNull();
  });

  it('a match without digits means unread with an unknown count', () => {
    expect(parseBadge('* Slack', String.raw`^\*`)).toBe(-1);
    expect(parseBadge('! Slack', String.raw`^(!)`)).toBe(-1);
  });

  it('accepts /source/flags', () => {
    expect(parseBadge('5 UNREAD', String.raw`/(\d+) unread/i`)).toBe(5);
    expect(parseBadge('5 UNREAD', String.raw`/(\d+) unread/gi`)).toBe(5);
    expect(parseBadge('5 UNREAD', String.raw`/(\d+) unread/gi`)).toBe(5); // no lastIndex state
  });

  it('falls back to the defaults when the pattern is invalid', () => {
    expect(compileBadgePattern('(unclosed')).toBeNull();
    expect(parseBadge('(3) Inbox', '(unclosed')).toBe(3);
  });

  it('zero is nothing unread', () => {
    expect(parseBadge('0 waiting', String.raw`(\d+) waiting`)).toBeNull();
  });
});

describe('stripBadge', () => {
  it.each([
    ['(3) Inbox - Outlook', 'Inbox - Outlook'],
    ['(99+) Chat | Microsoft Teams', 'Chat | Microsoft Teams'],
    ['[4] Inbox', 'Inbox'],
    ['Inbox (3) - ada@example.com - Gmail', 'Inbox - ada@example.com - Gmail'],
    ['Inbox (1,234)', 'Inbox'],
    ['Chat | 3 new', 'Chat'],
    ['Slack | 7 new messages', 'Slack'],
    ['• Messages', 'Messages'],
    ['Inbox - Outlook', 'Inbox - Outlook'],
    ['Meeting (2024) notes', 'Meeting (2024) notes'],
    ['  spaced    out  ', 'spaced out'],
  ])('%s → %s', (title, clean) => {
    expect(stripBadge(title)).toBe(clean);
  });
});

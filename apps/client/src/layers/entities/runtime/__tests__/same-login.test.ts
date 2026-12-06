import { describe, it, expect } from 'vitest';
import { firstOnSameLogin, type SameLoginRow } from '../lib/same-login';

const row = (accountId: string, showsBars: boolean, login = 'login-a'): SameLoginRow => ({
  accountId,
  path: `/Users/dev/.claude-${accountId}`,
  login,
  showsBars,
});

describe('firstOnSameLogin', () => {
  it('passes over a signed-out first row: the second shows the bars, the third points to it', () => {
    const rows = [row('work', false), row('spare', true), row('personal', true)];
    expect(firstOnSameLogin(rows, 'work')).toBeNull();
    expect(firstOnSameLogin(rows, 'spare')).toBeNull();
    expect(firstOnSameLogin(rows, 'personal')?.accountId).toBe('spare');
  });
});

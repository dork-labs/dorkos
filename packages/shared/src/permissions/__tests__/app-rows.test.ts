import { describe, expect, it } from 'vitest';
import type { PermissionState } from '../permission-schemas.js';
import { appCallAnswer, appRowChoice, appRowId, type AppRowKind } from '../app-rows.js';

const ACCOUNT = '01JZ8W3V9K5T7M2N4P6Q8R0S1A';
const HERE = 'app_01jz8w3v9k5t7m2n4p6q8r0s1a';

type Saved = Record<string, PermissionState>;

const lookup = (saved: { agent?: Saved; everyone?: Saved }, account = ACCOUNT) => ({
  config: { preset: null, defaults: { areas: {}, actions: saved.everyone ?? {} } },
  ...(saved.agent ? { agent: { areas: {}, actions: saved.agent } } : {}),
  account,
});

const answer = (saved: Parameters<typeof lookup>[0], rows: AppRowKind[], paid = false) =>
  appCallAnswer(lookup(saved), { rows, paid }).state;

describe('appRowChoice', () => {
  it('takes this agent before everyone, and the account before every app', () => {
    const agent = { [`${HERE}.send`]: 'ask', 'app_every.send': 'blocked' } as const;
    const everyone = { [`${HERE}.send`]: 'allowed', 'app_every.send': 'blocked' } as const;
    const state = (saved: Parameters<typeof lookup>[0]) =>
      appRowChoice(lookup(saved), 'send')?.state;
    expect(state({ agent, everyone })).toBe('ask');
    expect(state({ agent: { 'app_every.send': 'blocked' }, everyone })).toBe('blocked');
    expect(state({ everyone })).toBe('allowed');
    expect(state({ everyone: { 'app_every.send': 'blocked' } })).toBe('blocked');
    expect(state({ everyone: { [`${HERE}.read`]: 'blocked' } })).toBeUndefined();
  });

  it('says who a choice was saved for', () => {
    const allowed = { 'app_every.read': 'allowed' } as const;
    expect(appRowChoice(lookup({ agent: allowed }), 'read')?.savedFor).toBe('agent');
    expect(appRowChoice(lookup({ everyone: allowed }), 'read')?.savedFor).toBe('everyone');
  });

  it('gives an account with an unusual id no row of its own, and still follows every app', () => {
    expect(appRowId('../x', 'read')).toBeUndefined();
    expect(appRowId('Every', 'read')).toBeUndefined();
    const everyone = { 'app_every.read': 'blocked' } as const;
    expect(appRowChoice(lookup({ everyone }, '__proto__'), 'read')?.state).toBe('blocked');
  });
});

describe('appCallAnswer', () => {
  it('decides nothing while nothing is saved', () => {
    expect(answer({}, ['send', 'delete'], true)).toBe('unsaved');
  });

  it('needs every row Allowed when a call follows two', () => {
    const one = { 'app_every.send': 'allowed' } as const;
    expect(answer({ everyone: one }, ['send'])).toBe('allowed');
    expect(answer({ everyone: one }, ['send', 'delete'])).toBe('unsaved');
    expect(
      answer({ everyone: { ...one, 'app_every.delete': 'allowed' } }, ['send', 'delete'])
    ).toBe('allowed');
  });

  it('takes the strictest row', () => {
    const everyone = {
      'app_every.change': 'allowed',
      'app_every.send': 'ask',
      'app_every.delete': 'blocked',
    } as const;
    expect(answer({ everyone }, ['change', 'send'])).toBe('ask');
    expect(answer({ everyone }, ['change', 'send', 'delete'])).toBe('blocked');
  });

  it('lets the spending row tighten a paid call and never allow one', () => {
    const allowed = { 'app_every.change': 'allowed' } as const;
    expect(answer({ everyone: { 'app_every.spend': 'allowed' } }, ['change'], true)).toBe(
      'unsaved'
    );
    expect(answer({ everyone: { ...allowed, 'app_every.spend': 'ask' } }, ['change'], true)).toBe(
      'ask'
    );
    expect(answer({ everyone: { ...allowed, 'app_every.spend': 'blocked' } }, ['change'])).toBe(
      'allowed'
    );
  });
});

/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from 'vitest';
import { forgetWaitingSignIn, readWaitingSignIn, rememberWaitingSignIn } from '../waiting-sign-in';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const LATER = '2026-12-22T12:15:00.000Z';

beforeEach(() => localStorage.clear());

describe('the waiting sign-in', () => {
  it('is the latest one started, until its time runs out', () => {
    rememberWaitingSignIn('flow-1', LATER);
    rememberWaitingSignIn('flow-2', LATER);
    expect(readWaitingSignIn(NOW)).toBe('flow-2');
    expect(readWaitingSignIn(Date.parse(LATER))).toBeNull();
    // Reading one that ran out forgets it.
    expect(readWaitingSignIn(NOW)).toBeNull();
  });

  it('forgets only the sign-in named, so a newer one stays', () => {
    rememberWaitingSignIn('flow-2', LATER);
    forgetWaitingSignIn('flow-1');
    expect(readWaitingSignIn(NOW)).toBe('flow-2');
    forgetWaitingSignIn('flow-2');
    expect(readWaitingSignIn(NOW)).toBeNull();
  });

  it('reads anything it did not write as none waiting', () => {
    for (const raw of ['not json', '{"flowId":1}', '{"flowId":"flow-1"}']) {
      localStorage.setItem('dorkos:connections:waiting-sign-in', raw);
      expect(readWaitingSignIn(NOW)).toBeNull();
    }
  });
});

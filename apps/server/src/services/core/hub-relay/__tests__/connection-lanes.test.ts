/**
 * The control lane is outside the 16 home requests (spec
 * `space-computer-contract` §4.8, W10): a rules change goes out while every
 * place is taken, and control requests never take one.
 */
import { describe, expect, it } from 'vitest';
import { SESSION_RELAY_MAX_INFLIGHT_REQUESTS } from '@dorkos/shared/session-relay';
import { CONTROL_ID_PREFIX, homeRequestsFull } from '../connection-lanes.js';

const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);

describe('the home requests and the control lane', () => {
  it('fills at 16 home requests, and control requests take no place', () => {
    expect(homeRequestsFull(ids('r', SESSION_RELAY_MAX_INFLIGHT_REQUESTS - 1))).toBe(false);
    expect(homeRequestsFull(ids('r', SESSION_RELAY_MAX_INFLIGHT_REQUESTS))).toBe(true);
    const control = ids(CONTROL_ID_PREFIX, 40);
    expect(homeRequestsFull([...ids('r', 15), ...control])).toBe(false);
  });
});

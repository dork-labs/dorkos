/**
 * Network sign-in requests and their one-time codes
 * (`sessions/network-sign-in-requests.ts`, DOR-4744).
 */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  approveNetworkSignIn,
  declineNetworkSignIn,
  listNetworkSignInRequests,
  MAX_MISSES_PER_REQUEST,
  MAX_MISSES_PER_WINDOW,
  MAX_OPEN_REQUESTS,
  MAX_STARTS_PER_ADDRESS,
  redeemNetworkSignIn,
  resetNetworkSignInForTests,
  startNetworkSignIn,
  NETWORK_SIGN_IN_CODE_TTL_MS,
  NETWORK_SIGN_IN_REQUEST_TTL_MS,
} from '../sessions/network-sign-in-requests.js';

const NOW = 1_800_000_000_000;
const PHONE = { deviceName: 'Safari on iPhone', address: '192.168.1.31' };

/** Start a request from `address` and approve it; returns the secret and the code. */
function approved(address = PHONE.address, now = NOW) {
  const started = startNetworkSignIn({ ...PHONE, address }, now)!;
  const view = listNetworkSignInRequests(now).find((r) => !r.approved)!;
  const { code } = approveNetworkSignIn(view.id, 'owner-1', now)!;
  return { requestId: started.requestId, code, viewId: view.id };
}

beforeEach(() => resetNetworkSignInForTests());

describe('a request', () => {
  it('shows the desk the device and when it asked, never its secret', () => {
    const started = startNetworkSignIn(PHONE, NOW)!;
    const [view] = listNetworkSignInRequests(NOW);
    expect(view).toMatchObject({
      deviceName: 'Safari on iPhone',
      address: '192.168.1.31',
      approved: false,
    });
    expect(JSON.stringify(view)).not.toContain(started.requestId);
    expect(Buffer.from(started.requestId, 'base64url').length).toBeGreaterThanOrEqual(16);
    expect(Buffer.from(view!.id, 'base64url').length).toBeGreaterThanOrEqual(16);
  });

  it('ends after 5 minutes unapproved', () => {
    startNetworkSignIn(PHONE, NOW);
    expect(listNetworkSignInRequests(NOW + NETWORK_SIGN_IN_REQUEST_TTL_MS)).toHaveLength(0);
  });

  it('is approved once', () => {
    const { viewId } = approved();
    expect(approveNetworkSignIn(viewId, 'owner-1', NOW)).toBeNull();
  });

  it('can be declined, and then no code signs it in', () => {
    const { requestId, code, viewId } = approved();
    expect(declineNetworkSignIn(viewId)).toBe(true);
    expect(redeemNetworkSignIn(requestId, code, NOW)).toEqual({ refusal: 'refused' });
  });

  it('a second start from the same address ends the first, even once approved', () => {
    const first = approved();
    const second = startNetworkSignIn(PHONE, NOW)!;
    expect(redeemNetworkSignIn(first.requestId, first.code, NOW)).toEqual({ refusal: 'refused' });
    expect(listNetworkSignInRequests(NOW).map((request) => request.matchCode)).toEqual([
      second.matchCode,
    ]);
  });

  it('limits how many are open and how many one address starts', () => {
    for (let i = 0; i < MAX_OPEN_REQUESTS; i += 1) {
      expect(startNetworkSignIn({ ...PHONE, address: `10.0.0.${i}` }, NOW)).not.toBeNull();
    }
    expect(startNetworkSignIn({ ...PHONE, address: '10.0.0.99' }, NOW)).toBeNull();
    resetNetworkSignInForTests();
    for (let i = 0; i < MAX_STARTS_PER_ADDRESS; i += 1) {
      const started = startNetworkSignIn(PHONE, NOW)!;
      declineNetworkSignIn(listNetworkSignInRequests(NOW)[0]!.id);
      expect(started).not.toBeNull();
    }
    expect(startNetworkSignIn(PHONE, NOW)).toBeNull();
  });
});

describe('a code', () => {
  it('signs in its own request once', () => {
    const { requestId, code } = approved();
    expect(redeemNetworkSignIn(requestId, code.toLowerCase(), NOW)).toEqual({ userId: 'owner-1' });
    expect(redeemNetworkSignIn(requestId, code, NOW)).toEqual({ refusal: 'refused' });
  });

  it('never signs in another request', () => {
    const mine = approved('10.0.0.1');
    const other = startNetworkSignIn({ ...PHONE, address: '10.0.0.2' }, NOW)!;
    expect(redeemNetworkSignIn(other.requestId, mine.code, NOW)).toEqual({ refusal: 'refused' });
  });

  it('typed for another request, it ends the request it was made for too', () => {
    const a = approved('10.0.0.1');
    const b = startNetworkSignIn({ ...PHONE, address: '10.0.0.2' }, NOW)!;
    expect(redeemNetworkSignIn(b.requestId, a.code, NOW)).toEqual({ refusal: 'refused' });
    expect(redeemNetworkSignIn(a.requestId, a.code, NOW)).toEqual({ refusal: 'refused' });
    expect(listNetworkSignInRequests(NOW).some((r) => r.id === a.viewId)).toBe(false);
  });

  it('shows the device and the desk the same short match code', () => {
    const started = startNetworkSignIn(PHONE, NOW)!;
    const [view] = listNetworkSignInRequests(NOW);
    expect(started.matchCode).toHaveLength(4);
    expect(view!.matchCode).toBe(started.matchCode);
  });

  it('stops working after 5 minutes', () => {
    const { requestId, code } = approved();
    expect(redeemNetworkSignIn(requestId, code, NOW + NETWORK_SIGN_IN_CODE_TTL_MS)).toEqual({
      refusal: 'refused',
    });
  });

  it('never outlives its request', () => {
    const started = startNetworkSignIn(PHONE, NOW)!;
    const view = listNetworkSignInRequests(NOW)[0]!;
    const late = NOW + NETWORK_SIGN_IN_REQUEST_TTL_MS - 1000;
    const { code, expiresAt } = approveNetworkSignIn(view.id, 'owner-1', late)!;
    expect(Date.parse(expiresAt)).toBe(NOW + NETWORK_SIGN_IN_REQUEST_TTL_MS);
    expect(redeemNetworkSignIn(started.requestId, code, late + 1000)).toEqual({
      refusal: 'refused',
    });
  });

  it('a request survives a few wrong codes, then ends', () => {
    const { requestId, code } = approved();
    for (let i = 1; i < MAX_MISSES_PER_REQUEST; i += 1) {
      expect(redeemNetworkSignIn(requestId, 'WRONGONE', NOW)).toEqual({ refusal: 'refused' });
    }
    expect(redeemNetworkSignIn(requestId, 'WRONGONE', NOW)).toEqual({ refusal: 'too-many-tries' });
    expect(redeemNetworkSignIn(requestId, code, NOW)).toEqual({ refusal: 'refused' });
  });

  it('the listener stops taking wrong codes after too many, but a right one still works', () => {
    for (let i = 0; i < MAX_MISSES_PER_WINDOW; i += 1) redeemNetworkSignIn('nope', 'WRONGONE', NOW);
    const { requestId, code } = approved('10.0.0.9');
    expect(redeemNetworkSignIn(requestId, 'WRONGONE', NOW)).toEqual({ refusal: 'too-many-tries' });
    expect(redeemNetworkSignIn(requestId, code, NOW)).toEqual({ userId: 'owner-1' });
  });

  it('one address has one request open: asking again ends the one before', () => {
    startNetworkSignIn(PHONE, NOW);
    const firstView = listNetworkSignInRequests(NOW)[0]!.id;
    const second = startNetworkSignIn(PHONE, NOW)!;
    const mine = listNetworkSignInRequests(NOW).filter(
      (request) => request.address === PHONE.address
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]!.matchCode).toBe(second.matchCode);
    // The ended one can no longer be approved.
    expect(approveNetworkSignIn(firstView, 'owner-1', NOW)).toBeNull();
  });

  it('one address can never fill every open slot', () => {
    for (let i = 0; i < MAX_STARTS_PER_ADDRESS; i += 1) startNetworkSignIn(PHONE, NOW);
    for (let i = 1; i < MAX_OPEN_REQUESTS; i += 1) {
      expect(startNetworkSignIn({ ...PHONE, address: `10.0.0.${i}` }, NOW)).not.toBeNull();
    }
  });
});

/**
 * DOR-4978: the hand routes whose paths named an action now name a thing. Each
 * rename answers a device on the network as its old path did, read through the
 * real central list, which no rule needed editing for: every rule that covers
 * one of these paths names the group or a prefix both spellings share. The two
 * signed network reach rows that moved keep their values exactly.
 */
import { describe, expect, it } from 'vitest';

import { matchNetworkRefusedRoute, networkLevelRefusal } from '../sessions/network-level.js';
import reach from '../../../../http/hand-routes/network-reach.baseline.json' with { type: 'json' };

/** What a request from the network gets, through the real refusal. */
function now(line: string) {
  const [method, path] = line.split(' ') as [string, string];
  const facts = {
    headers: { host: '192.168.1.20:4243' },
    peerAddress: '192.168.1.31',
    ingress: 'lan' as const,
  };
  const refusal = networkLevelRefusal({ method, paths: [path], facts });
  expect(refusal?.surface).toBe(matchNetworkRefusedRoute(method, [path], false)?.surface);
  return refusal?.surface;
}

describe('the network level after the hand route renames', () => {
  it.each([
    ['host', 'POST /api/admin/reset/prepare', 'POST /api/admin/reset-tokens'],
    ['host', 'POST /api/admin/reset', 'POST /api/admin/resets'],
    [undefined, 'POST /api/cloud/seats/s1/release', 'DELETE /api/cloud/seats/s1/assignment'],
    [undefined, 'GET /api/cloud/communities/sign-in', 'GET /api/cloud/communities/sign-in-hosts'],
    [
      'host',
      'POST /api/extensions/a/forward/pending/p1/decline',
      'DELETE /api/extensions/a/forward/pending/p1',
    ],
    [
      undefined,
      'PUT /api/extensions/a/rooms/r1/threads/e1/read',
      'PUT /api/extensions/a/rooms/r1/threads/e1/read-cursor',
    ],
    ['file-writes', 'POST /api/files/copy', 'POST /api/files/copies'],
    ['front-door', 'POST /api/relay/adapters/reload', 'POST /api/relay/adapters/reloads'],
    ['front-door', 'POST /api/relay/bindings/b1/test', 'POST /api/relay/bindings/b1/tests'],
    ['front-door', 'POST /api/remote-access/close', 'POST /api/remote-access/closures'],
    [undefined, 'POST /api/sign-in-landings/l1/retry', 'POST /api/sign-in-landings/l1/retries'],
    [undefined, 'GET /api/workspaces/resolve', 'GET /api/workspaces/lookup'],
  ])('answered the network with %s for %s, as %s answers now', (surface, old, renamed) => {
    expect(now(old)).toBe(surface);
    expect(now(renamed)).toBe(surface);
  });

  it('moves the two signed reach rows old to new with their values unchanged', () => {
    const routes = reach.routes as Record<string, unknown>;
    const moved: Record<string, [string, unknown]> = {
      'POST /api/cloud/seats/:seatId/release': [
        'DELETE /api/cloud/seats/:seatId/assignment',
        {
          reach: 'handler-rules',
          rules: ['none'],
          // The bar the hand route always ran, as Security ruled (DOR-4978); it said
          // `account-decision` when this rename moved it.
          bar: 'account-owner',
          reason: 'The account, behind its owner bar, as the hand route ran it.',
        },
      ],
      'POST /api/sign-in-landings/:id/retry': [
        'POST /api/sign-in-landings/:id/retries',
        {
          reach: 'refused',
          reason: 'This computer only: the group middleware refuses every other caller.',
        },
      ],
    };
    for (const [old, [renamed, row]] of Object.entries(moved)) {
      expect(routes).not.toHaveProperty([old]);
      expect(routes[renamed]).toEqual(row);
    }
  });
});

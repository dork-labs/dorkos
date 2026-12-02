/**
 * DOR-4982 batch 5: the owner's sign-in checks, the approvals passkey start
 * and this computer's hub link name a thing instead of an action. Each rename
 * answers a device on the network as its old path did, read through the real
 * central list. No rule named an old path (they match the `/api/owner-factors`
 * and `/api/session-relay` prefixes), so the list is unchanged.
 */
import { describe, expect, it } from 'vitest';

import { matchNetworkRefusedRoute, networkLevelRefusal } from '../sessions/network-level.js';

const split = (line: string) => line.split(' ') as [string, string];

/** What a request from the network gets, through the real refusal. */
function answer(line: string) {
  const [method, path] = split(line);
  const facts = {
    headers: { host: '192.168.1.20:4243' },
    peerAddress: '192.168.1.31',
    ingress: 'wifi' as const,
  };
  const refusal = networkLevelRefusal({ method, paths: [path], facts });
  expect(refusal?.surface).toBe(matchNetworkRefusedRoute(method, [path], false)?.surface);
  return refusal?.surface;
}

describe('the network level after batch 5', () => {
  it.each([
    [
      'front-door',
      'POST /api/owner-factors/authenticator/start',
      'POST /api/owner-factors/authenticator-setups',
    ],
    [
      'front-door',
      'POST /api/owner-factors/authenticator/confirm',
      'POST /api/owner-factors/authenticators',
    ],
    ['front-door', 'POST /api/owner-factors/passkeys/finish', 'POST /api/owner-factors/passkeys'],
    [
      'front-door',
      'POST /api/session-relay/passkeys/start',
      'POST /api/session-relay/passkeys/options',
    ],
    ['front-door', 'POST /api/session-relay/link', 'POST /api/session-relay/hub-link'],
    ['front-door', 'DELETE /api/session-relay/link', 'DELETE /api/session-relay/hub-link'],
  ])('answers the network with %s for %s, as for %s', (surface, old, renamed) => {
    expect(answer(old)).toBe(surface);
    expect(answer(renamed)).toBe(surface);
  });

  it('changes nothing for the neighbours left in place', () => {
    for (const [line, surface] of [
      ['GET /api/owner-factors', 'front-door'],
      ['POST /api/owner-factors/passkeys/options', 'front-door'],
      ['GET /api/session-relay/passkeys', undefined],
      ['POST /api/session-relay/passkeys/registrations', 'front-door'],
      ['DELETE /api/devices/sessions', 'sign-out-all'],
      ['POST /api/hub/link', undefined],
    ] as const) {
      expect(answer(line)).toBe(surface);
    }
  });
});

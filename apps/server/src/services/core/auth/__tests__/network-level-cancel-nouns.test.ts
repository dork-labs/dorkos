/**
 * DOR-5515: the two cancels name a thing. No rule names either path, so the
 * real central list answers the old and the new path alike, and the list is
 * unedited. Kept beside network-level.test.ts so that file stays under 500 lines.
 */
import { describe, expect, it } from 'vitest';

import { matchNetworkRefusedRoute } from '../sessions/network-level.js';

describe('the network level after the cancel renames', () => {
  it.each([
    ['POST /api/connectors/holds/h1/cancel', 'DELETE /api/connectors/holds/h1'],
    ['POST /api/cloud/link/cancel', 'DELETE /api/cloud/link-flows/current'],
  ])('lets %s through from the network, as its rename %s', (before, after) => {
    const [oldMethod, oldPath] = before.split(' ') as [string, string];
    const [newMethod, newPath] = after.split(' ') as [string, string];
    expect(matchNetworkRefusedRoute(oldMethod, [oldPath], false)).toBeUndefined();
    expect(matchNetworkRefusedRoute(newMethod, [newPath], false)).toBeUndefined();
  });
});

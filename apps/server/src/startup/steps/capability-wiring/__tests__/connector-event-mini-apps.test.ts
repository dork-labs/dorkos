/**
 * The delivery worker's mini app check (§10.3): an extension list with no copy
 * of the mini app (its first scan hasn't finished, or a start failed) means
 * "not ready", so the event waits; it never reads as an uninstall that ends
 * the route.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import type { ServerRefs } from '../../../server-refs.js';
import { connectorEventAppDelivery } from '../connector-event-mini-apps.js';

const CHECK = {
  extensionId: 'pr-lookout',
  connectionId: 'account-one',
  service: 'github',
  eventType: 'GITHUB_PULL_REQUEST_EVENT',
};

describe('connectorEventAppDelivery', () => {
  it.each([
    ['before the extension manager exists', {}],
    [
      'while the extension list has no copy of the mini app',
      { extensionManager: { get: () => undefined, listRecords: () => [] } },
    ],
  ])('answers not ready %s', (_when, refs) => {
    const delivery = connectorEventAppDelivery(refs as unknown as ServerRefs, {} as Db, vi.fn());
    expect(delivery.whyRefused(CHECK)).toBe('not_ready');
  });
});

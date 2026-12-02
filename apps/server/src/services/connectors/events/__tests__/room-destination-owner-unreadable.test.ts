/**
 * A room destination while the owner account exists and cannot be read (member checks G8a,
 * Security S-b): the room's check throws the typed error (`authorizeRoomDestination`), and a
 * subscription create or a grant approve that asks it throws with it and leaves nothing behind,
 * no proposal, no review and no binding, so nothing is waiting to be reconciled later.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import { OwnerAccountUnreadableError } from '../../../core/auth/accounts.js';
import { ConnectorEventGrantService } from '../grant-service.js';
import { disposers, fixture, now, owner } from './subscription-service.fixtures.js';

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

/** Every row in every connector event table, so "nothing behind" covers a table added later. */
function eventRows(db: Db): Record<string, number> {
  const tables = db.$client
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'connector_event%'")
    .all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      (db.$client.prepare(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number }).n,
    ])
  );
}

/** The fixture, its room destination unreadable as the owner account is. */
function unreadable() {
  const f = fixture();
  f.policy.authorize.mockImplementation(() => {
    throw new OwnerAccountUnreadableError();
  });
  return f;
}

describe('a room destination while the owner account cannot be read', () => {
  it('a subscription create throws and leaves nothing behind', async () => {
    const f = unreadable();
    const before = eventRows(f.db);
    await expect(
      f.service.create(owner, f.request, new AbortController().signal)
    ).rejects.toBeInstanceOf(OwnerAccountUnreadableError);
    expect(eventRows(f.db)).toEqual(before);
    expect(f.events.createTrigger).not.toHaveBeenCalled();
  });

  it('a grant approve throws and leaves nothing behind', async () => {
    const f = unreadable();
    const managed = {
      reconcile: vi.fn(async () => false),
      ready: vi.fn(() => false),
      stage: vi.fn(),
    };
    const grants = new ConnectorEventGrantService(f.store, f.service, f.policy, managed, () => now);
    const before = eventRows(f.db);
    const review = { reviewId: 'server-review-one', scopes: [f.request] };
    await expect(
      grants.approve(owner, review, new AbortController().signal)
    ).rejects.toBeInstanceOf(OwnerAccountUnreadableError);
    expect(eventRows(f.db)).toEqual(before);
    expect(managed.reconcile).not.toHaveBeenCalled();
  });
});

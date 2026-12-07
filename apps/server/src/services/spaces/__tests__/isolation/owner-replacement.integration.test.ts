/**
 * An owner replacement claimed in one space, with two other spaces on the host (CLD-578). The
 * claim and the timeline worker look a request up by its token or run host-wide; this checks that
 * replacing A's owner, end to end, leaves B and C exactly as they were.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  claim,
  member,
  ownedCommunity,
  passwordSignUp,
  preflightClaim,
  requestReplacement,
  startReplacementHost,
  TestClock,
  toClaimable,
  type Owned,
  type ReplacementHost,
} from '../owner-replacement-fixture.js';
import { expectStatus } from '../tenancy-test-harness.js';
import { digestSpaces } from './probe.js';

let host: ReplacementHost;
let A: Owned;
let others: Owned[];

beforeAll(async () => {
  host = await startReplacementHost('isolation_replacement', new TestClock());
  A = await ownedCommunity(host);
  others = [await ownedCommunity(host), await ownedCommunity(host)];
  for (const space of [A, ...others]) {
    const person = await member(host, space);
    const created = await expectStatus(
      await host.h.call(`${space.base}/channels`, {
        cookie: space.owner.cookie,
        body: { name: `room-${randomUUID().slice(0, 8)}`, visibility: 'public' },
      }),
      201,
      'channel'
    );
    const channelId = ((await created.json()) as { channel: { id: string } }).channel.id;
    await host.h.call(`${space.base}/channels/${channelId}/join`, {
      cookie: person.cookie,
      body: {},
    });
    await expectStatus(
      await host.h.call(`${space.base}/channels/${channelId}/entries`, {
        cookie: person.cookie,
        body: { text: `${space.name} text`, idempotencyKey: randomUUID() },
      }),
      201,
      'entry'
    );
  }
}, 300_000);

afterAll(async () => {
  await host?.h.close();
});

it("replacing A's owner changes nothing in B or C", async () => {
  // Purpose: fails if the replacement's request, timeline, preflight or claim writes to, or
  // moves an owner in, any space but A.
  const ids = others.map((space) => space.communityId);
  // The user rows of B's and C's people are theirs too.
  const users = async () =>
    (
      await host.h.pool.query(
        `SELECT u.* FROM "user" u JOIN members m ON m.user_id=u.id
         WHERE m.community_id = ANY($1::uuid[]) ORDER BY u.id`,
        [ids]
      )
    ).rows;
  const before = await digestSpaces(host.h.pool, ids);
  const usersBefore = await users();

  const { replacementId, claimToken } = await requestReplacement(host, A);
  await toClaimable(host, replacementId);
  const { cookie } = await preflightClaim(host, claimToken);
  const claimant = await passwordSignUp(host, cookie);
  const claimed = await claim(host, claimant.cookie);
  expect(claimed.status).toBe(200);

  const owners = await host.h.pool.query<{ community_id: string; user_id: string }>(
    "SELECT community_id, user_id FROM members WHERE role='owner' AND active",
    []
  );
  const ownerOf = (id: string) => owners.rows.find((row) => row.community_id === id)?.user_id;
  expect(ownerOf(A.communityId)).not.toBe(A.ownerUserId);
  for (const space of others) expect(ownerOf(space.communityId)).toBe(space.ownerUserId);
  const after = await digestSpaces(host.h.pool, ids);
  expect([...after].filter(([table, hash]) => before.get(table) !== hash)).toEqual([]);
  expect(await users()).toEqual(usersBefore);
});

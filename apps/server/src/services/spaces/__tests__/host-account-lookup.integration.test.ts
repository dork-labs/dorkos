/**
 * Finding a host account from a membership: the ids a report of a person carries are enough to
 * reach the account and close it, and they reach nothing else.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runHostKeyCommand } from '../host-keys.js';
import { hoursFromNow, PASSWORD, runErasures } from './member-erasure-fixture.js';
import { makeScene, type Scene } from './member-erasure-scenes.js';
import {
  bootstrapHost,
  expectStatus,
  startTenancyHarness,
  type TenancyHarness,
} from './tenancy-test-harness.js';

const ISSUER = 'https://issuer.community.test';

let h: TenancyHarness;
let operatorCookie = '';
let closeKey = { id: '', secret: '' };

async function issueKey(scopes: string[]) {
  const issued = await runHostKeyCommand(h.pool, {
    kind: 'issue',
    label: 'lookup',
    scopes: scopes as never,
    expiresInDays: null,
  });
  if (issued.kind !== 'issue') throw new Error('expected a key');
  return { id: issued.key.id, secret: issued.secret };
}

const lookup = (body: unknown, bearer = closeKey.secret) =>
  h.call('/api/v1/host/accounts/lookup', { bearer, body });

const membership = (s: Scene, memberId: string) => ({ communityId: s.communityId, memberId });

beforeAll(async () => {
  h = await startTenancyHarness('acctlookup', {
    env: {
      COMMUNITY_OIDC_ISSUER_URL: ISSUER,
      COMMUNITY_OIDC_CLIENT_ID: 'community-client',
      COMMUNITY_OIDC_CLIENT_SECRET: 'community-client-secret',
    },
  });
  operatorCookie = (await bootstrapHost(h, 'Hana Host', 'hana@lookup.test')).cookie;
  closeKey = await issueKey(['accounts:close']);
}, 120_000);

afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await h?.close();
});

describe('finding an account by a membership', { timeout: 120_000 }, () => {
  it('goes from a report of a person to their closed account', async () => {
    // Purpose: fails if the ids in a report cannot reach the account that has to be closed.
    const s = await makeScene(h, operatorCookie, 'report');
    await expectStatus(
      await h.call(`${s.base}/members/${s.p.memberId}/reports`, {
        cookie: s.q.cookie,
        body: { reason: 'harassment' },
      }),
      201,
      'report'
    );
    const queue = await expectStatus(
      await h.call(`${s.base}/member-reports?status=open`, { cookie: s.owner.cookie }),
      200,
      'queue'
    );
    const { reports } = (await queue.json()) as { reports: { subject: { memberId: string } }[] };
    const found = await expectStatus(
      await lookup(membership(s, reports[0]!.subject.memberId)),
      200,
      'lookup'
    );
    const { accountId } = (await found.json()) as { accountId: string };
    expect(accountId).toBe(s.p.userId);
    await expectStatus(
      await h.call(`/api/v1/host/accounts/${accountId}/closure`, {
        bearer: closeKey.secret,
        body: { idempotencyKey: randomUUID(), reason: 'other', reference: 'Report 1' },
      }),
      201,
      'close'
    );
    expect((await h.call(`${s.base}/me`, { cookie: s.p.cookie })).status).toBe(401);
  });

  it('still finds a member who was removed or banned', async () => {
    const s = await makeScene(h, operatorCookie, 'gone');
    await expectStatus(
      await h.call(`${s.base}/members/${s.p.memberId}/ban`, {
        cookie: s.owner.cookie,
        body: {},
      }),
      201,
      'ban'
    );
    await expectStatus(
      await h.call(`${s.base}/members/${s.q.memberId}`, {
        method: 'DELETE',
        cookie: s.owner.cookie,
      }),
      204,
      'remove'
    );
    for (const who of [s.p, s.q]) {
      const found = await expectStatus(await lookup(membership(s, who.memberId)), 200, 'lookup');
      expect(await found.json()).toEqual({ accountId: who.userId });
    }
  });

  it('answers one 404 for an agent, an erased member, another space’s member and no one', async () => {
    // Purpose: fails if the answer tells a caller which of these an id is, or crosses spaces.
    const s = await makeScene(h, operatorCookie, 'miss');
    const elsewhere = await makeScene(h, operatorCookie, 'elsewhere');
    await expectStatus(
      await h.call('/api/v1/account/erasures', {
        cookie: s.q.cookie,
        body: { kind: 'membership', communityId: s.communityId, password: PASSWORD },
      }),
      201,
      'erase'
    );
    await runErasures(h.pool, hoursFromNow(73));
    const answers = [];
    for (const id of [s.agent.id, s.q.memberId, elsewhere.p.memberId, randomUUID()]) {
      const response = await lookup(membership(s, id));
      answers.push([response.status, await response.json()]);
    }
    expect(answers[0]).toEqual([404, expect.objectContaining({ code: 'NOT_FOUND' })]);
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
  });

  it('needs accounts:close, and logs every lookup without the account', async () => {
    const s = await makeScene(h, operatorCookie, 'log');
    const reader = await issueKey(['accounts:read']);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await lookup(membership(s, s.p.memberId), reader.secret)).status).toBe(403);
    expect((await lookup({ ...membership(s, s.p.memberId), subject: 'x' })).status).toBe(400);
    expect(warned).not.toHaveBeenCalled();
    await lookup(membership(s, s.p.memberId));
    await lookup(membership(s, s.agent.id));
    const line = {
      event: 'community.account.lookup',
      by: 'membership',
      communityId: s.communityId,
    };
    const actor = { actorKind: 'api_key', actorId: closeKey.id };
    expect(warned.mock.calls.map(([text]) => JSON.parse(text as string))).toEqual([
      { ...line, ...actor, outcome: 'found', memberId: s.p.memberId },
      { ...line, ...actor, outcome: 'not_found', memberId: s.agent.id },
    ]);
  });

  it('logs a sign-in lookup without the identity or the account', async () => {
    // Purpose: fails if the log line ties a sign-in identity to an account.
    const s = await makeScene(h, operatorCookie, 'signon');
    const subject = `sub-${randomUUID()}`;
    await h.pool.query(
      `INSERT INTO account(id,"accountId","providerId","userId") VALUES($1,$2,'oidc',$3)`,
      [randomUUID(), subject, s.p.userId]
    );
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await lookup({ issuer: ISSUER, subject })).status).toBe(200);
    expect((await lookup({ issuer: ISSUER, subject: 'nobody' })).status).toBe(404);
    const line = {
      event: 'community.account.lookup',
      by: 'sign_on',
      actorKind: 'api_key',
      actorId: closeKey.id,
    };
    expect(warned.mock.calls.map(([text]) => JSON.parse(text as string))).toEqual([
      { ...line, outcome: 'found' },
      { ...line, outcome: 'not_found' },
    ]);
  });
});

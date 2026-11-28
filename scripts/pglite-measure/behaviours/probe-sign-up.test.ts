/**
 * A finding probe, not one of the five behaviours: password sign-up runs inside Better Auth's own
 * transaction, and the space app's `user.create.before` hook (auth.ts:278 -> checkAdmission)
 * asks the pool again. On Postgres that is a second connection; on one session it must wait.
 * The cookie is a signed, made-up bootstrap token: enough for the hook to query, not to admit.
 */
import { describe, expect, it } from 'vitest';
import { hashSecret, signValue } from '../../../apps/server/src/services/spaces/security.ts';
import { sessionStats } from '../pg-on-pglite.ts';
import { loadFixture, startSpace } from '../space-harness.ts';
import { BACKEND, freePort, record } from './backend.ts';

const AUTH_SECRET = 'maya-acme-auth-secret-0123456789abcdef';

describe(`password sign-up on ${BACKEND}`, () => {
  it('answers a sign-up whose admission hook reads the pool', async () => {
    const space = await startSpace({ backend: BACKEND, port: await freePort() });
    try {
      const started = Date.now();
      const response = await fetch(`${space.baseUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: space.baseUrl,
          cookie: `community_bootstrap=${encodeURIComponent(signValue('made-up-token', AUTH_SECRET))}`,
        },
        body: JSON.stringify({
          name: 'Ana',
          email: 'ana@acme.test.invalid',
          password: 'Acme-pass-0123',
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const body = await response.text();
      const ms = Date.now() - started;
      const stats = BACKEND === 'pglite' ? sessionStats(space.databaseUrl) : null;
      record(
        `sign-up answered ${response.status} in ${ms} ms: ${body.slice(0, 160)}; session ${JSON.stringify(stats)}`
      );
      // On Postgres the hook refuses at once: no grant, no invite.
      expect(response.status).toBe(403);
      expect(ms).toBeLessThan(5_000);
    } finally {
      await space.stop();
    }
  });

  it('completes an admitted sign-up (an owner claim) end to end', async () => {
    const space = await startSpace({ backend: BACKEND, port: await freePort() });
    try {
      const community = await space.pool.query<{ id: string }>(
        `INSERT INTO communities(name,admission_policy,lifecycle) VALUES('Acme','closed','pending_owner') RETURNING id`
      );
      const token = 'made-up-owner-claim-token-0123456789';
      await space.pool.query(
        `INSERT INTO bootstrap_grants(token_hash,expires_at,purpose,community_id)
         VALUES($1, now() + interval '1 hour', 'owner_claim', $2)`,
        [hashSecret(token), community.rows[0].id]
      );
      const started = Date.now();
      const response = await fetch(`${space.baseUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: space.baseUrl,
          cookie: `community_bootstrap=${encodeURIComponent(signValue(token, AUTH_SECRET))}`,
        },
        body: JSON.stringify({
          name: 'Maya',
          email: 'maya@acme.test.invalid',
          password: 'Acme-pass-0123',
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const body = await response.text();
      const ms = Date.now() - started;
      const stats = BACKEND === 'pglite' ? sessionStats(space.databaseUrl) : null;
      record(
        `admitted sign-up answered ${response.status} in ${ms} ms: ${body.slice(0, 160)}; session ${JSON.stringify(stats)}`
      );
      expect(response.status).toBe(200);
      expect(ms).toBeLessThan(5_000);
    } finally {
      await space.stop();
    }
  });

  it('completes an invited sign-up (no mail on this host) end to end', async () => {
    const space = await startSpace({ backend: BACKEND, port: await freePort() });
    try {
      const fixture = await loadFixture(space, 1);
      const owner = await space.pool.query<{ id: string }>(
        "SELECT id FROM members WHERE community_id=$1 AND role='owner'",
        [fixture.communityId]
      );
      const invite = await space.pool.query<{ id: string }>(
        `INSERT INTO invites(community_id,issuer_member_id,token_hash,seat_limit,expires_at)
         VALUES($1,$2,$3,5,now() + interval '1 day') RETURNING id`,
        [fixture.communityId, owner.rows[0].id, hashSecret('made-up-invite-token')]
      );
      const admission = 'made-up-admission-token-0123456789';
      await space.pool.query(
        `INSERT INTO pending_admissions(invite_id,community_id,token_hash,expires_at)
         VALUES($1,$2,$3,now() + interval '1 hour')`,
        [invite.rows[0].id, fixture.communityId, hashSecret(admission)]
      );
      const started = Date.now();
      const response = await fetch(`${space.baseUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: space.baseUrl,
          cookie: `community_admission=${encodeURIComponent(signValue(admission, AUTH_SECRET))}`,
        },
        body: JSON.stringify({
          name: 'Ana',
          email: 'ana@acme.test.invalid',
          password: 'Acme-pass-0123',
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const body = await response.text();
      const ms = Date.now() - started;
      const stats = BACKEND === 'pglite' ? sessionStats(space.databaseUrl) : null;
      record(
        `invited sign-up answered ${response.status} in ${ms} ms: ${body.slice(0, 160)}; session ${JSON.stringify(stats)}`
      );
      expect(response.status).toBe(200);
      expect(ms).toBeLessThan(5_000);
    } finally {
      await space.stop();
    }
  });
});

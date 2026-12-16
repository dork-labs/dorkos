/**
 * Sign-ins, accounts and API keys in the audit log (spec `audit-trail` PR2),
 * through the real Better Auth endpoints: Better Auth keeps state, not
 * history, so these rows are the only record that any of it happened.
 * Records that carry where a sign-in came from are admins-only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations, auditEvents, type Db } from '@dorkos/db';
import { getAuth, initAuth } from '../index.js';
import { createApiApp } from '../../../../http/api-chain.js';
import { mountBetterAuth } from '../../../../http/better-auth.js';
import { frontDoorListener } from '../../../../http/front-door.js';
import { createStepUpRoutes } from '../../../../routes/step-up.js';
import { MainRequestAdmission } from '../../lifecycle/main-request-admission.js';
import { resetHeldStepUpsForTests } from '../step-up/step-up-holds.js';
import { configManager, initConfigManager } from '../../config-manager.js';
import { env } from '../../../../env.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';

const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;

const EMAIL = 'owner' + '@' + 'dork.test';
const PASSWORD = 'correct-horse-battery-staple';
const HOST = `localhost:${env.DORKOS_PORT}`;
const ORIGIN = `http://${HOST}`;

/** A POST from the app's own page, through the production `/api` chain. */
const post = (url: string) =>
  request(fixtureServer).post(url).set('Host', HOST).set('Origin', ORIGIN);

/**
 * Send a write the chain holds for the owner's password (API keys, signing
 * other devices out), confirm it, and answer what the write itself returned.
 */
async function confirmed(
  held: Awaited<ReturnType<typeof post>>,
  cookies: string[]
): Promise<{ status: number; body: Record<string, unknown> }> {
  expect(held.status).toBe(428);
  const res = await post(`/api/step-up/${held.body.heldActionId}/password`)
    .set('Cookie', cookies)
    .send({ password: PASSWORD });
  expect(res.body.ok).toBe(true);
  return { status: res.body.status, body: res.body.result };
}

describe('auth events in the audit log (integration)', () => {
  let tmpDir: string;
  let db: Db;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-auth-audit-'));
    initConfigManager(tmpDir);
    // Login on, as it is once an owner account exists.
    configManager.set('auth', { enabled: true });
    db = createDb(path.join(tmpDir, 'auth-audit.db'));
    runMigrations(db);
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    initAuth(db, tmpDir);
    const app = createApiApp({
      admission: new MainRequestAdmission(),
      beforeBodyParsing: (early) => mountBetterAuth(early, { auth: getAuth()!, maxAttempts: 1000 }),
    });
    app.route('/api/step-up', createStepUpRoutes());
    fixtureTarget.mount(frontDoorListener(app));
  });

  afterAll(() => {
    resetHeldStepUpsForTests();
    resetAuditTrail();
    db.$client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /**
   * Rows written since `from`, as [action, visibility]. The password
   * confirmation a held write needs is on record as its own `step-up.confirm`
   * row; it is not an auth event, so it is left out here.
   */
  const rowsSince = (from: number) =>
    db
      .select()
      .from(auditEvents)
      .all()
      .filter((row) => row.seq > from && row.action !== 'step-up.confirm')
      .map((row) => [row.action, row.visibility]);
  const lastSeq = () => db.select().from(auditEvents).all().at(-1)?.seq ?? 0;

  let cookies: string[];

  it('records the owner account, linked to the install id it was known by', async () => {
    const res = await post('/api/auth/sign-up/email').send({
      email: EMAIL,
      password: PASSWORD,
      name: 'Dorian',
    });
    expect(res.status).toBe(200);

    const linked = db
      .select()
      .from(auditEvents)
      .all()
      .find((row) => row.action === 'account.linked');
    expect(linked).toBeDefined();
    expect(JSON.parse(linked!.change!)).toEqual([
      { field: 'accountId', before: 'install:inst-1', after: linked!.actorId },
    ]);
  });

  it('records a sign-in as an admins-only row, with where it came from', async () => {
    const from = lastSeq();
    const res = await post('/api/auth/sign-in/email')
      .set('User-Agent', 'audit-test-agent')
      .send({ email: EMAIL, password: PASSWORD });
    expect(res.status).toBe(200);
    // The cookie pairs, as a browser sends them back.
    cookies = (res.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]);

    expect(rowsSince(from)).toEqual([['auth.signed_in', 'admins']]);
    const row = db.select().from(auditEvents).all().at(-1)!;
    expect(JSON.parse(row.source)).toMatchObject({ userAgent: 'audit-test-agent' });
  });

  it('records a failed sign-in, naming nobody', async () => {
    const from = lastSeq();
    const res = await post('/api/auth/sign-in/email').send({
      email: EMAIL,
      password: 'wrong-password-entirely',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);

    expect(rowsSince(from)).toEqual([['auth.sign_in_failed', 'admins']]);
    expect(db.select().from(auditEvents).all().at(-1)).toMatchObject({
      actorId: 'unidentified',
      outcome: 'refused',
    });
  });

  it('records an API key created and revoked, without the key', async () => {
    let from = lastSeq();
    const created = await confirmed(
      await post('/api/auth/api-key/create').set('Cookie', cookies).send({ name: 'cli' }),
      cookies
    );
    expect(created.status).toBe(200);
    expect(rowsSince(from)).toEqual([['api_key.created', 'space']]);
    expect(JSON.stringify(db.select().from(auditEvents).all())).not.toContain(
      created.body.key as string
    );

    from = lastSeq();
    const deleted = await post('/api/auth/api-key/delete')
      .set('Cookie', cookies)
      .send({ keyId: created.body.id });
    expect(deleted.status).toBe(200);
    expect(rowsSince(from)).toEqual([['api_key.revoked', 'space']]);
  });

  it('records revoking every other sign-in as a revocation, not a sign-out', async () => {
    // A second sign-in, so there is another session to revoke.
    await post('/api/auth/sign-in/email').send({ email: EMAIL, password: PASSWORD });
    const from = lastSeq();
    const res = await confirmed(
      await post('/api/auth/revoke-other-sessions').set('Cookie', cookies).send({}),
      cookies
    );
    expect(res.status).toBe(200);
    // Every other session goes (the sign-up's own and the one just made), and
    // each is a revocation.
    const rows = rowsSince(from);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(new Set(rows.map(([action, visibility]) => `${action}:${visibility}`))).toEqual(
      new Set(['auth.session_revoked:admins'])
    );
  });

  it('records a sign-out', async () => {
    const from = lastSeq();
    const res = await post('/api/auth/sign-out').set('Cookie', cookies).send({});
    expect(res.status).toBe(200);
    expect(rowsSince(from)).toEqual([['auth.signed_out', 'admins']]);
  });

  it('names an expired session as expired, whatever removed it', async () => {
    const { sessionEndReason } = await import('../auth-audit.js');
    const past = new Date(Date.now() - 1000);
    expect(sessionEndReason({ userId: 'u', expiresAt: past }, '/get-session').action).toBe(
      'auth.session_expired'
    );
    expect(sessionEndReason({ userId: 'u' }, '/revoke-session').action).toBe(
      'auth.session_revoked'
    );
    expect(sessionEndReason({ userId: 'u' }, undefined).action).toBe('auth.session_ended');
  });
});

/**
 * A program's claim doors (DOR-5463) through the real `/api` chain: the session gate with real
 * Better Auth keys on a throwaway database, the caller builder, the `program` caller bar and the
 * capability mount, on each door's REST path and on `/invoke` (`dorkos call`).
 *
 * Security's rows (t1j round 2 term a, round 3): the bar refuses an agent header, an agent bearer,
 * an approval token, a cookie alone and a cookie beside a key, on REST and `/invoke` alike; a key
 * that fails to verify with login off is `401`, never the person; no answer names a key, a key's
 * name or another holder; and a revoked key's claim ends.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { user, workProgramClaims, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { capabilityGroup } from '../../../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import { createCapabilitiesInvokeRoutes } from '../../../../routes/capabilities-invoke.js';
import { configManager, initConfigManager } from '../../../core/config-manager.js';
import { initAuth } from '../../../core/auth/index.js';
import { onProgramKeyVerified } from '../../../core/auth/session-gate.js';
import { composeRegistry } from '../../../core/capabilities/index.js';
import { liveProgramIds } from '../../../core/auth/programs/program-store.js';
import { programDomain } from '../../../core/auth/programs/program-capabilities.js';
import { personBarPassed } from '../../../core/capabilities/context/owner-authority.js';
import { setCallerOwnerReader } from '../../../../routes/capability-caller.js';
import { wirePrograms } from '../../../../startup/programs.js';
import type { ProgramClaimChange } from '../program-claim-links.js';
import { programClaimDomain } from '../program-claim-capabilities.js';
import { ProgramClaimService } from '../program-claim-service.js';

const home = mkdtempSync(path.join(tmpdir(), 'dorkos-program-claims-'));
const target = swappableServer();
afterAll(() => rmSync(home, { recursive: true, force: true }));

let db: Db;
let auth: ReturnType<typeof initAuth>;
let cookie = '';
const keys = { nightly: '', backfill: '' };
const keyIds = { nightly: '', backfill: '' };
let service: ProgramClaimService;
let stopRenewing: () => void;
/** The service's clock, pinned so claim times are told apart without waiting. */
let clock: number;
/** Every change the service handed its recorder, as the work graph would record it. */
let changes: ProgramClaimChange[];

beforeAll(async () => {
  initConfigManager(home);
  db = createTestDb();
  auth = initAuth(db, home);
  const signUp = await auth.api.signUpEmail({
    body: { email: 'owner' + '@' + 'dork.test', password: 'made-up-pass-phrase', name: 'Owner' },
    asResponse: true,
  });
  cookie = signUp.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  const ownerId = db.select().from(user).get()!.id;
  for (const name of Object.keys(keys) as (keyof typeof keys)[]) {
    const created = await auth.api.createApiKey({ body: { userId: ownerId, name } });
    keys[name] = created.key;
    keyIds[name] = created.id;
  }
}, 60_000);

beforeEach(() => {
  configManager.set('auth', { ...configManager.get('auth'), enabled: false });
  db.delete(workProgramClaims).run();
  clock = Date.now();
  changes = [];
  service = new ProgramClaimService({
    db,
    now: () => clock,
    liveKeys: (ids) => liveProgramIds(db, ids),
    recordChange: (_tx, change) => void changes.push(change),
    audit: () => {},
  });
  stopRenewing?.();
  stopRenewing = onProgramKeyVerified((keyId) => service.renew(keyId));
  const deps = { programClaimDeps: { service } };
  target.mount(
    honoGroupListener([
      capabilityGroup(programClaimDomain, deps),
      {
        path: '/api/capabilities',
        routes: createCapabilitiesInvokeRoutes(
          composeRegistry([programClaimDomain], { logger: noopLogger, ...deps })
        ),
      },
    ])
  );
});

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

/** Claim over REST, as a program. */
function claim(headers: Record<string, string>, body: Record<string, unknown>) {
  return request(target.server).post('/api/program-claims').set(headers).send(body);
}

/** Call a door through `/invoke`, as `dorkos call` does. */
function invoke(id: string, headers: Record<string, string>, input: Record<string, unknown>) {
  return request(target.server).post(`/api/capabilities/${id}/invoke`).set(headers).send(input);
}

describe('a program claims, lists and releases', () => {
  it('claims on REST, with the note back and when it lapses', async () => {
    const res = await claim(bearer(keys.nightly), { ref: 'dor-1234', note: 'fixing it' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      renewed: false,
      claim: { ref: 'DOR-1234', note: 'fixing it' },
      others: [],
    });
    expect(Date.parse(res.body.claim.lapsesAt) - Date.parse(res.body.claim.lastSeenAt)).toBe(
      2 * 60 * 60 * 1000
    );
  });

  it('claims through /invoke too, and claiming again renews', async () => {
    await invoke('work-claims.create_program_claim', bearer(keys.nightly), { ref: 'DOR-1' });
    const again = await invoke('work-claims.create_program_claim', bearer(keys.nightly), {
      ref: 'DOR-1',
    });
    expect(again.status).toBe(200);
    expect(again.body.renewed).toBe(true);
  });

  it('refuses another of the owner’s programs with claim_held, naming no one', async () => {
    await claim(bearer(keys.nightly), { ref: 'DOR-1', note: 'secret plan' });
    const res = await claim(bearer(keys.backfill), { ref: 'DOR-1' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'claim_held', detail: 'Held by someone else.' });
    const text = JSON.stringify(res.body);
    for (const leak of [keyIds.nightly, keys.nightly, 'nightly', 'secret plan']) {
      expect(text).not.toContain(leak);
    }
  });

  it('takes only the item: a chat or holder named in the input is refused', async () => {
    const res = await claim(bearer(keys.nightly), { ref: 'DOR-1', sessionId: 'chat-a' });
    expect(res.status).toBe(400);
    const other = await claim(bearer(keys.nightly), { ref: 'DOR-1', keyId: keyIds.backfill });
    expect(other.status).toBe(400);
  });

  // A pull request's ref holds a `/`, which Remote Access refuses encoded in a path (DOR-4212).
  it('releases only its own claim, a ref holding a slash in the query', async () => {
    await claim(bearer(keys.nightly), { ref: 'dork-labs/dorkos#42' });
    const path = `/api/program-claims?ref=${encodeURIComponent('dork-labs/dorkos#42')}`;
    const theirs = await request(target.server).delete(path).set(bearer(keys.backfill));
    expect(theirs.status).toBe(403);
    // The shared refusal every door gives for someone else's thing: one meaning, one code.
    expect(theirs.body).toMatchObject({
      code: 'forbidden',
      detail: 'That belongs to someone else.',
    });
    const mine = await request(target.server).delete(path).set(bearer(keys.nightly));
    expect(mine.status).toBe(204);
    const gone = await request(target.server).delete(path).set(bearer(keys.nightly));
    expect(gone.status).toBe(404);
  });

  it('lists its own claims newest first, paged, with a cursor only it can use', async () => {
    for (const ref of ['DOR-1', 'DOR-2', 'DOR-3']) {
      await claim(bearer(keys.nightly), { ref });
      clock += 1_000;
    }
    await claim(bearer(keys.backfill), { ref: 'DOR-9' });
    const first = await request(target.server)
      .get('/api/program-claims?limit=2')
      .set(bearer(keys.nightly));
    expect(first.status).toBe(200);
    expect(first.body.claims.map((c: { ref: string }) => c.ref)).toEqual(['DOR-3', 'DOR-2']);
    const next = await request(target.server)
      .get(`/api/program-claims?limit=2&cursor=${first.body.nextCursor}`)
      .set(bearer(keys.nightly));
    expect(next.body).toMatchObject({ claims: [{ ref: 'DOR-1' }], nextCursor: null });
    const stolen = await request(target.server)
      .get(`/api/program-claims?limit=2&cursor=${first.body.nextCursor}`)
      .set(bearer(keys.backfill));
    expect(stolen.status).toBe(400);
  });

  it('keeps a claim alive on any verified call the program makes', async () => {
    await claim(bearer(keys.nightly), { ref: 'DOR-1' });
    // Last seen an hour ago, inside the idle limit; any call the key makes renews it.
    const recent = new Date(clock - 60 * 60 * 1000).toISOString();
    db.update(workProgramClaims).set({ lastSeenAt: recent }).run();
    await request(target.server).get('/api/program-claims').set(bearer(keys.nightly));
    const row = db.select().from(workProgramClaims).get()!;
    expect(row.lastSeenAt > recent).toBe(true);
  });
});

describe('the program bar', () => {
  const doors = [
    ['REST', (headers: Record<string, string>) => claim(headers, { ref: 'DOR-7' })],
    [
      '/invoke',
      (headers: Record<string, string>) =>
        invoke('work-claims.create_program_claim', headers, { ref: 'DOR-7' }),
    ],
  ] as const;

  describe.each(doors)('on %s', (_door, call) => {
    it('refuses an agent header beside a key with the one fixed sentence', async () => {
      const res = await call({ ...bearer(keys.nightly), 'x-dorkos-agent': 'made-up-agent-token' });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        code: 'program_key_required',
        detail: 'Only a program with its own API key can do that.',
      });
    });

    it('refuses an approval-token retry beside a key', async () => {
      const res = await call({ ...bearer(keys.nightly), 'x-dorkos-approval': 'approval-1' });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('program_key_required');
    });

    it('refuses a browser session alone', async () => {
      const res = await call({ cookie });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('program_key_required');
    });

    it('refuses a cookie beside a key, read as neither: the gate answers 401', async () => {
      const res = await call({ cookie, ...bearer(keys.nightly) });
      expect(res.status).toBe(401);
    });

    it('refuses an agent’s token sent as a bearer: it is no key, 401', async () => {
      const res = await call(bearer('made-up-agent-token'));
      expect(res.status).toBe(401);
    });

    it('answers a key that fails to verify with login off 401, never as the person', async () => {
      for (const bad of ['dork_never_issued_key', 'not a key at all']) {
        const res = await call({ authorization: `Bearer ${bad}` });
        expect(res.status).toBe(401);
      }
      expect(db.select().from(workProgramClaims).all()).toEqual([]);
    });
  });

  it('lets the same key through with login on', async () => {
    configManager.set('auth', { ...configManager.get('auth'), enabled: true });
    expect((await claim(bearer(keys.nightly), { ref: 'DOR-8' })).status).toBe(200);
  });
});

describe('a revoke, through program.revoke', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    setCallerOwnerReader(() => null);
  });

  // Security: a revoked key's claims end at once, released, not at the next sweep.
  it('ends the program’s claims at once, released, and the key can’t call again', async () => {
    vi.stubEnv('DORK_HOME', home);
    const ownerId = db.select().from(user).get()!.id;
    setCallerOwnerReader(() => ownerId);
    const created = await auth.api.createApiKey({ body: { userId: ownerId, name: 'temp' } });
    expect((await claim(bearer(created.key), { ref: 'DOR-5' })).status).toBe(200);
    // The revoke hook as boot wires it (`startup/steps/capabilities.ts`).
    const { programDeps } = wirePrograms(db, {
      onRevoked: (keyId) => service.endForKey(keyId),
    });
    const programs = composeRegistry([programDomain], { logger: noopLogger, programDeps });
    await programs.invoke(
      'program.revoke',
      { programId: created.id },
      { personBar: personBarPassed('person') }
    );
    expect(db.select().from(workProgramClaims).all()).toEqual([]);
    expect(changes.at(-1)).toMatchObject({
      transition: 'released',
      keyId: created.id,
      writer: 'program-removed',
    });
    expect((await claim(bearer(created.key), { ref: 'DOR-5' })).status).toBe(401);
    // Free for the owner's other programs again.
    expect((await claim(bearer(keys.backfill), { ref: 'DOR-5' })).status).toBe(200);
  });

  it('still succeeds when ending the claims fails: the sweep ends them later', async () => {
    vi.stubEnv('DORK_HOME', home);
    const ownerId = db.select().from(user).get()!.id;
    setCallerOwnerReader(() => ownerId);
    const created = await auth.api.createApiKey({ body: { userId: ownerId, name: 'temp-2' } });
    const { programDeps } = wirePrograms(db, {
      onRevoked: () => {
        throw new Error('SQLITE_BUSY: database is locked');
      },
    });
    const programs = composeRegistry([programDomain], { logger: noopLogger, programDeps });
    await expect(
      programs.invoke(
        'program.revoke',
        { programId: created.id },
        { personBar: personBarPassed('person') }
      )
    ).resolves.toBeUndefined();
  });
});

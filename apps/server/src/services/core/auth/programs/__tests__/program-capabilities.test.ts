/**
 * The owner's programs on `/api/programs` (DOR-5313), behind the real chain,
 * a real owner with a real sign-in, real Better Auth keys, the real step-up
 * routes and the real store. Security's write split (t1j round 2) each with a
 * row: what waits for "Confirm it's you" is decided from the stored program,
 * and a confirmation is good for one program and one exact change.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apikey, eq, user as userTable } from '@dorkos/db';
import type { ProgramLevel } from '@dorkos/shared/program-schemas';

import type { AccountIds } from '../../../../audit/account-ids.js';
import type { AuditLog } from '../../../../audit/audit-log.js';
import { initAuditTrail, recordAudit, resetAuditTrail } from '../../../../audit/audit-trail.js';
import { logger } from '../../../../../lib/logger.js';
import { composeRegistry } from '../../../capabilities/index.js';
import { personBarPassed } from '../../../capabilities/context/owner-authority.js';
import {
  ConfirmFirstRequired,
  personConfirmed,
} from '../../../capabilities/declarations/confirm-first.js';
import { resetHeldStepUpsForTests } from '../../step-up/step-up-holds.js';
import { decideSessionGate } from '../../session-gate.js';
import { createCapabilityHttpRoutes } from '../../../../../routes/capability-http.js';
import { frontDoorStepUpHarness } from '../../../../../routes/__tests__/front-door-step-up-harness.js';
import { programDomain, type ProgramDeps } from '../program-capabilities.js';
import { programDepsFor } from '../program-deps.js';

const home = mkdtempSync(path.join(tmpdir(), 'dorkos-programs-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

let deps: ProgramDeps;
let registry: ReturnType<typeof composeRegistry>;

const owner = frontDoorStepUpHarness(() => {
  const ownerId = () => owner.db().select().from(userTable).get()?.id ?? null;
  deps = programDepsFor(owner.db(), home, () => {}, recordAudit, ownerId).programDeps;
  registry = composeRegistry([programDomain], { logger: logger as never, programDeps: deps });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: programDomain.capabilities,
      }),
    },
  ];
});

/** Every audit row asked for. */
let audited: unknown[] = [];

beforeEach(() => {
  resetHeldStepUpsForTests();
  audited = [];
  initAuditTrail({
    log: { record: (row: unknown) => (audited.push(row), row) } as never as AuditLog,
    accounts: new Proxy({}, { get: () => () => 'made-up-actor' }) as AccountIds,
  });
});
afterAll(() => resetAuditTrail());

/** Make a program through the door: held, then confirmed. Its view and key. */
async function make(body: Record<string, unknown>) {
  const asked = await owner.call('post', '/api/programs').send(body);
  expect(asked.status).toBe(428);
  const done = await owner.confirm(asked.body.heldActionId as string);
  expect(done.body).toMatchObject({ ok: true, status: 201 });
  return done.body.result as { programId: string; key: string; name: string };
}

/** A program made straight through the deps, set as given: for rows about updates. */
async function seed(name: string, level: ProgramLevel | null = null, reach: 'own' | 'all' = 'own') {
  const ownerId = deps.ownerId()!;
  const made = await deps.createKey(ownerId, name);
  const { writeProgram, getProgram } = await import('../program-store.js');
  writeProgram(owner.db(), getProgram(owner.db(), ownerId, made.id)!, { level, reach }, ownerId);
  return made;
}

const patch = (id: string, body: Record<string, unknown>) =>
  owner.call('patch', `/api/programs/${id}`).send(body);

describe('making a program', () => {
  it('waits for the owner, then answers its key once, never in a log or the audit', async () => {
    const spies = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level)
    );
    try {
      const made = await make({ name: 'Nightly report', reach: 'own' });
      expect(made.key.length).toBeGreaterThan(20);
      const list = await owner.call('get', '/api/programs');
      expect(list.status).toBe(200);
      const listed = JSON.stringify(list.body);
      expect(listed).toContain(made.programId);
      expect(listed).not.toContain(made.key);
      expect(listed).not.toContain(made.key.slice(0, 6));
      const logged = JSON.stringify(spies.map((spy) => spy.mock.calls));
      expect(logged).not.toContain(made.key);
      expect(JSON.stringify(audited)).not.toContain(made.key);
      expect(audited).toContainEqual(
        expect.objectContaining({ action: 'program.created', outcome: 'ok' })
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('answers with Cache-Control: no-store on the door and on the confirm', async () => {
    const asked = await owner.call('post', '/api/programs').send({ name: 'No store' });
    expect(asked.headers['cache-control']).toBe('no-store');
    const done = await owner.confirm(asked.body.heldActionId as string);
    expect(done.headers['cache-control']).toBe('no-store');
  });
});

describe('changing a program (Security t1j round 2)', () => {
  it('holds a mixed change: lowering one thing and raising another gives more', async () => {
    const made = await seed('Mixed', { asks: 'when-risky', reach: 'edit' });
    const res = await patch(made.id, { level: null, wordsTrusted: true });
    expect(res.status).toBe(428);
  });

  it('holds widening the reach from its own conversations to all chats', async () => {
    const made = await seed('Widen');
    expect((await patch(made.id, { reach: 'all' })).status).toBe(428);
  });

  it('holds a looser level, and runs it once confirmed', async () => {
    const made = await seed('Raise');
    const asked = await patch(made.id, { level: { asks: 'when-risky', reach: 'edit' } });
    expect(asked.status).toBe(428);
    const done = await owner.confirm(asked.body.heldActionId as string);
    expect(done.body).toMatchObject({ ok: true, result: { level: { reach: 'edit' } } });
  });

  it('runs a change that only lowers, narrows or renames at once', async () => {
    const made = await seed('Lower', { asks: 'never', reach: 'workspace' }, 'all');
    const res = await patch(made.id, {
      name: 'Lowered',
      level: { asks: 'always', reach: 'read' },
      reach: 'own',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Lowered', reach: 'own', carriedOver: false });
  });

  it('refuses a confirmation spent on another program, or on a wider change', async () => {
    const a = await seed('Confirmed A');
    const b = await seed('Other B');
    const confirmedForA = { programId: a.id, reach: 'all' };
    const asPerson = { personBar: personBarPassed('person') };
    await expect(
      registry.invoke(
        'program.update',
        { programId: b.id, reach: 'all' },
        { ...asPerson, confirmed: personConfirmed('program.update', confirmedForA) }
      )
    ).rejects.toBeInstanceOf(ConfirmFirstRequired);
    await expect(
      registry.invoke(
        'program.update',
        { ...confirmedForA, wordsTrusted: true },
        { ...asPerson, confirmed: personConfirmed('program.update', confirmedForA) }
      )
    ).rejects.toBeInstanceOf(ConfirmFirstRequired);
  });

  it('refuses a confirm when the program changed while the sheet was up', async () => {
    const made = await seed('Moved');
    const asked = await patch(made.id, { reach: 'all' });
    expect(asked.status).toBe(428);
    expect((await patch(made.id, { name: 'Renamed meanwhile' })).status).toBe(200);
    const done = await owner.confirm(asked.body.heldActionId as string);
    expect(done.body).toMatchObject({ status: 412 });
    const { getProgram } = await import('../program-store.js');
    expect(getProgram(owner.db(), deps.ownerId()!, made.id)).toMatchObject({ reach: 'own' });
  });
});

describe('the command line’s saved key', () => {
  it('is never raised or trusted, and may still be lowered or renamed', async () => {
    const made = await seed('Command line');
    writeFileSync(path.join(home, 'api-key'), `${made.key}\n`);
    await deps.savedKey.refresh();
    for (const body of [{ wordsTrusted: true }, { level: { asks: 'never', reach: 'edit' } }]) {
      const res = await patch(made.id, body);
      expect(res.status).toBe(400);
      expect(res.body.detail).toBe(
        'This is the command line’s own key. Make a separate key to do more.'
      );
    }
    expect((await patch(made.id, { name: 'CLI' })).body).toMatchObject({ savedKey: true });
  });
});

describe('a program that is not yours', () => {
  it('answers the same 404 for an unknown id and another account’s key', async () => {
    const db = owner.db();
    const now = new Date();
    db.insert(userTable)
      .values({
        id: 'user-other',
        name: 'Other',
        email: 'other@made-up.test',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const theirs = await deps.createKey('user-other', 'Theirs');
    const strip = (body: Record<string, unknown>) => ({ ...body, instance: undefined });
    for (const method of ['patch', 'delete'] as const) {
      const unknown = await owner.call(method, '/api/programs/no-such-key').send({ name: 'x' });
      const other = await owner.call(method, `/api/programs/${theirs.id}`).send({ name: 'x' });
      expect(unknown.status).toBe(404);
      expect(other.status).toBe(404);
      expect(strip(other.body)).toEqual(strip(unknown.body));
    }
    expect(db.select().from(apikey).where(eq(apikey.id, theirs.id)).get()).toBeDefined();
  });
});

describe('listing', () => {
  it('pages newest first, with an id tie-break, and never a key', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await owner.call(
        'get',
        `/api/programs?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      );
      expect(res.status).toBe(200);
      expect(res.body.programs.length).toBeLessThanOrEqual(2);
      seen.push(...res.body.programs.map((p: { createdAt: string }) => p.createdAt));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect([...seen].sort().reverse()).toEqual(seen);
    expect(seen.length).toBeGreaterThan(2);
  });
});

describe('revoking', () => {
  it('refuses the key on its very next request', async () => {
    const made = await seed('Revoke me');
    const gate = () =>
      decideSessionGate('GET', '/api/config', {
        headers: { host: 'localhost:4242', authorization: `Bearer ${made.key}` },
        peerAddress: '127.0.0.1',
        ingress: 'direct',
      });
    expect((await gate()).allowed).toBe(true);
    expect((await owner.call('delete', `/api/programs/${made.id}`)).status).toBe(204);
    expect(await gate()).toEqual({ allowed: false });
  });
});

describe('a program managing programs', () => {
  it('is refused on every door: a key is never the person', async () => {
    const made = await seed('Not a person');
    const asProgram = { personBar: personBarPassed('program') };
    const calls = [
      ['program.list', {}],
      ['program.update', { programId: made.id, name: 'x' }],
      ['program.revoke', { programId: made.id }],
    ] as const;
    for (const [id, input] of calls) {
      await expect(registry.invoke(id, input, asProgram)).rejects.toMatchObject({
        payload: { code: 'PROGRAM_PERSON_ONLY' },
      });
    }
  });
});

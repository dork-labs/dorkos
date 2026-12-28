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
import { apikey, eq, programCallers, user as userTable } from '@dorkos/db';
import {
  PROGRAM_FILES_NEED_ALL_CHATS,
  PROGRAM_LEVELS,
  PROGRAM_NAME_MAX,
  programLevelName,
  type ProgramLevel,
} from '@dorkos/shared/program-schemas';

import { AccountIds } from '../../../../record/audit/account-ids.js';
import { AuditLog } from '../../../../record/audit/audit-log.js';
import {
  initAuditTrail,
  recordAudit,
  resetAuditTrail,
} from '../../../../record/audit/audit-trail.js';
import { logger } from '../../../../../lib/logger.js';
import { composeRegistry } from '../../../capabilities/index.js';
import { personBarPassed } from '../../../capabilities/context/owner-authority.js';
import {
  ConfirmFirstRequired,
  type ConfirmFirstSheet,
  personConfirmed,
  type FrontDoorConfirmFirst,
} from '../../../capabilities/declarations/confirm-first.js';
import { resetHeldStepUpsForTests } from '../../step-up/step-up-holds.js';
import { decideSessionGate } from '../../session-gate.js';
import { createCapabilityHttpRoutes } from '../../../../../routes/capability-http.js';
import { frontDoorStepUpHarness } from '../../../../../routes/__tests__/front-door-step-up-harness.js';
import {
  programDomain,
  updateProgramCapability,
  type ProgramDeps,
} from '../program-capabilities.js';
import { programDepsFor } from '../program-deps.js';
import { getProgram, writeProgram } from '../program-store.js';
import { registerWithCredential } from '../live-program-connections.js';
import { lastRemoteMcpUseAt, recordRemoteMcpSession } from '../../remote-mcp-audit.js';

const home = mkdtempSync(path.join(tmpdir(), 'dorkos-programs-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

let deps: ProgramDeps;
let registry: ReturnType<typeof composeRegistry>;

/** The carried-over notice's Inbox half: what was raised and closed, and the open one. */
const inbox = { said: [] as string[], open: undefined as string | undefined };
const notice = {
  raise: (n: { since: string }) => void (inbox.said.push('raise'), (inbox.open = n.since)),
  resolve: () => void (inbox.said.push('resolve'), (inbox.open = undefined)),
  openSince: () => inbox.open,
};

/** The files notices' half: nothing here reads them (`startup/__tests__/programs-notice.test.ts`). */
const quiet = { raise: () => undefined, resolve: () => undefined, openSince: () => undefined };

const owner = frontDoorStepUpHarness(() => {
  const ownerId = () => owner.db().select().from(userTable).get()?.id ?? null;
  deps = programDepsFor(
    owner.db(),
    home,
    recordAudit,
    ownerId,
    { carriedOver: notice, files: { allChats: quiet, ownChats: async () => undefined } },
    lastRemoteMcpUseAt
  ).programDeps;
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
let audited: { action: string; actor: { kind: string; accountId: string } }[] = [];

beforeEach(() => {
  resetHeldStepUpsForTests();
  audited = [];
  // The real actor path: the request's audit scope, resolved against the real owner.
  const readOwnerAccount = () => {
    const row = owner.db().select().from(userTable).get();
    return row ? { id: row.id, name: row.name } : null;
  };
  initAuditTrail({
    log: {
      record: (row: never) => (audited.push(row), row),
      query: () => ({ events: [] }),
    } as never as AuditLog,
    accounts: new AccountIds({ db: owner.db(), installId: 'inst-1', readOwnerAccount }),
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
async function seed(
  name: string,
  level: ProgramLevel | null = null,
  reach: 'own' | 'all' = 'own',
  files?: boolean
) {
  const ownerId = deps.ownerId()!;
  const made = await deps.createKey(ownerId, name);
  writeProgram(owner.db(), made.id, { level, reach, files }, ownerId);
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
      const ownerId = deps.ownerId()!;
      const changed = await patch(made.programId, { name: 'Nightly' });
      expect(changed.status).toBe(200);
      expect((await owner.call('delete', `/api/programs/${made.programId}`)).status).toBe(204);
      // Each as the person who did it: never the program, never DorkOS.
      const programRows = audited.filter(({ action }) => action.startsWith('program.'));
      expect(programRows.map(({ action, actor }) => [action, actor.kind, actor.accountId])).toEqual(
        [
          ['program.created', 'person', ownerId],
          ['program.updated', 'person', ownerId],
          ['program.revoked', 'person', ownerId],
        ]
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('never shows the key in an error, and takes back a key whose making failed', async () => {
    const minted = vi.spyOn(deps, 'createKey');
    vi.spyOn(deps, 'audit').mockImplementationOnce(() => {
      throw new Error('The audit table is closed');
    });
    const spies = (['debug', 'info', 'warn', 'error'] as const).map((l) => vi.spyOn(logger, l));
    try {
      const asked = await owner.call('post', '/api/programs').send({ name: 'Fails late' });
      const done = await owner.confirm(asked.body.heldActionId as string);
      expect(done.body).toMatchObject({ ok: true, status: 500 });
      const { id, key } = await minted.mock.results[0]!.value;
      expect(JSON.stringify(done.body)).not.toContain(key);
      expect(JSON.stringify(spies.map((spy) => spy.mock.calls))).not.toContain(key);
      expect(owner.db().select().from(apikey).where(eq(apikey.id, id)).get()).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('refuses a name one over the limit with 400, before any hold, on make and rename', async () => {
    const made = await seed('Short');
    const long = 'n'.repeat(PROGRAM_NAME_MAX + 1);
    const create = await owner.call('post', '/api/programs').send({ name: long });
    expect(create.status).toBe(400);
    expect((await patch(made.id, { name: long, reach: 'all' })).status).toBe(400);
    // At the limit, both doors take it: the same limit Better Auth holds a key's name to.
    const atLimit = await make({ name: 'n'.repeat(PROGRAM_NAME_MAX) });
    expect(atLimit.name).toHaveLength(PROGRAM_NAME_MAX);
    expect((await patch(made.id, { name: 'm'.repeat(PROGRAM_NAME_MAX) })).status).toBe(200);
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

  it('holds turning files on, and turns them off at once, with the reach too', async () => {
    const made = await seed('Files', null, 'all');
    const files = () => getProgram(owner.db(), deps.ownerId()!, made.id)?.files;
    const changes = () =>
      (audited as unknown as { action: string; change?: { field: string }[] }[])
        .filter(({ action }) => action === 'program.updated')
        .map(({ change }) => change?.filter(({ field }) => field === 'files'));
    const asked = await patch(made.id, { files: true });
    expect([asked.status, files()]).toEqual([428, false]);
    await owner.confirm(asked.body.heldActionId as string);
    expect(files()).toBe(true);
    expect((await patch(made.id, { files: false })).status).toBe(200);
    expect(files()).toBe(false);
    // Narrowing takes files with it, and the audit says so.
    const both = await seed('Narrowed', null, 'all', true);
    expect((await patch(both.id, { reach: 'own' })).status).toBe(200);
    expect(getProgram(owner.db(), deps.ownerId()!, both.id)?.files).toBe(false);
    expect(changes()).toEqual([
      [{ field: 'files', before: false, after: true }],
      [{ field: 'files', before: true, after: false }],
      [{ field: 'files', before: true, after: false }],
    ]);
  });

  it('holds a looser level, and runs it once confirmed', async () => {
    const made = await seed('Raise');
    const asked = await patch(made.id, { level: { asks: 'when-risky', reach: 'edit' } });
    expect(asked.status).toBe(428);
    const done = await owner.confirm(asked.body.heldActionId as string);
    expect(done.body).toMatchObject({ ok: true, result: { level: { reach: 'edit' } } });
  });

  it('holds a raise from Ask first to Act, and the sheet names Act', async () => {
    const made = await seed('Nightly‮ report', PROGRAM_LEVELS['Ask first']);
    const sheetFor = (change: Record<string, unknown>) =>
      (updateProgramCapability.confirmFirst as FrontDoorConfirmFirst<never>).sheet(
        { programDeps: deps } as never,
        { programId: made.id, ...change } as never,
        {}
      ) as ConfirmFirstSheet;
    expect((await patch(made.id, { level: PROGRAM_LEVELS.Act })).status).toBe(428);
    // The name's direction override is dropped, so it can't reorder the line.
    expect(sheetFor({ level: PROGRAM_LEVELS.Act })).toMatchObject({
      target: 'Nightly report',
      reason: 'Let Nightly report work at the Act level.',
      notes: ['Level: Act.'],
    });
    // Its own chats has no files to turn on.
    const refused = await patch(made.id, { files: true });
    expect([refused.status, refused.body.detail]).toEqual([400, PROGRAM_FILES_NEED_ALL_CHATS]);
  });

  it('refuses a level between two named ones with 400, before any hold, on make and change', async () => {
    const made = await seed('Between');
    for (const level of [
      { asks: 'always', reach: 'everything' },
      { asks: 'never', reach: 'edit' },
      { asks: 'when-risky', reach: 'workspace' },
    ]) {
      const create = await owner.call('post', '/api/programs').send({ name: 'Between', level });
      expect(create.status).toBe(400);
      expect(create.body.code).toBe('invalid_request');
      expect((await patch(made.id, { level })).status).toBe(400);
    }
  });

  it('takes each of the four named levels, and reads each back by its name', async () => {
    const names = Object.keys(PROGRAM_LEVELS) as (keyof typeof PROGRAM_LEVELS)[];
    for (const name of names) {
      const made = await make({ name: `At ${name}`, level: PROGRAM_LEVELS[name] });
      const level = (made as unknown as { level: ProgramLevel | null }).level;
      expect(programLevelName(level)).toBe(name);
    }
  });

  it('keeps a carried-over program at All chats in one save, and closes the notice', async () => {
    const made = await seed('Old calendar sync');
    owner
      .db()
      .update(programCallers)
      .set({ reach: 'all', carriedOver: true })
      .where(eq(programCallers.keyId, made.id))
      .run();
    inbox.open = '2026-11-29T00:00:00.000Z';
    inbox.said = [];
    // Its reach is already all chats, so naming it gives nothing and asks no confirm.
    const res = await patch(made.id, { reach: 'all' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ reach: 'all', carriedOver: false });
    expect(inbox.said).toEqual(['resolve']);
  });

  it('runs a change that only lowers, narrows or renames at once', async () => {
    const made = await seed('Lower', PROGRAM_LEVELS['Full autonomy'], 'all');
    const res = await patch(made.id, {
      name: 'Lowered',
      level: { asks: 'always', reach: 'read' },
      reach: 'own',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Lowered', reach: 'own', carriedOver: false });
  });

  it('settles its connections on a narrower reach and on a revoke, not on a rename', async () => {
    const made = await seed('Connected', null, 'all');
    const close = vi.fn();
    const connect = () =>
      registerWithCredential(
        { userId: deps.ownerId()!, credential: 'api-key', credentialId: made.id },
        close
      );
    connect();
    expect((await patch(made.id, { name: 'Still connected' })).status).toBe(200);
    expect(close).not.toHaveBeenCalled();
    expect((await patch(made.id, { reach: 'own' })).status).toBe(200);
    expect(close.mock.calls).toEqual([['changed']]);
    connect();
    expect((await owner.call('delete', `/api/programs/${made.id}`)).status).toBe(204);
    expect(close.mock.calls).toEqual([['changed'], ['ended']]);
  });

  it('closes the terminals a key opened when its level is lowered, not on a rename or a raise', async () => {
    const made = await seed('Terminals', PROGRAM_LEVELS.Act);
    const [terminal, stream] = [vi.fn(), vi.fn()];
    const user = {
      userId: deps.ownerId()!,
      credential: 'api-key',
      credentialId: made.id,
      levelThen: PROGRAM_LEVELS.Act,
    } as const;
    registerWithCredential(user, terminal, 'terminal');
    registerWithCredential(user, stream);

    expect((await patch(made.id, { name: 'Renamed' })).status).toBe(200);
    const raise = await patch(made.id, { level: PROGRAM_LEVELS['Full autonomy'] });
    expect(raise.status).toBe(428);
    const raised = await owner.confirm(raise.body.heldActionId as string);
    expect(raised.body).toMatchObject({ ok: true });
    expect(terminal).not.toHaveBeenCalled();

    expect((await patch(made.id, { level: PROGRAM_LEVELS['Ask first'] })).status).toBe(200);
    expect(terminal).toHaveBeenCalledExactlyOnceWith('changed');
    expect(stream).not.toHaveBeenCalled();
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
    expect(getProgram(owner.db(), deps.ownerId()!, made.id)).toMatchObject({ reach: 'own' });
  });
});

describe('the command line’s saved key', () => {
  it('is never raised or trusted, and may still be lowered or renamed', async () => {
    const made = await seed('Command line');
    writeFileSync(path.join(home, 'api-key'), `${made.key}\n`);
    await deps.savedKey.refresh();
    for (const body of [{ wordsTrusted: true }, { level: PROGRAM_LEVELS.Act }]) {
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
  it('says when a remote tool last used a key, from the audit trail (DOR-4206)', async () => {
    const used = await seed('Remote report');
    const unused = await seed('Never remote');
    // The real audit log on this database, as boot hands the reader in.
    initAuditTrail({
      log: new AuditLog(owner.db()),
      accounts: new AccountIds({
        db: owner.db(),
        installId: 'inst-1',
        readOwnerAccount: () => null,
      }),
    });
    recordRemoteMcpSession({
      headers: { host: 'localhost' },
      peerAddress: '198.51.100.4',
      forwardedAddress: '198.51.100.4',
      connectionEncrypted: false,
      ingress: 'direct',
      agentIdentity: undefined,
      user: { userId: deps.ownerId()!, credential: 'api-key', credentialId: used.id },
    });
    const res = await owner.call('get', '/api/programs?limit=200');
    const byId = new Map(
      res.body.programs.map((p: { programId: string; lastUsedRemotelyAt: unknown }) => [
        p.programId,
        p.lastUsedRemotelyAt,
      ])
    );
    expect(byId.get(used.id)).toBe(lastRemoteMcpUseAt(used.id));
    expect(typeof byId.get(used.id)).toBe('string');
    expect(byId.get(unused.id)).toBeNull();
    expect(JSON.stringify(res.body)).not.toContain(used.key);
  });

  it('pages newest first, with an id tie-break, with no repeat or gap', async () => {
    // Three keys made in the same instant: only the id can order them.
    const tied = [await seed('Tie 1'), await seed('Tie 2'), await seed('Tie 3')];
    const instant = new Date(Date.UTC(2030, 0, 1));
    for (const { id } of tied) {
      owner.db().update(apikey).set({ createdAt: instant }).where(eq(apikey.id, id)).run();
    }
    const ownerId = deps.ownerId()!;
    const expected = owner
      .db()
      .select({ id: apikey.id, at: apikey.createdAt })
      .from(apikey)
      .where(eq(apikey.referenceId, ownerId))
      .all()
      .sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1))
      .map((row) => row.id);
    expect(expected.slice(0, 3)).toEqual(
      tied
        .map((t) => t.id)
        .sort()
        .reverse()
    );
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await owner.call(
        'get',
        `/api/programs?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      );
      expect(res.status).toBe(200);
      expect(res.body.programs.length).toBeLessThanOrEqual(2);
      seen.push(...res.body.programs.map((p: { programId: string }) => p.programId));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(seen).toEqual(expected);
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

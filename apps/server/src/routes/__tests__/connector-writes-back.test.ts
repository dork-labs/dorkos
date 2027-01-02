/**
 * The writes-back switch's routes (DOR-4794): owner only, offered only for apps whose changes stay
 * inside the team's own workspace (Linear today), and refused for any other app before anyone is
 * asked to confirm (Security, Must 1). Turning it off is always allowed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConnectionReadiness } from '@dorkos/test-utils';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import {
  connectionAccessLevels,
  connections,
  connectorProviderInstances,
  connectorSyncResults,
  createDb,
  eq,
  runMigrations,
  type Db,
} from '@dorkos/db';
import { initConfigManager } from '../../services/core/config-manager.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import {
  connectionWriteSwitches,
  readTeamWritesOffers,
  setTeamWritesReady,
  teamWritesConfirmedFor,
} from '../../services/connectors/access/team-writes-store.js';
import {
  LATE,
  saveCleanRows,
  saveIssue,
} from '../../services/connectors/access/team-writes/__tests__/sync-rows.fixtures.js';
import { connectionAccountDomain } from '../../services/connectors/owner-accounts/owner-account-capabilities.js';
import type { ConnectionOwnerDeps } from '../../services/connectors/resources/owner-capabilities.js';
import { readSyncBar } from '../../services/connectors/access/team-writes/sync-bar.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import {
  connectionAccessDomain,
  type ConnectionAccessDeps,
} from '../../services/connectors/owner-access/owner-access-capabilities.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const NOW = '2026-11-19T12:00:00.000Z';
const fixtureTarget = swappableServer();
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-writes-back-'));
beforeAll(() => {
  initConfigManager(configDir);
});
afterAll(() => {
  fs.rmSync(configDir, { recursive: true, force: true });
});

describe('writes-back routes', () => {
  let db: Db;
  const emit = vi.fn(async (_line: unknown) => undefined);
  afterEach(() => {
    vi.useRealTimers();
    setTeamWritesReady(undefined);
    emit.mockClear();
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
    db = createDb(':memory:');
    runMigrations(db);
    db.insert(connectorProviderInstances)
      .values({
        id: 'provider-a',
        type: 'fake',
        mode: 'byo',
        displayName: 'Fake',
        custody: 'self-host',
        capabilityJson: '{}',
        ownerKind: 'local_install',
        ownerId: OWNER.installationId,
        status: 'available',
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();
    for (const [id, toolkit] of [
      ['tracker', 'linear'],
      ['mail', 'gmail'],
    ] as const) {
      db.insert(connections)
        .values({
          id,
          providerInstanceId: 'provider-a',
          externalAccountRef: `ref-${id}`,
          toolkit,
          label: 'Work',
          status: 'active',
          createdAt: NOW,
          updatedAt: NOW,
        })
        .run();
    }
  });

  /** Whether agents can use the accounts right now. */
  let usable = true;
  const summaries = () =>
    db
      .select()
      .from(connections)
      .all()
      .map((row) => ({
        connectionId: row.id,
        providerInstanceId: row.providerInstanceId,
        toolkit: row.toolkit,
        label: row.label,
        identityHint: null,
        lifecycle: 'connected',
        authenticationStatus: 'active',
        reconciliationStatus: 'ready',
        authoritySync: { status: 'ready' },
        mode: 'byo',
        custody: 'self-host',
        payer: 'operator_byo',
        agentCount: 1,
        everyAgent: null,
        subscriptionCount: 0,
        usage: { status: 'available', logicalOperationCount: 0, attemptCount: 0 },
        readiness: usable
          ? createMockConnectionReadiness()
          : createMockConnectionReadiness({ state: 'paused', reason: 'paused' }),
      }));

  // Reading and changing the switch are on the mount (DOR-4978), behind one bar.
  function app() {
    const bar = {
      resolveOwner: () => OWNER,
      loginEnabled: () => false,
      trustedOrigins: () => ['http://localhost:4242'],
    };
    const doors = {
      writesBack: connectionWriteSwitches(db),
      activity: { emit },
    } as unknown as ConnectionAccessDeps;
    // The owner's list of accounts, over the same rows.
    const accounts = {
      signIns: { refreshOnDemand: async () => undefined },
      query: { listConnections: async () => summaries(), createdAtOf: () => new Map() },
      teamWritesOffers: (owner: typeof OWNER) => readTeamWritesOffers(db, owner),
    } as unknown as ConnectionOwnerDeps;
    return fixtureTarget.mount(
      honoGroupListener([
        capabilityGroup(
          connectionAccountDomain,
          { connectionOwnerDeps: accounts },
          { accountDecision: bar }
        ),
        capabilityGroup(
          connectionAccessDomain,
          { connectionAccessDeps: doors },
          { accountDecision: bar }
        ),
      ])
    );
  }

  const column = (id: string) =>
    db.select().from(connections).where(eq(connections.id, id)).get()?.writesBackUnasked;

  it('says which apps the switch is offered for', async () => {
    const tracker = await request(app()).get('/api/connectors/connections/tracker/writes-back');
    expect(tracker.body).toMatchObject({ supported: true, writesBackUnasked: false });
    const mail = await request(app()).get('/api/connectors/connections/mail/writes-back');
    expect(mail.body).toMatchObject({ supported: false });
  });

  it('turns it on for Linear', async () => {
    await request(app())
      .put('/api/connectors/connections/tracker/writes-back')
      .send({ writesBackUnasked: true, confirmsNoOutsideSync: true })
      .expect(200);
    expect(column('tracker')).toBe(true);
  });

  // Red without the app list: a Gmail write is a send, and the switch would let it run unasked.
  it('refuses to turn it on for Gmail, and changes nothing', async () => {
    const res = await request(app())
      .put('/api/connectors/connections/mail/writes-back')
      .send({ writesBackUnasked: true, confirmsNoOutsideSync: true })
      .expect(422);
    expect(res.body.code).toBe('app_not_supported');
    expect(column('mail')).toBe(false);
  });

  it('still lets the owner turn it off for an app off the list', async () => {
    db.update(connections).set({ writesBackUnasked: true }).where(eq(connections.id, 'mail')).run();
    await request(app())
      .put('/api/connectors/connections/mail/writes-back')
      .send({ writesBackUnasked: false })
      .expect(200);
    expect(column('mail')).toBe(false);
  });

  it('answers a connection that is gone with the hand route’s 404', async () => {
    const res = await request(app())
      .get('/api/connectors/connections/gone/writes-back')
      .expect(404);
    expect(res.body).toMatchObject({
      code: 'not_found',
      detail: 'That app isn’t connected anymore. Pick it again from the list.',
    });
  });

  it('refuses an agent', async () => {
    const read = await request(app())
      .get('/api/connectors/connections/tracker/writes-back')
      .set('X-DorkOS-Agent', 'agent-a')
      .expect(403);
    expect(read.body).toMatchObject({
      code: 'person_only',
      detail: 'Programs and agents can’t make account decisions.',
    });
    await request(app())
      .put('/api/connectors/connections/tracker/writes-back')
      .set('X-DorkOS-Agent', 'agent-a')
      .send({ writesBackUnasked: true, confirmsNoOutsideSync: true })
      .expect(403);
    expect(column('tracker')).toBe(false);
  });

  describe('team writes, the second switch', () => {
    const confirmedAt = () =>
      db.select().from(connections).where(eq(connections.id, 'tracker')).get()
        ?.teamWritesConfirmedAt;
    const put = (body: object, id = 'tracker') =>
      request(app()).put(`/api/connectors/connections/${id}/writes-back`).send(body);
    const ON = { teamWritesUnasked: true, confirmsStaysInTeam: true };

    it('stays off while the account isn’t ready, or readiness can’t be told', async () => {
      const throws = () => {
        throw new Error('unreadable');
      };
      for (const ready of [undefined, () => false, throws]) {
        setTeamWritesReady(ready);
        const res = await put(ON).expect(409);
        expect(res.body.code).toBe('connection_not_ready');
        expect(confirmedAt()).toBeNull();
      }
      expect(emit).not.toHaveBeenCalled();
    });

    it('turns on at 20 clean answers, and not when they can’t be read', async () => {
      setTeamWritesReady((id) => readSyncBar(db, id).met);
      saveCleanRows(db, 'tracker', 19);
      await put(ON).expect(409);
      saveCleanRows(db, 'tracker', 20);
      await put(ON).expect(200);
      await put({ teamWritesUnasked: false }).expect(200);
      db.$client.exec('DROP TABLE connector_sync_results');
      await put(ON).expect(409);
      expect(confirmedAt()).toBeNull();
    });

    it('turns on with its own confirmation and its own Activity line, then off at any time', async () => {
      setTeamWritesReady((id) => id === 'tracker');
      await put({ teamWritesUnasked: true }).expect(400);
      const on = await put(ON).expect(200);
      expect(on.body).toMatchObject({ teamWritesUnasked: true, teamWritesConfirmedAt: NOW });
      expect(column('tracker')).toBe(false);
      expect(teamWritesConfirmedFor(db, 'tracker')).toBe(true);

      // The confirmation counts only while the account stays ready; turning it off always works.
      setTeamWritesReady(undefined);
      expect(teamWritesConfirmedFor(db, 'tracker')).toBe(false);
      await put({ teamWritesUnasked: false }).expect(200);
      expect(confirmedAt()).toBeNull();
      expect(emit.mock.calls.map(([line]) => line)).toMatchObject([
        { eventType: 'connectors.team_writes_changed', metadata: { teamWritesUnasked: true } },
        { eventType: 'connectors.team_writes_changed', metadata: { teamWritesUnasked: false } },
      ]);
    });

    it('is never turned on by the writes-back switch', async () => {
      setTeamWritesReady(() => true);
      await put({ writesBackUnasked: true, confirmsNoOutsideSync: true }).expect(200);
      expect(confirmedAt()).toBeNull();
      expect(teamWritesConfirmedFor(db, 'tracker')).toBe(false);
    });

    describe('asking the owner', () => {
      beforeEach(() => {
        setTeamWritesReady((id) => readSyncBar(db, id).met);
        saveCleanRows(db, 'tracker', 20);
      });
      const PATH = '/api/connectors/connections/tracker/writes-back';
      const NOT_NOW = { dismissesTeamWritesOffer: true };
      const state = async () => (await request(app()).get(PATH).expect(200)).body.teamWrites;
      /** The offer on each account that carries one. */
      const offers = async () => {
        const res = await request(app()).get('/api/connectors/connections').expect(200);
        const rows = res.body.connections as { connectionId: string; teamWritesOffer?: object }[];
        expect(rows.length).toBeGreaterThan(1);
        return rows.flatMap((row) =>
          row.teamWritesOffer ? [[row.connectionId, row.teamWritesOffer]] : []
        );
      };
      const OFFER = ['tracker', { linkedIssues: 20, teams: 1 }];

      it('offers it on an account that is ready, and takes it back when that is lost', async () => {
        expect(await offers()).toEqual([OFFER]);
        usable = false;
        expect(await offers()).toEqual([]);
        usable = true;
        saveIssue(db, 'tracker', 21, LATE);
        expect(await offers()).toEqual([]);
        db.$client.exec('DROP TABLE connector_sync_results');
        expect(await offers()).toEqual([]);
      });

      it('says when another account of the app is connected', async () => {
        const row = db.select().from(connections).where(eq(connections.id, 'tracker')).get()!;
        const other = { ...row, id: 'tracker-2', externalAccountRef: 'ref-tracker-2' as never };
        db.insert(connections).values(other).run();
        // The second account has no answers of its own, so only the first is offered.
        expect(await offers()).toEqual([OFFER]);
        expect(await state()).toMatchObject({ severalAccounts: true });
      });

      it('remembers “Not now”, which turns nothing on, and the switch still works', async () => {
        const first = await put(NOT_NOW).expect(200);
        const answer = { connectionId: 'tracker', teamWritesDismissedAt: NOW };
        expect(first.body).toEqual({ ...answer, changed: true });
        expect((await put(NOT_NOW).expect(200)).body).toEqual({ ...answer, changed: false });
        expect(await offers()).toEqual([]);
        expect(await state()).toMatchObject({ teamWritesUnasked: false, ready: true, check: null });
        expect(teamWritesConfirmedFor(db, 'tracker')).toBe(false);
        expect(emit).not.toHaveBeenCalled();
        await put(ON).expect(200);
        expect(teamWritesConfirmedFor(db, 'tracker')).toBe(true);
      });

      it('doesn’t ask again once it was turned on and off', async () => {
        await put(ON).expect(200);
        expect(await offers()).toEqual([]);
        await put({ teamWritesUnasked: false }).expect(200);
        expect(await offers()).toEqual([]);
      });

      it('takes “Not now” from the owner alone, and shows an agent neither read', async () => {
        const agent = ['X-DorkOS-Agent', 'agent-a'] as const;
        await put(NOT_NOW)
          .set(...agent)
          .expect(403);
        await request(app())
          .get('/api/connectors/connections')
          .set(...agent)
          .expect(403);
        await put({ dismissesTeamWritesOffer: false }).expect(400);
        await put({ ...NOT_NOW, ...ON }).expect(400);
        await put(NOT_NOW, 'mail').expect(422);
        expect(await offers()).toEqual([OFFER]);
      });

      it('shows how far the check has got while held, and says when it can’t tell', async () => {
        saveIssue(db, 'tracker', 21, LATE);
        saveIssue(db, 'tracker', 22, { state: 'synced', service: 'jira' });
        const held = { supported: true, ready: false, teamWritesUnasked: false };
        const check = {
          linkedIssues: 20,
          linkedIssuesNeeded: 20,
          cleanTeams: 1,
          teams: 1,
          unanswered: 1,
          synced: 1,
          syncedWith: ['jira'],
        };
        const waiting = { ...check, waitingFor: 'agent-with-read' };
        expect(await state()).toMatchObject({ ...held, check: waiting, checkUnreadable: false });
        const agent = { subjectType: 'agent', subjectId: 'agent-a', agentId: 'agent-a' } as const;
        const level = { level: 'read', createdBy: 'operator', updatedAt: NOW } as const;
        db.insert(connectionAccessLevels)
          .values({ ...agent, ...level, connectionId: 'tracker' })
          .run();
        expect(await state()).toMatchObject({ check: { ...check, waitingFor: 'answers' } });
        db.delete(connectorSyncResults).run();
        expect(await state()).toMatchObject({ check: { waitingFor: 'agent-use' } });
        db.$client.exec('DROP TABLE connector_sync_results');
        expect(await state()).toMatchObject({ ...held, check: null, checkUnreadable: true });
      });
    });

    it('refuses an app it doesn’t cover, and an agent', async () => {
      setTeamWritesReady(() => true);
      const mail = await put(ON, 'mail').expect(422);
      expect(mail.body.code).toBe('app_not_supported');
      await put(ON).set('X-DorkOS-Agent', 'agent-a').expect(403);
      expect(confirmedAt()).toBeNull();
    });
  });
});

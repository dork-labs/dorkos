/**
 * The boot fold of agent ids that are not ULIDs (DOR-5604): the rows move in one
 * transaction with one audit entry, and the disk half puts right what still
 * names the old id, even after a crash between the two or with the folder gone.
 * Real database, real stores, real files in a temp folder.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentIdFoldConfigured, installAgentIdFold } from '@dorkos/shared/agent-id-fold';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import { AgentRegistry, MeshCore } from '@dorkos/mesh';
import { INSTANCE_ID_FILENAME } from '../../../../../lib/instance-id.js';
import { ActivityService } from '../../../../../services/activity/activity-service.js';
import { AuditLog } from '../../../../../services/audit/audit-log.js';
import { CommunityAgentEnrollmentStore } from '../../../../../services/communities/remote/agent-enrollment-store.js';
import { createReportsToChain } from '../../../../../services/heartbeats/reports-to.js';
import { RunStore } from '../../../../../services/runs/run-store.js';
import {
  AGENT_ID_FOLDED_ACTION,
  AGENT_ID_FOLDS_DONE_FILE,
  finishAgentIdFoldOnBoot,
  foldAgentIdsInDatabase,
  foldAgentIdsOnBoot,
} from '../../fold-agent-ids.js';
import { OLD, insertAgent, readJson, useFoldWorld, writeAgentFile } from './fold-fixture.js';

const world = useFoldWorld();
const fold = (db = world().db) => foldAgentIdsInDatabase(db, { dorkHome: world().home });
const finish = () =>
  finishAgentIdFoldOnBoot(undefined, {
    db: world().db,
    dorkHome: world().home,
    relayDir: world().ctx.relayDir,
    config: world().config,
    activity: new ActivityService(world().db),
  });

describe('the database half', () => {
  it('moves the agent and its queued and recovered runs to the folded id, with one audit entry', () => {
    const { db, home } = world();
    const NEW = world().fold.newId;
    insertAgent(db, OLD, path.join(home, 'support'));
    const runs = new RunStore(db, { epoch: '01DEADB00T0000000000000000', now: () => 0 });
    const run = (chatKey: string, status: 'queued' | 'running') =>
      runs.create({ chatKey, status, openedBy: 'caller', origin: null, agentId: OLD });
    const queued = run('chat-queued', 'queued');
    const running = run('chat-running', 'running');

    expect(fold()).toEqual({ folded: [world().fold], taken: [], failed: [] });

    // A later boot, the one that recovers what the dead one left.
    const later = new RunStore(db, { epoch: '01ATERB00T0000000000000000', now: () => 0 });
    expect(later.get(queued.id)?.agentId).toBe(NEW);
    expect(later.get(running.id)?.agentId).toBe(NEW);
    expect(later.undecidedRuns().every((r) => r.agentId === NEW)).toBe(true);
    const registry = new AgentRegistry(db);
    expect(registry.get(NEW)?.projectPath).toBe(path.join(home, 'support'));
    // The local door folds the old name to the same agent, and to no other.
    expect(registry.get(OLD)?.id).toBe(NEW);

    expect(new AuditLog(db).verify().ok).toBe(true);
    const entries = db.$client
      .prepare('SELECT action, target_id AS target, change FROM audit_events')
      .all() as { action: string; target: string; change: string }[];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: AGENT_ID_FOLDED_ACTION, target: NEW });
    expect(JSON.parse(entries[0]!.change)[0]).toEqual({ field: 'id', before: OLD, after: NEW });
  });

  it('runs once: a second boot finds nothing to move', () => {
    insertAgent(world().db, OLD, path.join(world().home, 'support'));
    fold();
    expect(fold()).toEqual({ folded: [], taken: [], failed: [] });
    expect(world().db.$client.prepare('SELECT count(*) AS n FROM audit_events').get()).toEqual({
      n: 1,
    });
  });

  it('moves an agent whose folder is gone: the fold needs only the install id and the old id', () => {
    insertAgent(world().db, OLD, path.join(world().home, 'gone'));
    expect(fold().folded).toEqual([world().fold]);
    expect(new AgentRegistry(world().db).get(world().fold.newId)).toBeDefined();
  });

  it('keeps the enrollment joined to its space member (the space keeps the old id until DOR-5610)', () => {
    const { db } = world();
    insertAgent(db, OLD, path.join(world().home, 'support'));
    const enrollments = new CommunityAgentEnrollmentStore(db);
    const ref = 'remote_made_up' as CommunityRef;
    enrollments.activate({
      communityRef: ref,
      localAgentId: OLD,
      remoteMemberId: 'member-made-up',
      ownerAuthorId: 'owner-made-up',
    });

    fold();

    expect(
      enrollments.findRemoteMember(ref, world().fold.newId, 'owner-made-up')?.remoteMemberId
    ).toBe('member-made-up');
  });

  it('leaves both agents alone when the folded id is already taken, and says so (A1)', () => {
    const { db, home } = world();
    insertAgent(db, world().fold.newId, path.join(home, 'first'));
    insertAgent(db, OLD, path.join(home, 'second'));

    expect(fold()).toEqual({ folded: [], taken: [OLD], failed: [] });
    expect(db.$client.prepare('SELECT id FROM agents ORDER BY project_path').all()).toEqual([
      { id: world().fold.newId },
      { id: OLD },
    ]);
  });

  it('keeps a failed agent, and its runs, under its old id for the next start (S3)', async () => {
    const { db, home } = world();
    const dir = path.join(home, 'support');
    insertAgent(db, OLD, dir);
    writeAgentFile(dir, OLD);
    const runs = new RunStore(db, { epoch: '01DEADB00T0000000000000000', now: () => 0 });
    const run = runs.create({
      chatKey: 'c',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
      agentId: OLD,
    });
    // A store refusing the move, the way a locked or damaged table would.
    db.$client.exec(
      "CREATE TRIGGER refuse_fold BEFORE UPDATE OF agent_id ON turn_runs BEGIN SELECT RAISE(ABORT, 'refused'); END"
    );

    expect(fold()).toEqual({ folded: [], taken: [], failed: [OLD] });
    const mesh = new MeshCore({
      db,
      defaultScanRoot: home,
      logger: { warn() {}, info() {}, error() {}, debug() {} } as never,
    });
    expect(await mesh.syncFromDisk(dir)).toBe('awaiting-fold');
    mesh.close();

    expect(db.$client.prepare('SELECT id FROM agents').all()).toEqual([{ id: OLD }]);
    expect(runs.get(run.id)?.agentId).toBe(OLD);
    db.$client.exec('DROP TRIGGER refuse_fold');
    expect(fold().folded).toEqual([world().fold]);
  });
});

describe('the install id', () => {
  it('folds nothing, and leaves the old agent alone, when the install id cannot be read (S2)', async () => {
    const { db, home } = world();
    installAgentIdFold(undefined);
    rmSync(path.join(home, INSTANCE_ID_FILENAME));
    insertAgent(db, OLD, path.join(home, 'support'));

    expect(await foldAgentIdsOnBoot(undefined, { db, dorkHome: home })).toEqual({
      folded: [],
      taken: [],
      failed: [],
    });
    expect(agentIdFoldConfigured()).toBe(false);
    expect(readdirSync(home)).not.toContain(INSTANCE_ID_FILENAME);
    expect(db.$client.prepare('SELECT id FROM agents').all()).toEqual([{ id: OLD }]);
  });
});

describe('the disk half', () => {
  const relayDir = () => world().ctx.relayDir;

  /** What a crash right after the commit leaves on disk under the old id. */
  function oldIdOnDisk(agentDir?: string): void {
    if (agentDir) writeAgentFile(agentDir, OLD);
    const mailbox = path.join(relayDir(), 'mailboxes', `relay.agent.helpers.${OLD}`, 'new');
    mkdirSync(mailbox, { recursive: true });
    writeFileSync(path.join(mailbox, '01MA1000000000000000000000.json'), '{}');
    writeFileSync(
      path.join(relayDir(), 'bindings.json'),
      JSON.stringify({ bindings: [{ id: 'binding-made-up', adapterId: 'chat', agentId: OLD }] })
    );
  }

  it('puts right what still names the old id after a crash right after the commit, once', async () => {
    const { db, home } = world();
    const NEW = world().fold.newId;
    const agentDir = path.join(home, 'support');
    insertAgent(db, OLD, agentDir);
    oldIdOnDisk(agentDir);
    fold();

    await finish();

    expect(readJson(path.join(agentDir, '.dork', 'agent.json'))).toMatchObject({
      id: NEW,
      localNames: [OLD],
    });
    expect(readdirSync(path.join(relayDir(), 'mailboxes'))).toEqual([`relay.agent.helpers.${NEW}`]);
    expect(readJson(path.join(relayDir(), 'bindings.json'))).toEqual({
      bindings: [{ id: 'binding-made-up', adapterId: 'chat', agentId: NEW }],
    });
    await new Promise((resolve) => setImmediate(resolve));
    const lines = () =>
      db.$client
        .prepare("SELECT count(*) AS n FROM activity_events WHERE event_type = 'agent.id_set'")
        .get();
    expect(lines()).toEqual({ n: 1 });
    expect(readJson(path.join(home, AGENT_ID_FOLDS_DONE_FILE))).toEqual([OLD]);

    // A later start skips a finished fold: an old mailbox put back is not looked at (S7).
    const before = readFileSync(path.join(agentDir, '.dork', 'agent.json'), 'utf-8');
    mkdirSync(path.join(relayDir(), 'mailboxes', `relay.agent.helpers.${OLD}`), {
      recursive: true,
    });
    await finish();
    await new Promise((resolve) => setImmediate(resolve));
    expect(readFileSync(path.join(agentDir, '.dork', 'agent.json'), 'utf-8')).toBe(before);
    expect(readdirSync(path.join(relayDir(), 'mailboxes'))).toContain(`relay.agent.helpers.${OLD}`);
    expect(lines()).toEqual({ n: 1 });
  });

  it('still moves the mail of an agent whose folder is gone, from the audit entry alone', async () => {
    insertAgent(world().db, OLD, path.join(world().home, 'gone'));
    oldIdOnDisk();
    fold();

    await finish();

    expect(readdirSync(path.join(relayDir(), 'mailboxes'))).toEqual([
      `relay.agent.helpers.${world().fold.newId}`,
    ]);
  });

  it("points other agents' files at the new id, and the chain addresses it (M4)", async () => {
    const { db, home } = world();
    const NEW = world().fold.newId;
    const lead = path.join(home, 'lead');
    const report = path.join(home, 'report');
    const REPORT = '01JQXYZREP0RTAGENT00000000';
    insertAgent(db, OLD, lead);
    insertAgent(db, REPORT, report, { name: 'report', reportsTo: OLD, createdBy: OLD });
    writeAgentFile(lead, OLD);
    writeAgentFile(report, REPORT, { name: 'report', reportsTo: OLD, createdBy: OLD });
    fold();

    await finish();

    expect(readJson(path.join(report, '.dork', 'agent.json'))).toMatchObject({
      reportsTo: NEW,
      createdBy: NEW,
    });
    const mesh = new MeshCore({
      db,
      defaultScanRoot: home,
      logger: { warn() {}, info() {}, error() {}, debug() {} } as never,
    });
    await mesh.syncFromDisk(report);
    expect(mesh.get(REPORT)).toMatchObject({ reportsTo: NEW, createdBy: NEW });
    expect(createReportsToChain(mesh).resolveManager(REPORT)).toMatchObject({
      kind: 'agent',
      accountId: NEW,
    });
    mesh.close();
  });

  it('addresses the new id when a row still names the old one, and sees a loop through it', () => {
    const { db, home } = world();
    const REPORT = '01JQXYZREP0RTAGENT00000000';
    insertAgent(db, OLD, path.join(home, 'lead'));
    insertAgent(db, REPORT, path.join(home, 'report'), { name: 'report' });
    fold();
    // A late file, read after the fold, that still names the lead by its old name.
    db.$client.prepare('UPDATE agents SET reports_to = ? WHERE id = ?').run(OLD, REPORT);
    db.$client
      .prepare('UPDATE agents SET reports_to = ? WHERE id = ?')
      .run(REPORT, world().fold.newId);
    const mesh = new MeshCore({
      db,
      defaultScanRoot: home,
      logger: { warn() {}, info() {}, error() {}, debug() {} } as never,
    });
    const chain = createReportsToChain(mesh);

    expect(chain.resolveManager(REPORT)).toMatchObject({
      kind: 'agent',
      accountId: world().fold.newId,
    });
    expect(chain.wouldCreateCycle(world().fold.newId, REPORT)).toBe(true);
    mesh.close();
  });

  it('holds the agent when a permission record cannot be moved, and retries next start', async () => {
    const { db, home } = world();
    insertAgent(db, OLD, path.join(home, 'gone'));
    mkdirSync(path.join(home, 'permissions', 'person-set-agent-permissions.json'), {
      recursive: true,
    });
    fold();

    await finish();

    expect(readJson(path.join(home, 'permissions', 'pending-arrivals.json'))).toEqual([
      world().fold.newId,
    ]);
    expect(readJson(path.join(home, AGENT_ID_FOLDS_DONE_FILE))).toEqual([]);
  });
});

/**
 * The boot fold of agent ids that are not ULIDs (DOR-5604): the rows move in one
 * transaction with one audit entry, and the disk half puts right what still
 * names the old id, even after a crash between the two or with the folder gone.
 * Real database, real stores, real files in a temp folder.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  agentIdFoldConfigured,
  installAgentIdFold,
  readThroughFold,
} from '@dorkos/shared/agent-id-fold';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import { AgentRegistry, MeshCore } from '@dorkos/mesh';
import { getOrCreateInstanceId, INSTANCE_ID_FILENAME } from '../../../../../lib/instance-id.js';
import { ExtensionSecretStore } from '../../../../../lib/secret-store/extension-secrets.js';
import { ArrivalRecord } from '../../../../../services/core/permissions/arrival-record.js';
import type { NarrowingContext } from '../../../../../services/core/permissions/arrival-narrowing.js';
import { narrowingReader } from '../../../../../services/core/permissions/index.js';
import { PersonSetPermissions } from '../../../../../services/core/permissions/person-set-permissions.js';
import { installIdMissingNotice } from '../../../../../services/notifications/emitters/install-id-missing.js';
import { ActivityService } from '../../../../../services/record/activity/activity-service.js';
import { AuditLog } from '../../../../../services/record/audit/audit-log.js';
import { CommunityAgentEnrollmentStore } from '../../../../../services/communities/remote/agent-enrollment-store.js';
import { createReportsToChain } from '../../../../../services/heartbeats/reports-to.js';
import { RunStore } from '../../../../../services/runs/run-store.js';
import { AGENT_ID_FOLDED_ACTION } from '../recorded-folds.js';
import {
  AGENT_ID_FOLDS_DONE_FILE,
  finishAgentIdFoldOnBoot,
  foldAgentIdsInDatabase,
  foldAgentIdsOnBoot,
} from '../../fold-agent-ids.js';
import {
  OLD,
  insertAgent,
  readJson,
  useFoldWorld,
  writeAgentFile,
  writeJson,
  CAREFUL_DEFAULTS,
} from './fold-fixture.js';

const quiet = { warn: () => {} };

/** Trusted preset, Act for everyone: an agent's own Full autonomy is a raise. */
const TRUSTED: NarrowingContext = {
  config: { preset: 'trusted', defaults: { areas: {}, actions: {} } },
  actions: new Map(),
  globalStop: 'act',
};

const world = useFoldWorld();
const fold = (db = world().db) => foldAgentIdsInDatabase(db, { dorkHome: world().home });
const finish = () =>
  finishAgentIdFoldOnBoot(undefined, {
    db: world().db,
    dorkHome: world().home,
    relayDir: world().ctx.relayDir,
    config: world().config,
    activityService: new ActivityService(world().db),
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

  it('finds a failed agent by its own id until its move lands (S-b)', () => {
    const { db, home } = world();
    insertAgent(db, OLD, path.join(home, 'support'));
    db.$client.exec(
      "CREATE TRIGGER refuse_fold BEFORE UPDATE OF id ON agents BEGIN SELECT RAISE(ABORT, 'refused'); END"
    );
    expect(fold().failed).toEqual([OLD]);

    expect(new AgentRegistry(db).get(OLD)?.id).toBe(OLD);
  });

  it('never removes the agent holding the folded id when asked to remove the old name (A1, S-b)', () => {
    const { db, home } = world();
    insertAgent(db, world().fold.newId, path.join(home, 'first'));
    insertAgent(db, OLD, path.join(home, 'second'));
    fold();

    expect(new AgentRegistry(db).remove(OLD)).toBe(true);

    expect(db.$client.prepare('SELECT id FROM agents').all()).toEqual([{ id: world().fold.newId }]);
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
    // A record's entry under the taken agent's id stays its own (N-a).
    const floors = new Map([[OLD, { filesAndCommands: 'autonomy' }]]);
    expect(readThroughFold(floors, world().fold.newId)).toBeUndefined();
    expect(readThroughFold(floors, OLD)).toEqual({ filesAndCommands: 'autonomy' });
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
  it('never makes a new one once an agent was folded with it, so the salt cannot change (S-c)', async () => {
    const { db, home } = world();
    insertAgent(db, OLD, path.join(home, 'support'));
    fold();
    installAgentIdFold(undefined);
    rmSync(path.join(home, INSTANCE_ID_FILENAME));

    expect((await foldAgentIdsOnBoot(undefined, { db, dorkHome: home })).folded).toEqual([]);
    expect(agentIdFoldConfigured()).toBe(false);
    // Nothing else this run makes one either: telemetry gets an id written nowhere.
    await getOrCreateInstanceId(home);
    expect(existsSync(path.join(home, INSTANCE_ID_FILENAME))).toBe(false);
    // The person is told which file to put back (S-2; the Inbox row is in its own test).
    expect(installIdMissingNotice()).toEqual({ file: INSTANCE_ID_FILENAME });
  });

  it('makes one on a first start with no folded agent, never over one that is there (N-6)', async () => {
    const { db, home } = world();
    installAgentIdFold(undefined);
    rmSync(path.join(home, INSTANCE_ID_FILENAME));
    insertAgent(db, OLD, path.join(home, 'support'));

    expect((await foldAgentIdsOnBoot(undefined, { db, dorkHome: home })).folded).toHaveLength(1);
    const made = readFileSync(path.join(home, INSTANCE_ID_FILENAME), 'utf-8');
    writeFileSync(path.join(home, INSTANCE_ID_FILENAME), '');
    await getOrCreateInstanceId(home);
    expect(readFileSync(path.join(home, INSTANCE_ID_FILENAME), 'utf-8')).toBe('');
    expect(made).not.toBe('');
    expect(installIdMissingNotice()).toBeUndefined();
  });

  it('folds nothing, and leaves the old agent alone, when the install id cannot be read (S2)', async () => {
    const { db, home } = world();
    installAgentIdFold(undefined);
    // There but unreadable: a folder where the file should be.
    rmSync(path.join(home, INSTANCE_ID_FILENAME));
    mkdirSync(path.join(home, INSTANCE_ID_FILENAME));
    insertAgent(db, OLD, path.join(home, 'support'));

    expect(await foldAgentIdsOnBoot(undefined, { db, dorkHome: home })).toEqual({
      folded: [],
      taken: [],
      failed: [],
    });
    expect(agentIdFoldConfigured()).toBe(false);
    expect(readdirSync(path.join(home, INSTANCE_ID_FILENAME))).toEqual([]);
    expect(db.$client.prepare('SELECT id FROM agents').all()).toEqual([{ id: OLD }]);
    // The fold is off for want of a usable id, so the person is told (round 4 S-b).
    expect(installIdMissingNotice()).toEqual({ file: INSTANCE_ID_FILENAME });
  });

  it('writes an empty id afresh while no agent was folded from it, and says nothing (S-b)', async () => {
    const { db, home } = world();
    installAgentIdFold(undefined);
    writeFileSync(path.join(home, INSTANCE_ID_FILENAME), '');
    insertAgent(db, OLD, path.join(home, 'support'));

    expect((await foldAgentIdsOnBoot(undefined, { db, dorkHome: home })).folded).toHaveLength(1);
    expect(readFileSync(path.join(home, INSTANCE_ID_FILENAME), 'utf-8')).not.toBe('');
    expect(installIdMissingNotice()).toBeUndefined();
  });

  it('never writes over an empty id once an agent was folded from it, and says so (S-b)', async () => {
    const { db, home } = world();
    insertAgent(db, OLD, path.join(home, 'support'));
    fold();
    installAgentIdFold(undefined);
    writeFileSync(path.join(home, INSTANCE_ID_FILENAME), '');

    expect((await foldAgentIdsOnBoot(undefined, { db, dorkHome: home })).folded).toEqual([]);
    await getOrCreateInstanceId(home);
    expect(readFileSync(path.join(home, INSTANCE_ID_FILENAME), 'utf-8')).toBe('');
    expect(installIdMissingNotice()).toEqual({ file: INSTANCE_ID_FILENAME });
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

  it('keeps a Blocked floor binding and the agent pending when permissions/ cannot be written (R2-M1)', async () => {
    const { db, home } = world();
    const dir = path.join(home, 'permissions');
    insertAgent(db, OLD, path.join(home, 'gone'));
    writeJson(path.join(dir, 'person-set-agent-permissions.json'), {
      version: 1,
      agents: { [OLD]: { areas: { connections: 'blocked' }, filesAndCommands: 'ask' } },
    });
    chmodSync(dir, 0o555);
    try {
      fold();

      const held = await finish();

      const id = world().fold.newId;
      expect(held).toEqual([id]);
      const file = path.join(dir, 'person-set-agent-permissions.json');
      const personSet = new PersonSetPermissions({
        file,
        logger: quiet,
        defaults: () => CAREFUL_DEFAULTS,
      });
      const floor = { areas: { connections: 'blocked' }, filesAndCommands: 'ask' };
      expect(personSet.get(id)).toEqual(floor);
      const arrivals = new ArrivalRecord({
        file: path.join(dir, 'pending-arrivals.json'),
        logger: quiet,
        held,
      });
      expect(arrivals.isPending(id)).toBe(true);
      // What every reader acts on: the person's floor, never the defaults (R2-M1b).
      const own = { areas: { connections: 'allowed' }, filesAndCommands: 'autonomy' } as const;
      const reader = narrowingReader(async () => own, {
        arrivals,
        personSet,
        agentAt: () => id,
        context: () => TRUSTED,
      });
      await expect(reader(home)).resolves.toEqual(floor);
      // Held in memory only: nothing is queued for a screen that would rewrite its file.
      expect(arrivals.pendingIds()).toEqual([]);
      expect(readJson(path.join(home, AGENT_ID_FOLDS_DONE_FILE))).toEqual([]);
    } finally {
      chmodSync(dir, 0o755);
    }
  });

  it('holds nobody when a store that can only narrow fails, and retries it (S-a)', async () => {
    const { db, home } = world();
    insertAgent(db, OLD, path.join(home, 'gone'));
    const secrets = new ExtensionSecretStore('mcp-oauth', home);
    await secrets.set(`${OLD}:mail:tokens`, '{"access_token":"made-up"}');
    const folder = path.join(home, 'extension-secrets');
    chmodSync(folder, 0o555);
    try {
      fold();

      expect(await finish()).toEqual([]);

      expect(existsSync(path.join(home, 'permissions', 'pending-arrivals.json'))).toBe(false);
      expect(readJson(path.join(home, AGENT_ID_FOLDS_DONE_FILE))).toEqual([]);
    } finally {
      chmodSync(folder, 0o755);
    }
  });

  it('finishes every fold when another agent file does not parse (S-f)', async () => {
    const { db, home } = world();
    insertAgent(db, OLD, path.join(home, 'gone'));
    const broken = path.join(home, 'broken');
    insertAgent(db, '01JQXYZBR0KENAGENT00000000', broken, { name: 'broken' });
    mkdirSync(path.join(broken, '.dork'), { recursive: true });
    writeFileSync(
      path.join(broken, '.dork', 'agent.json'),
      '{ "id": "01JQXYZBR0KENAGENT00000000", '
    );
    fold();

    await finish();

    expect(readJson(path.join(home, AGENT_ID_FOLDS_DONE_FILE))).toEqual([OLD]);
  });
});

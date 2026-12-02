/**
 * The boot fold of agent ids that are not ULIDs (DOR-5604): the rows move in one
 * transaction with one audit entry, and the disk half puts right what still
 * names the old id, even after a crash between the two or with the folder gone.
 * Real database, real stores, real files in a temp folder.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agents, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { foldAgentId, installAgentIdFold } from '@dorkos/shared/agent-id-fold';
import { configureAgentIdFold } from '../../../../lib/identity/agent-id-fold.js';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import { AgentRegistry } from '@dorkos/mesh';
import { ActivityService } from '../../../../services/activity/activity-service.js';
import { AuditLog } from '../../../../services/audit/audit-log.js';
import { CommunityAgentEnrollmentStore } from '../../../../services/communities/remote/agent-enrollment-store.js';
import { RunStore } from '../../../../services/runs/run-store.js';
import type { ServerRefs } from '../../../server-refs.js';
import {
  AGENT_ID_FILES,
  AGENT_ID_FOLDED_ACTION,
  finishAgentIdFoldOnBoot,
  foldAgentIdsInDatabase,
} from '../fold-agent-ids.js';

const OLD = 'support-bot';
const REFS = {} as ServerRefs;
let db: Db;
let home: string;
let NEW: string;

function insertAgent(id: string, projectPath: string): void {
  db.insert(agents)
    .values({
      id,
      name: 'support-bot',
      runtime: 'claude-code',
      projectPath,
      registeredAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    })
    .run();
}

function writeAgentFile(dir: string, id: string): void {
  mkdirSync(path.join(dir, '.dork'), { recursive: true });
  writeFileSync(
    path.join(dir, '.dork', 'agent.json'),
    JSON.stringify({
      id,
      name: 'support-bot',
      runtime: 'claude-code',
      registeredAt: '2026-12-01T00:00:00.000Z',
      registeredBy: 'a-person',
    })
  );
}

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf-8'));

beforeEach(() => {
  db = createTestDb();
  home = mkdtempSync(path.join(tmpdir(), 'dor-5604-boot-'));
  configureAgentIdFold('install-made-up-for-boot');
  NEW = foldAgentId(OLD)!;
});

afterEach(() => {
  installAgentIdFold(undefined);
  rmSync(home, { recursive: true, force: true });
});

describe('the database half', () => {
  it('moves the agent and its queued and recovered runs to the folded id, with one audit entry', () => {
    insertAgent(OLD, path.join(home, 'support'));
    const runs = new RunStore(db, { epoch: '01DEADBOOT0000000000000000', now: () => 0 });
    const queued = runs.create({
      chatKey: 'chat-queued',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
      agentId: OLD,
    });
    const running = runs.create({
      chatKey: 'chat-running',
      status: 'running',
      openedBy: 'caller',
      origin: null,
      agentId: OLD,
    });

    expect(foldAgentIdsInDatabase(db)).toEqual([{ oldId: OLD, newId: NEW }]);

    // A later boot, the one that recovers what the dead one left.
    const later = new RunStore(db, { epoch: '01LATERBOOT000000000000000', now: () => 0 });
    expect(later.get(queued.id)?.agentId).toBe(NEW);
    expect(later.get(running.id)?.agentId).toBe(NEW);
    expect(later.undecidedRuns().every((run) => run.agentId === NEW)).toBe(true);
    const registry = new AgentRegistry(db);
    expect(registry.get(NEW)?.projectPath).toBe(path.join(home, 'support'));
    // The local door folds the old name to the same agent, and to no other.
    expect(registry.get(OLD)?.id).toBe(NEW);

    const audit = new AuditLog(db);
    expect(audit.verify().ok).toBe(true);
    const entries = db.$client
      .prepare('SELECT action, target_id AS target, change FROM audit_events')
      .all() as { action: string; target: string; change: string }[];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: AGENT_ID_FOLDED_ACTION, target: NEW });
    expect(JSON.parse(entries[0].change)[0]).toEqual({ field: 'id', before: OLD, after: NEW });
  });

  it('runs once: a second boot finds nothing to move', () => {
    insertAgent(OLD, path.join(home, 'support'));
    foldAgentIdsInDatabase(db);
    expect(foldAgentIdsInDatabase(db)).toEqual([]);
    expect(db.$client.prepare('SELECT count(*) AS n FROM audit_events').get()).toEqual({ n: 1 });
  });

  it('moves an agent whose folder is gone: the fold needs only the install id and the old id', () => {
    insertAgent(OLD, path.join(home, 'gone'));
    expect(foldAgentIdsInDatabase(db)).toEqual([{ oldId: OLD, newId: NEW }]);
    expect(new AgentRegistry(db).get(NEW)).toBeDefined();
  });

  it('keeps the enrollment joined to its space member (the space keeps the old id until DOR-5610)', () => {
    insertAgent(OLD, path.join(home, 'support'));
    const enrollments = new CommunityAgentEnrollmentStore(db);
    const ref = 'remote_made_up' as CommunityRef;
    enrollments.activate({
      communityRef: ref,
      localAgentId: OLD,
      remoteMemberId: 'member-made-up',
      ownerAuthorId: 'owner-made-up',
    });

    foldAgentIdsInDatabase(db);

    expect(enrollments.findRemoteMember(ref, NEW, 'owner-made-up')?.remoteMemberId).toBe(
      'member-made-up'
    );
    expect(enrollments.findLocalAgent(ref, 'member-made-up', 'owner-made-up')?.localAgentId).toBe(
      NEW
    );
  });

  it('leaves both agents alone when the folded id is already taken (A1: the existing agent wins)', () => {
    insertAgent(NEW, path.join(home, 'first'));
    insertAgent(OLD, path.join(home, 'second'));

    expect(foldAgentIdsInDatabase(db)).toEqual([]);
    const ids = db.$client.prepare('SELECT id, project_path AS p FROM agents ORDER BY p').all();
    expect(ids).toEqual([
      { id: NEW, p: path.join(home, 'first') },
      { id: OLD, p: path.join(home, 'second') },
    ]);
  });
});

describe('the disk half', () => {
  const relayDir = () => path.join(home, 'relay');
  const oldMailbox = () => path.join(relayDir(), 'mailboxes', `relay.agent.helpers.${OLD}`);
  const newMailbox = () => path.join(relayDir(), 'mailboxes', `relay.agent.helpers.${NEW}`);

  /** Everything outside the database that names the old id, as a crash after the commit leaves it. */
  function oldIdOnDisk(agentDir?: string): void {
    if (agentDir) writeAgentFile(agentDir, OLD);
    mkdirSync(path.join(oldMailbox(), 'new'), { recursive: true });
    writeFileSync(path.join(oldMailbox(), 'new', '01MAIL0000000000000000000A.json'), '{}');
    writeFileSync(
      path.join(relayDir(), 'access-rules.json'),
      JSON.stringify([
        { from: `relay.agent.helpers.${OLD}`, to: 'relay.agent.>', action: 'allow', priority: 50 },
        {
          from: 'relay.agent.helpers.*',
          to: 'relay.agent.helpers.*',
          action: 'allow',
          priority: 100,
        },
      ])
    );
    writeFileSync(
      path.join(relayDir(), 'agent-sessions.json'),
      JSON.stringify({ [OLD]: { sdkSessionId: 'session-made-up', createdAt: 'a', updatedAt: 'b' } })
    );
    writeFileSync(
      path.join(relayDir(), 'bindings.json'),
      JSON.stringify({ bindings: [{ id: 'binding-made-up', adapterId: 'chat', agentId: OLD }] })
    );
  }

  it('puts right every file that still names the old id after a crash right after the commit', async () => {
    const agentDir = path.join(home, 'support');
    insertAgent(OLD, agentDir);
    oldIdOnDisk(agentDir);
    foldAgentIdsInDatabase(db);
    const activity = new ActivityService(db);

    await finishAgentIdFoldOnBoot(REFS, { db, relayDir: relayDir(), activity });

    expect(readJson(path.join(agentDir, '.dork', 'agent.json'))).toMatchObject({
      id: NEW,
      localNames: [OLD],
    });
    expect(readdirSync(path.join(newMailbox(), 'new'))).toEqual([
      '01MAIL0000000000000000000A.json',
    ]);
    expect(readdirSync(path.join(relayDir(), 'mailboxes'))).toEqual([`relay.agent.helpers.${NEW}`]);
    expect(readJson(path.join(relayDir(), 'access-rules.json'))).toEqual([
      { from: `relay.agent.helpers.${NEW}`, to: 'relay.agent.>', action: 'allow', priority: 50 },
      {
        from: 'relay.agent.helpers.*',
        to: 'relay.agent.helpers.*',
        action: 'allow',
        priority: 100,
      },
    ]);
    expect(Object.keys(readJson(path.join(relayDir(), 'agent-sessions.json')) as object)).toEqual([
      NEW,
    ]);
    expect(readJson(path.join(relayDir(), 'bindings.json'))).toEqual({
      bindings: [{ id: 'binding-made-up', adapterId: 'chat', agentId: NEW }],
    });
    // The activity line is written once, and a second boot changes nothing.
    await new Promise((resolve) => setImmediate(resolve));
    const lines = () =>
      db.$client
        .prepare("SELECT count(*) AS n FROM activity_events WHERE event_type = 'agent.id_set'")
        .get();
    expect(lines()).toEqual({ n: 1 });
    const before = readFileSync(path.join(agentDir, '.dork', 'agent.json'), 'utf-8');
    await finishAgentIdFoldOnBoot(REFS, { db, relayDir: relayDir(), activity });
    await new Promise((resolve) => setImmediate(resolve));
    expect(readFileSync(path.join(agentDir, '.dork', 'agent.json'), 'utf-8')).toBe(before);
    expect(lines()).toEqual({ n: 1 });
  });

  it('still moves the mail of an agent whose folder is gone, from the audit entry alone', async () => {
    insertAgent(OLD, path.join(home, 'gone'));
    oldIdOnDisk();
    foldAgentIdsInDatabase(db);

    await finishAgentIdFoldOnBoot(REFS, {
      db,
      relayDir: relayDir(),
      activity: new ActivityService(db),
    });

    expect(readdirSync(path.join(relayDir(), 'mailboxes'))).toEqual([`relay.agent.helpers.${NEW}`]);
  });

  it('names every kind of file it handles', () => {
    expect(Object.keys(AGENT_ID_FILES)).toEqual([
      'agent.json',
      'relay/mailboxes/<subject>',
      'relay/access-rules.json',
      'relay/agent-sessions.json',
      'relay/bindings.json',
      'config.json folder approvals',
    ]);
  });
});

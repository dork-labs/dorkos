/**
 * Proof R1 (spec `computer-side-starts-alone` §8, C13 design §6): a record
 * written by the space side leaves exactly the rows today's direct call does,
 * once each, with the same actor, text and order.
 *
 * Each case runs twice on its own fresh store: today's direct call, then the
 * same thing reported as a record through the run record's writers. Both must
 * equal the golden rows, captured from today's code at the pinned base
 * (`__fixtures__/records-r1.golden.json`). C13-1 proves the cases its writers
 * can already reach; the steps that move each producer add theirs.
 */
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activityEvents, auditEvents, eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { setMarkedFullActivity, recordFullAction } from '../../../core/turn-power/full-autonomy.js';
import { ActivityService } from '../../../record/activity/activity-service.js';
import { createProjectConfigActivityWriter } from '../../../runtimes/codex/app-server/project-config-activity.js';
import {
  forgetSecretFileRenders,
  noteRenderedSecrets,
} from '../../../runtimes/codex/policy/secret-file-activity.js';
import {
  captureActivityRecords,
  stopCapturingRecords,
  type ReportedActivity,
} from '../../../session/turn-port/__tests__/record-capture.js';
import { runWithAuditActor } from '../../../record/audit/audit-context.js';
import { recordAudit, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { wireAuditTrail } from '../../../record/audit/wire-audit-trail.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import { createRecordWriters, resetRecordPorts, setRecordPorts } from '../index.js';
import { mintLocalRecordFrom } from '../from.js';

const GOLDEN = './__fixtures__/records-r1.golden.json';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const CHAT = 'chat-demo-1';
const EPOCH = '01BOOTEPOCH000000000000000';
const PROJECT = '/projects/demo';
/** Codex's own settings file, relative to its folder, as the producer names it. */
const PROJECT_CONFIG = path.join('.codex', 'config.toml');
const PROJECT_FILE = path.join(PROJECT, PROJECT_CONFIG);
const PROJECT_SUMMARY = 'Codex loads the settings in this folder';
const SECRET_FILE = path.join(PROJECT, '.env.local');
const SECRET_SUMMARY = `A secret file appeared after the last Codex turn started: ${SECRET_FILE}. It's protected now.`;
const NOW = new Date('2026-12-11T12:00:00.000Z');
const by = { actor: { kind: 'agent', agentId: AGENT }, at: NOW.getTime(), chatId: CHAT } as const;

/** Fields that differ on every write by design: ids, hashes and the clock. */
const VOLATILE = new Set(['id', 'hash', 'prevHash', 'occurredAt', 'at', 'seq']);

/**
 * One fresh store, its audit trail and Activity wired as the boot wires them,
 * the demo agent in the directory and a live run of its chat on this computer.
 */
function world() {
  const db: Db = createTestDb();
  const activity = new ActivityService(db);
  const { accounts } = wireAuditTrail({
    db,
    activity,
    installId: 'inst-demo',
    readOwnerAccount: () => null,
  });
  setMarkedFullActivity(activity);
  setRecordPorts({
    activity,
    fullAction: recordFullAction,
    audit: (input) => recordAudit(input) !== undefined,
    agentOf: (id) => (id === AGENT ? { name: 'Demo agent', path: '/agents/demo' } : undefined),
  });
  const store = new RunStore(db, { epoch: EPOCH });
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'running', agentId: AGENT, runtime: 'codex', ownerEpoch: EPOCH })
    .where(eq(turnRuns.id, run.id))
    .run();
  const writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  const person = accounts.person('user-demo', 'Demo Person');
  return { db, activity, writers, person };
}

/** The rows a world holds, in write order, without the volatile fields. */
async function rowsOf(db: Db) {
  // Activity writes are fire-and-forget; let them land.
  await new Promise((resolve) => setImmediate(resolve));
  const strip = (row: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(row)
        .filter(([key]) => !VOLATILE.has(key))
        // An audit row copied from Activity links that row's fresh id.
        .map(([key, value]) => [
          key,
          key === 'links' && typeof value === 'string'
            ? value.replace(/"activityId":"\w+"/u, '"activityId":"<activity id>"')
            : value,
        ])
    );
  return {
    activity: db.select().from(activityEvents).all().map(strip),
    audit: db.select().from(auditEvents).all().map(strip),
  };
}

type World = ReturnType<typeof world>;

/** Each case: today's direct call, and the same thing as a record. */
const cases: Array<{
  name: string;
  direct: (w: World) => void | Promise<void>;
  record: (w: World) => ComputerRecord;
  scoped?: boolean;
}> = [
  {
    name: 'an audit row inside a request’s audit scope takes the scope’s actor',
    scoped: true,
    direct: () => {
      recordAudit({
        action: 'workspace.created',
        operation: 'create',
        target: { type: 'workspace', id: 'w1', name: 'p/w1' },
        outcome: 'ok',
        summary: 'Made the workspace p/w1',
      });
    },
    record: () => ({
      kind: 'tool_use',
      ...by,
      entry: {
        via: 'audit',
        action: 'workspace.created',
        operation: 'create',
        target: { type: 'workspace', id: 'w1', name: 'p/w1' },
        outcome: 'ok',
        summary: 'Made the workspace p/w1',
      },
    }),
  },
  {
    name: 'an Activity line (Codex project config), by DorkOS',
    direct: ({ activity }) =>
      createProjectConfigActivityWriter(activity)({
        cwd: PROJECT,
        summary: PROJECT_SUMMARY,
        files: [PROJECT_FILE],
      }),
    record: () => ({
      kind: 'activity',
      actor: { kind: 'runtime', runtime: 'codex' },
      at: NOW.getTime(),
      by: 'dorkos',
      category: 'system',
      eventType: 'codex_project_config.loaded',
      resourceType: 'folder',
      resourceId: PROJECT,
      summary: PROJECT_SUMMARY,
      metadata: { file: PROJECT_CONFIG, files: [PROJECT_FILE] },
    }),
  },
  {
    name: 'an Activity line (Codex secret file), by DorkOS',
    // Today's writer (`createSecretFileActivityWriter`, which the golden row was
    // captured from), inlined: the record replaced it.
    direct: ({ activity }) =>
      void activity.emit({
        actorType: 'system',
        actorLabel: 'DorkOS',
        category: 'system',
        eventType: 'codex_secret_file.appeared',
        resourceType: 'file',
        resourceId: SECRET_FILE,
        summary: SECRET_SUMMARY,
        metadata: { sessionId: CHAT, files: [SECRET_FILE] },
      }),
    // The real producer: a file appears between two renders of the chat's profile.
    record: () => {
      const reported: ReportedActivity[] = [];
      forgetSecretFileRenders();
      captureActivityRecords(reported);
      noteRenderedSecrets(CHAT, new Map([[PROJECT, new Set<string>()]]));
      noteRenderedSecrets(CHAT, new Map([[PROJECT, new Set([SECRET_FILE])]]));
      stopCapturingRecords();
      expect(reported).toHaveLength(1);
      return reported[0]!;
    },
  },
  {
    name: 'a Full-autonomy action',
    direct: () =>
      recordFullAction({
        actionId: 'workspace.create',
        did: 'made the workspace p/w1',
        limit: 'its repository settings failed the check',
        agentPath: '/agents/demo',
        agentName: 'Demo agent',
        sessionId: CHAT,
      }),
    record: () => ({
      kind: 'full_action',
      ...by,
      actionId: 'workspace.create',
      did: 'made the workspace p/w1',
      limit: 'its repository settings failed the check',
    }),
  },
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  resetAuditTrail();
  resetRecordPorts();
  setMarkedFullActivity(undefined);
});

describe('a record leaves the rows today’s direct call leaves (R1)', () => {
  it('captures the golden rows from today’s code, and the record path matches them', async () => {
    const direct: Record<string, unknown> = {};
    const recorded: Record<string, unknown> = {};
    for (const c of cases) {
      const run = (w: World, fn: () => unknown) =>
        c.scoped ? runWithAuditActor({ actor: w.person, surface: 'http' }, fn) : fn();

      const before = world();
      await run(before, () => c.direct(before));
      direct[c.name] = await rowsOf(before.db);

      const after = world();
      expect(run(after, () => after.writers.write(c.record(after), mintLocalRecordFrom()))).toBe(
        true
      );
      recorded[c.name] = await rowsOf(after.db);
    }
    await expect(JSON.stringify(direct, null, 2) + '\n').toMatchFileSnapshot(GOLDEN);
    expect(recorded).toEqual(direct);
  });
});

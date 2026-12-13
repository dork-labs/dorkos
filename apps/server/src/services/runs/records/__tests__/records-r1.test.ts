/**
 * Proof R1 (spec `computer-side-starts-alone` §8, C13 design §6): a record
 * written by the space side leaves exactly the rows today's direct call does,
 * once each, with the same actor, text and order.
 *
 * Each case runs twice on its own fresh store: today's direct call, then the
 * same thing reported as a record through the run record's writers. Both must
 * equal the golden rows, captured from today's code at the pinned base
 * (`__fixtures__/records-r1.golden.json`). C13-1 proves the cases its writers
 * can already reach; the steps that move each producer add theirs (C13-4: a
 * Forget row in a person's scope, a relay pin's row, repo settings paused).
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activityEvents, auditEvents, eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { UserConfigSchema } from '@dorkos/shared/config-schema';
import { logConfigWrite } from '../../../core/operator/config-write.js';
import { doeCredentialId, storeDoeCredential } from '../../../runtimes/connect/doe-credentials.js';
import { setMarkedFullActivity, recordFullAction } from '../../../core/turn-power/full-autonomy.js';
import { ActivityService } from '../../../record/activity/activity-service.js';
import { createProjectConfigActivityWriter } from '../../../runtimes/codex/app-server/project-config-activity.js';
import {
  forgetRepoConfigActivity,
  notePaused,
} from '../../../runtimes/claude-code/repo-settings/repo-config-activity.js';
import { auditProducer } from '../../../core/record-producer/record-producer.js';
import { BrowserProfileRemoval } from '../../../session/local-browser/profile-removal/index.js';
import {
  forgetSecretFileRenders,
  noteRenderedSecrets,
} from '../../../runtimes/codex/policy/secret-file-activity.js';
import {
  captureActivityRecords,
  captureRecords,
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
const REPO_PAUSED = 'Paused repo hooks in demo: 2 hook files changed.';
/** The orphan-keys row the relay pin's upkeep writes. */
const RELAY_PIN_ROW = {
  action: 'relay.passkey.removed-stale',
  operation: 'remove',
  outcome: 'ok',
  target: { type: 'session-relay', id: 'this-computer' },
  summary: 'Removed approvals passkeys left from before this computer was linked',
} as const;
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
    configWrite: logConfigWrite,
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

/** The DorkOS key a Doe setup saves, with a store that keeps nothing. */
const DOE_INFERENCE = {
  source: 'api-key' as const,
  provider: 'fixture',
  protocol: 'openai-chat-completions' as const,
  endpoint: 'http://127.0.0.1:4444/v1',
  model: 'fixture',
  contextWindow: 8192,
  maxOutputTokens: 100,
};
const DOE_REF = 'file:fixture-key';

/** A Doe setup on a fresh default config, as the setup route runs it. */
async function doeSetup() {
  const state = UserConfigSchema.parse({ version: 1 });
  const before = structuredClone(state);
  const saved = await storeDoeCredential(DOE_INFERENCE, 'offline-fixture-key', {
    config: { get: (key) => state[key], set: (key, value) => void (state[key] = value) },
    store: { put: async () => DOE_REF, delete: async () => undefined, get: async () => null },
  });
  return { before, saved };
}

/** Each case: today's direct call, and the same thing as one or more records. */
const cases: Array<{
  name: string;
  direct: (w: World) => void | Promise<void>;
  record: (w: World) => ComputerRecord | ComputerRecord[] | Promise<ComputerRecord[]>;
  scoped?: boolean;
}> = [
  {
    name: 'a Forget audit row inside a person’s request scope keeps the person as actor',
    scoped: true,
    // Today's call in `profile-removal/index.ts` (`auditTamper`), at the pinned base.
    direct: () => {
      recordAudit({
        action: 'local_browser.profiles.root_not_directory',
        operation: 'remove',
        summary: 'Forget found the sign-ins folder changed outside DorkOS, and cleared nothing',
        outcome: 'refused',
        target: null,
      });
    },
    // The real producer: Forget finds the profiles folder is a file.
    record: async () => {
      const home = await mkdtemp(path.join(tmpdir(), 'dorkos-r1-forget-'));
      const reported: ComputerRecord[] = [];
      try {
        await writeFile(path.join(home, 'browser-profiles'), 'made-up');
        captureRecords(reported, ['tool_use']);
        const removal = new BrowserProfileRemoval({ dataDirectory: () => home, busy: () => false });
        await expect(removal.forget(null)).rejects.toMatchObject({
          code: 'profiles_folder_changed',
        });
      } finally {
        stopCapturingRecords();
        await rm(home, { recursive: true, force: true });
      }
      expect(reported).toHaveLength(1);
      return reported;
    },
  },
  {
    name: 'a relay pin’s upkeep audit row, by DorkOS outside any scope',
    // Today's call in `pin-store.ts` (`dropOrphanApprovalKeys`), at the pinned base.
    direct: () => {
      recordAudit(RELAY_PIN_ROW);
    },
    // The producer `pin-store.ts` reports through.
    record: () => {
      const reported: ComputerRecord[] = [];
      captureRecords(reported, ['tool_use']);
      auditProducer('relay-pin', () => undefined)(RELAY_PIN_ROW);
      stopCapturingRecords();
      return reported;
    },
  },
  {
    name: 'an Activity line (Claude Code repo settings paused), by DorkOS',
    // Today's writer (`createRepoConfigActivityWriter`), inlined: the record replaced it.
    direct: ({ activity }) =>
      void activity.emit({
        actorType: 'system',
        actorLabel: 'DorkOS',
        category: 'system',
        eventType: 'repo_config.paused',
        resourceType: 'folder',
        resourceId: PROJECT,
        summary: REPO_PAUSED,
        metadata: { kind: 'hooks' },
      }),
    // The real producer.
    record: () => {
      const reported: ReportedActivity[] = [];
      forgetRepoConfigActivity();
      captureActivityRecords(reported);
      notePaused('hooks', PROJECT, 'demo', '2 hook files changed', 'digest-1');
      stopCapturingRecords();
      expect(reported).toHaveLength(1);
      return reported[0]!;
    },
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
  {
    name: 'a Doe key setup’s two config writes, inside a request’s audit scope',
    scoped: true,
    // Today's calls in `storeDoeCredential`, at the pinned base.
    direct: async () => {
      const { before, saved } = await doeSetup();
      const id = doeCredentialId(DOE_INFERENCE.endpoint);
      const subsystem = 'the DorkOS API key setup';
      logConfigWrite(subsystem, 'providers', before.providers, {
        ...before.providers,
        [id]: DOE_REF,
      });
      logConfigWrite(subsystem, 'runtimes', before.runtimes, {
        ...before.runtimes,
        doe: { ...before.runtimes.doe, inference: saved },
      });
    },
    // The real producer.
    record: async () => {
      const reported: ComputerRecord[] = [];
      captureRecords(reported, ['config_write']);
      await doeSetup();
      stopCapturingRecords();
      expect(reported).toHaveLength(2);
      return reported;
    },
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
  stopCapturingRecords();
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
      for (const record of [await c.record(after)].flat()) {
        expect(run(after, () => after.writers.write(record, mintLocalRecordFrom()))).toBe(true);
      }
      recorded[c.name] = await rowsOf(after.db);
    }
    await expect(JSON.stringify(direct, null, 2) + '\n').toMatchFileSnapshot(GOLDEN);
    expect(recorded).toEqual(direct);
  });
});

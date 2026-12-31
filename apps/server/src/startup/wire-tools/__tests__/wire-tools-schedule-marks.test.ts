/**
 * Step W12's G17 proof for a schedule (spec `space-computer-contract` §5.3, the bucket-1 row):
 * `tasks_create` over the wire from a computer the owner linked, under a run that carries an
 * outsider mark, keeps that mark on the schedule it makes (`origin_marks`) and parks it for a
 * person, exactly as locally. Real `serve` calls over the real machine store, computer record and
 * placement, run record, registry and gate, and the real tasks tools over a real task store; only
 * Mesh's folder list is a plain object handed in through the server's wiring.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns, type Db } from '@dorkos/db';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import { noopLogger } from '@dorkos/shared/logger';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  type CapabilityRegistry,
} from '../../../services/core/capabilities/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../services/core/capabilities/permission-enforcement.js';
import { handComputerRecordRule } from '../../../services/core/capabilities/wire/wire-table.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import {
  computerOwnerOver,
  setComputerOwner,
} from '../../../services/core/computer-owner/computer-owner.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../../services/core/agent-identity/agent-identity-service.js';
import type { WireToolsCall } from '../../../services/core/hub-relay/tools-receiver/index.js';
import { installRunRecord, uninstallRunRecord } from '../../../services/runs/index.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import {
  PlacementSync,
  installSpaceComputerStore,
  writesComputerRecord,
} from '../../../services/space-computers/index.js';
import { TaskStore } from '../../../services/tasks/task-store.js';
import { tasksAgentToolsDomain } from '../../../services/tasks/agent-tools/task-agent-capabilities.js';
import { createTaskToolReach } from '../../agent-tool-reach/task-tool-reach.js';
import {
  createBackgroundCalls,
  setBackgroundCalls,
} from '../../agent-tool-reach/background-call-reads.js';
import { setChatTurnRecordDb } from '../../../services/core/turn-power/chat-row/chat-turn-record.js';
import { installRunMarkKeeper } from '../../../services/runs/turn-levels/run-marks.js';
import { refuseChatRows } from '../../computers/__tests__/chat-rows-refused.fixture.js';
import { keepRunMarksOnChat } from '../../computers/remote-chat-marks.js';
import { createWireToolsServer } from '../wire-tools-server.js';
import { registerClaudeCodeFacts } from '../../register-claude-code-facts.js';
import { useRealComputerReads } from '../../../services/runs/__tests__/computer-reads.fixture.js';
import { holdsEveryMark } from './marks-held.fixture.js';

const OWNER = 'acct_made_up_owner';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const EPOCH = '01BOOTEPOCH000000000000000';
/** A computer that can say what marks its turns carry. */
const MARKS: AgentComputerFeature[] = ['tools.call.marks'];

// As startup does, once per process: the record's own rule for the wire table's first row, and
// the runtime facts the protected-folder check reads (unregistered, it refuses every folder).
handComputerRecordRule(writesComputerRecord);
registerClaudeCodeFacts();
useRealComputerReads();

let db: Db;
let store: TaskStore;
let scratch: string;
let agentPath: string;
let chat: string;
let hostId: string;
let runId: string;
let registry: CapabilityRegistry;

/** The server as startup builds it; Mesh knows the one agent's folder on the home. */
const server = () =>
  createWireToolsServer({
    db,
    registry: () => registry,
    meshCore: () => ({ listWithPaths: () => [{ id: AGENT, projectPath: agentPath }] }) as never,
    approvals: new ApprovalService(db),
  });

/** A `tasks_create` for the agent's run, saying `marks`: none raised by default, or nothing at all. */
const createCall = (marks: { outsider?: true } | undefined = {}): WireToolsCall =>
  ({
    op: 'tools.call',
    agentId: AGENT,
    sessionId: chat,
    runId,
    tool: 'tasks_create',
    input: {
      name: 'nightly-sweep',
      prompt: 'Sweep the ledger.',
      cron: '0 3 * * *',
      target: AGENT,
      reason: 'It needs a nightly sweep.',
    },
    ...(marks ? { marks } : {}),
  }) as WireToolsCall;

/** Link the computer by the owner, place the agent on it, and start a run its boot owns. */
function linkAndRun(): void {
  const record = installSpaceComputerStore(db).createLinked({
    channelComputerId: 'box-made-up',
    name: 'Made-up box',
    kind: 'added',
    cloudComputerId: null,
    linkedBy: OWNER,
    made: 'linked',
  });
  hostId = hostRefOf(record.id);
  new PlacementSync(db).place(AGENT, record.id, new Date().toISOString());
  const runs = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true });
  setBackgroundCalls(createBackgroundCalls({ db, homeOf: () => agentPath }));
  const run = runs.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'running', agentId: AGENT, ownerEpoch: remoteRunOwner(hostId, BOOT) })
    .where(eq(turnRuns.id, run.id))
    .run();
  runId = run.id;
}

/** Make the call over the wire, as the channel hands it on. */
async function serve(call: WireToolsCall): Promise<unknown> {
  const computer = {
    hostId,
    bootId: BOOT,
    callId: ulid(Date.now()),
    agreed: MARKS,
    hold: () => true,
  };
  return server().serve(call, new AbortController().signal, computer);
}

/** The chat's row as a home that restarted reads it: `null` with none. */
const lastTurnMarked = (): unknown =>
  db.$client.prepare('select max(last_turn_held) from session_metadata').pluck().get();

holdsEveryMark();
beforeEach(async () => {
  db = createTestDb();
  store = new TaskStore(db);
  scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'wire-schedule-marks-')));
  // A schedule runs only in a folder below home: a made-up home, with the agent's folder in it.
  const home = path.join(scratch, 'home');
  await fs.mkdir(path.join(home, '.dork'), { recursive: true });
  vi.stubEnv('HOME', home);
  vi.stubEnv('DORK_HOME', path.join(home, '.dork'));
  agentPath = path.join(home, 'prober');
  await fs.mkdir(agentPath, { recursive: true });
  // A fresh chat per test: a reported mark is kept on the chat for the process (`noteReadMark`).
  chat = randomUUID();
  registry = composeRegistry([tasksAgentToolsDomain], {
    logger: noopLogger,
    operatorDeps: {
      taskStore: store,
      tasksReach: createTaskToolReach(),
      defaultCwd: agentPath,
      dorkHome: path.join(home, '.dork'),
      meshCore: {
        listWithPaths: () => [{ id: AGENT, projectPath: agentPath }],
        getProjectPath: (id: string) => (id === AGENT ? agentPath : undefined),
      },
    },
  } as never);
  initCapabilityTierGate({ approvals: new ApprovalService(db) });
  // The agent's own level allows schedules, so nothing but the mark parks one.
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
    arrivalPending: () => false,
  } as never);
  setComputerOwner(computerOwnerOver(() => OWNER));
  await initAgentIdentityService(db).mint({ agentPath, displayName: 'Prober' });
  linkAndRun();
});

afterEach(async () => {
  installRunMarkKeeper(null);
  setChatTurnRecordDb(undefined);
  resetCapabilityTierGate();
  resetPermissionGate();
  setBackgroundCalls(undefined);
  uninstallRunRecord();
  setComputerOwner(undefined);
  resetAgentIdentityService();
  vi.unstubAllEnvs();
  await fs.rm(scratch, { recursive: true, force: true });
});

describe('a schedule made over the wire (G17, bucket 1)', () => {
  it('makes none while the mark its call reports cannot be kept, and a parked one once it can', async () => {
    setChatTurnRecordDb(db);
    installRunMarkKeeper(keepRunMarksOnChat);
    const allow = refuseChatRows(db);
    expect(await serve(createCall({ outsider: true })).catch(() => 'threw')).not.toMatchObject({
      ok: true,
    });
    expect(store.getTasks()).toEqual([]);
    expect(lastTurnMarked()).toBeNull();
    allow();
    expect(await serve(createCall({ outsider: true }))).toMatchObject({ ok: true });
    expect(store.getTasks()[0]?.status).toBe('pending_approval');
    expect(lastTurnMarked()).toBe(1);
  });

  it('G17: tasks_create under an outsider-marked run keeps origin_marks and parks the schedule, as locally', async () => {
    const answer = await serve(createCall({ outsider: true }));
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const [made] = store.getTasks();
    expect(made?.originMarks).toMatchObject({ outsider: true });
    expect(made?.status).toBe('pending_approval');
  });

  it('G17: tasks_create under an unmarked run stores no origin_marks', async () => {
    const answer = await serve(createCall());
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const [made] = store.getTasks();
    expect(made).toBeDefined();
    expect(made?.originMarks ?? null).toBeNull();
  });
});

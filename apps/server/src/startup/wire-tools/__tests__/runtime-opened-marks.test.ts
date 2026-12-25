/**
 * A turn a computer's runtime opened by itself carries its chat's marks (spec
 * `space-computer-contract` §5.2; step W17, C1): after a marked turn, a
 * runtime-opened turn in the same chat has `mcp.add` held for a card. Real
 * receiver, run record, tools server, gate and approval service.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { z } from 'zod';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  resetCapabilityTierGate,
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
import type { RunStore } from '../../../services/runs/run-store.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
} from '../../../services/runs/records/index.js';
import { runCarriesOutsiderMark } from '../../../services/runs/turn-levels/run-marks.js';
import { createRunBackgroundWork } from '../../../services/runs/run-background-work.js';
import { createTurnUsageStore } from '../../../services/runs/turn-usage/turn-usage-store.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { createWireReceiver } from '../../../services/runs/wire-receipts/wire-receiver.js';
import { remoteFactsOver } from '../../../services/runs/remote-runs/__tests__/remote-fact-fakes.js';
import {
  PlacementSync,
  installSpaceComputerStore,
  writesComputerRecord,
} from '../../../services/space-computers/index.js';
import {
  createBackgroundCalls,
  setBackgroundCalls,
} from '../../agent-tool-reach/background-call-reads.js';
import { createWireToolsServer } from '../wire-tools-server.js';

const OWNER = 'acct_made_up_owner';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const AGENT_PATH = '/projects/prober';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const EPOCH = '01BOOTEPOCH000000000000000';

handComputerRecordRule(writesComputerRecord);

let db: Db;
let store: RunStore;
let approvals: ApprovalService;
let ran: string[];
let hostId: string;
let chatId: string;

const mcpAdd = defineCapability({
  id: 'mcp.add',
  title: 'Probe mcp add',
  description: 'Does the named thing.',
  tier: 'act',
  area: 'packages',
  input: z.object({ name: z.string() }),
  output: z.object({ done: z.string() }),
  surfaces: { mcp: { toolName: 'probe_mcp_add', servers: ['in-session'] } },
  invoke: async (_deps, input) => {
    ran.push((input as { name: string }).name);
    return { done: 'ok' };
  },
});
const registry = composeRegistry([{ name: 'mcp', capabilities: [mcpAdd] }], {
  logger: noopLogger,
});

const server = () =>
  createWireToolsServer({
    db,
    registry: () => registry,
    meshCore: () => ({ listWithPaths: () => [{ id: AGENT, projectPath: AGENT_PATH }] }) as never,
    approvals,
  });

const caller = () => ({ hostId, bootId: BOOT, callId: ulid(), agreed: [], hold: () => true });

/** A computer the owner linked, the agent placed there, and a chat bound to it. */
function linkAndBind(): void {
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
  store = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true });
  setBackgroundCalls(createBackgroundCalls({ db, homeOf: () => AGENT_PATH }));
}

/** The chat's earlier turn, ended with the outsider mark. */
function markedTurnEnded(): void {
  const run = store.create({ chatKey: chatId, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({
      status: 'settled',
      agentId: AGENT,
      ownerEpoch: remoteRunOwner(hostId, BOOT),
      frozenMarks: '{"outsider":true}',
      startedAt: new Date().toISOString(),
    })
    .where(eq(turnRuns.id, run.id))
    .run();
}

/** Hand the home one report of the computer's, as `from` and `bootId`. */
function report(body: Record<string, unknown>, from = hostId, bootId = BOOT): void {
  createWireReceiver({
    db,
    store,
    writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
    facts: remoteFactsOver(store, {
      hostOfChat: () => hostId,
      keepAgents: () => ({ agentId: AGENT, folderAgentId: null }),
    }),
    usage: createTurnUsageStore(db, store),
  }).receive({ id: ulid(), bootId, ...body } as never, { hostId: from });
}

/** The computer reports a turn its runtime opened by itself in the chat. */
function runtimeOpens(): string {
  const runId = ulid();
  report({
    op: 'run.fact',
    fact: {
      kind: 'started',
      runId,
      sessionId: chatId,
      runtime: 'codex',
      runtimeTurnRef: 1,
      openedBy: 'runtime',
      agentId: AGENT,
    },
  });
  return runId;
}

/** A clean run of the chat the home saw start, in `status`. */
function cleanRun(
  status: 'running' | 'ended',
  ending: 'completed' | 'lost_contact' = 'completed'
): string {
  const run = store.create({ chatKey: chatId, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({
      status,
      agentId: AGENT,
      ownerEpoch: remoteRunOwner(hostId, BOOT),
      startedAt: new Date().toISOString(),
      ...(status === 'ended' ? { ending, endedAt: new Date().toISOString() } : {}),
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

/** The computer reports that a run read outside words. */
const markRaised = (runId: string, mark = 'outsider', source?: object) => ({
  op: 'records.put',
  record: {
    kind: 'mark_raised',
    actor: { kind: 'agent', agentId: AGENT },
    at: Date.now(),
    runId,
    raised: { mark, ...(source ? { source } : {}) },
  },
});

/** The agent calls `mcp.add` in a run; whether it waits for a card. */
async function heldForACard(runId: string): Promise<boolean> {
  const abort = new AbortController();
  const call = {
    op: 'tools.call',
    agentId: AGENT,
    sessionId: chatId,
    runId,
    tool: 'probe_mcp_add',
    input: { name: 'ledger' },
  } as WireToolsCall;
  const answer = server().serve(call, abort.signal, caller());
  await Promise.race([answer, vi.waitFor(() => expect(approvals.listPending()).toHaveLength(1))]);
  const held = approvals.listPending().length === 1;
  abort.abort();
  await answer;
  return held;
}

const TRUSTED_GATE = {
  readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
  readAgentPermissions: async () => ({ actions: { 'mcp.add': 'allowed' } }),
  arrivalPending: () => false,
} as never;

beforeEach(async () => {
  chatId = randomUUID();
  db = createTestDb();
  ran = [];
  approvals = new ApprovalService(db);
  initCapabilityTierGate({ approvals });
  initPermissionGate(TRUSTED_GATE);
  setComputerOwner(computerOwnerOver(() => OWNER));
  await initAgentIdentityService(db).mint({ agentPath: AGENT_PATH, displayName: 'Prober' });
  linkAndBind();
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  setBackgroundCalls(undefined);
  uninstallRunRecord();
  setComputerOwner(undefined);
  resetAgentIdentityService();
});

describe('a runtime-opened turn after a marked one (C1)', () => {
  it.each([
    ['', false],
    [' with a clean message waiting in line', true],
  ])('holds mcp.add for a card%s, and runs nothing', async (_case, waiting) => {
    markedTurnEnded();
    if (waiting) {
      store.create({ chatKey: chatId, status: 'queued', openedBy: 'caller', origin: null });
    }
    const runId = runtimeOpens();
    const call = {
      op: 'tools.call',
      agentId: AGENT,
      sessionId: chatId,
      runId,
      tool: 'probe_mcp_add',
      input: { name: 'ledger' },
    } as WireToolsCall;
    const abort = new AbortController();
    const held = server().serve(call, abort.signal, caller());
    await vi.waitFor(() => expect(approvals.listPending()).toHaveLength(1));
    expect(approvals.listPending()[0]).toMatchObject({ capabilityId: 'mcp.add' });
    abort.abort();
    await held;
    expect(ran).toEqual([]);
  });

  it('runs mcp.add when the chat’s earlier turn carried no mark', async () => {
    const run = store.create({
      chatKey: chatId,
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    db.update(turnRuns)
      .set({
        status: 'settled',
        agentId: AGENT,
        ownerEpoch: remoteRunOwner(hostId, BOOT),
        frozenMarks: '{}',
        startedAt: new Date().toISOString(),
      })
      .where(eq(turnRuns.id, run.id))
      .run();
    const runId = runtimeOpens();
    const call = {
      op: 'tools.call',
      agentId: AGENT,
      sessionId: chatId,
      runId,
      tool: 'probe_mcp_add',
      input: { name: 'ledger' },
    } as WireToolsCall;
    expect(await server().serve(call, new AbortController().signal, caller())).toMatchObject({
      ok: true,
    });
    expect(ran).toEqual(['ledger']);
  });
});

describe('a mark the computer reports as a record (C1)', () => {
  it('raised by a runtime’s own web read, holds the turn that follows', async () => {
    setRecordPorts({ agentOf: () => ({ name: 'Prober', path: AGENT_PATH }), outsider: () => {} });
    const run = cleanRun('running');
    report(markRaised(run, 'outsider', { kind: 'web', host: 'example.com' }));
    report({ op: 'run.fact', fact: { kind: 'ended', runId: run, ending: 'completed' } });
    resetRecordPorts();
    expect(await heldForACard(runtimeOpens())).toBe(true);
  });

  it.each(['outsider', 'outside_text', 'room_words'])(
    'raised as %s on a live run, is kept on its row, by its run or its chat',
    (mark) => {
      setRecordPorts({
        agentOf: () => ({ name: 'Prober', path: AGENT_PATH }),
        outsider: () => {},
        outsideText: () => {},
        roomWords: () => {},
      });
      const byRun = cleanRun('running');
      report(markRaised(byRun, mark));
      expect(runCarriesOutsiderMark(store, byRun)).toBe(true);
      db.update(turnRuns).set({ status: 'settled' }).where(eq(turnRuns.id, byRun)).run();
      const byChat = cleanRun('running');
      const { runId: _runId, ...record } = markRaised(byChat, mark).record;
      report({ op: 'records.put', record: { ...record, chatId } });
      expect(runCarriesOutsiderMark(store, byChat)).toBe(true);
      resetRecordPorts();
    }
  );
});

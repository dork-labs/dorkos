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
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import {
  endReadMark,
  noteReadMark,
  sessionReadOutsideText,
} from '../../../services/core/turn-power/live-outsider-turns.js';
import { primaryOf } from '../../../services/session/resolution/session-key-registry.js';
import type { RunStore } from '../../../services/runs/run-store.js';
import {
  createRecordWriters,
  resetRecordPorts,
  type RecordPorts,
  setRecordPorts,
} from '../../../services/runs/records/index.js';
import { runCarriesOutsiderMark } from '../../../services/runs/turn-levels/run-marks.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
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
import { noteRemoteStart, remoteTurnStarted } from '../../computers/remote-clean-turn.js';
import { turnLevelAtEnd } from '../../agent-tool-reach/background-calls.js';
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
let late: ReturnType<typeof vi.fn<NonNullable<RecordPorts['lateMark']>>>;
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

const caller = () => ({
  hostId,
  bootId: BOOT,
  callId: ulid(),
  agreed: ['tools.call.marks' as const],
  hold: () => true,
});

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
  // With the reader the server itself freezes a turn's level by.
  store = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true, turnLevelAtEnd });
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
      turnStarted: remoteTurnStarted,
    }),
    usage: createTurnUsageStore(db, store),
    marks: { chatsOn: () => [], keep: () => {} },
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

/** The agent's call of `mcp.add` in a run, which says the computer raised no mark. */
const mcpAddCall = (runId: string, over: { backgroundWorkId?: string } = {}) =>
  ({
    op: 'tools.call',
    agentId: AGENT,
    sessionId: chatId,
    runId,
    tool: 'probe_mcp_add',
    input: { name: 'ledger' },
    marks: {},
    ...over,
  }) as WireToolsCall;

/** The agent calls `mcp.add` in a run; whether it waits for a card. */
async function heldForACard(runId: string): Promise<boolean> {
  const abort = new AbortController();
  const call = mcpAddCall(runId);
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
  late = vi.fn<NonNullable<RecordPorts['lateMark']>>();
  setRecordPorts({ lateMark: late });
});

afterEach(() => {
  resetRecordPorts();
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
    const call = mcpAddCall(runId);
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
    const call = mcpAddCall(runId);
    expect(await server().serve(call, new AbortController().signal, caller())).toMatchObject({
      ok: true,
    });
    expect(ran).toEqual(['ledger']);
  });
});

describe('a mark the computer reports as a record (C1)', () => {
  it.each(['outsider', 'outside_text', 'room_words', 'cleared_read'])(
    'raised as %s after its run ended, holds the next runtime-opened turn',
    async (mark) => {
      const lost = cleanRun('ended');
      const before = store.get(lost);
      report(markRaised(lost, mark));
      expect(store.get(lost)).toEqual(before);
      report(markRaised(lost, mark));
      expect(late.mock.calls.map(([run, from]) => [run.id, from])).toEqual([[lost, hostId]]);
      expect(await heldForACard(runtimeOpens())).toBe(true);
      expect(ran).toEqual([]);
    }
  );

  it('is not needed after lost contact: the next runtime-opened turn is held anyway', async () => {
    cleanRun('ended', 'lost_contact');
    expect(await heldForACard(runtimeOpens())).toBe(true);
  });

  it('reaches a runtime-opened turn already running after its run, and every one after that', async () => {
    const first = cleanRun('ended');
    const second = runtimeOpens();
    db.update(turnRuns).set({ status: 'settled' }).where(eq(turnRuns.id, second)).run();
    const third = runtimeOpens();
    expect(runCarriesOutsiderMark(store, third)).toBe(false);
    report(markRaised(first));
    expect(runCarriesOutsiderMark(store, second)).toBe(true);
    expect(await heldForACard(third)).toBe(true);
  });

  it('reaches the next runtime-opened turn through one that already ended', async () => {
    const first = cleanRun('ended');
    const second = runtimeOpens();
    // Opened after an ordinary end, so nothing but the late mark can mark it.
    expect(runCarriesOutsiderMark(store, second)).toBe(false);
    report({ op: 'run.fact', fact: { kind: 'ended', runId: second, ending: 'completed' } });
    report(markRaised(first));
    expect(await heldForACard(runtimeOpens())).toBe(true);
    expect(ran).toEqual([]);
  });

  it('is taken from the boot that owned the run, though a later boot reports by now', async () => {
    const first = cleanRun('ended');
    const later = '01HZY8X3K7Q4M2N6P9R5T1V0WM';
    const second = cleanRun('ended');
    db.update(turnRuns)
      .set({ ownerEpoch: remoteRunOwner(hostId, later) })
      .where(eq(turnRuns.id, second))
      .run();
    report({ op: 'run.fact', fact: { kind: 'delivered', runId: second } }, hostId, later);
    report(markRaised(first), hostId, BOOT);
    expect(late.mock.calls.map(([run]) => run.id)).toEqual([first]);
    expect(runCarriesOutsiderMark(store, first)).toBe(true);
  });

  it('leaves a turn that ran before its run as it was', () => {
    const before = cleanRun('ended');
    db.update(turnRuns)
      .set({ openedBy: 'runtime', startedAt: '2026-01-01T00:00:00.000Z' })
      .where(eq(turnRuns.id, before))
      .run();
    report(markRaised(cleanRun('ended')));
    expect(runCarriesOutsiderMark(store, before)).toBe(false);
  });

  // Not written, it still marks the run it names, but only on that computer's own word (W20).
  it.each<[string, () => [string, string], boolean]>([
    ['another boot', () => [hostId, '01HZY8X3K7Q4M2N6P9R5T1V0WM'], true],
    ['another computer', () => ['dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WJ', BOOT], false],
  ])('is refused from %s, and still marks only that computer’s run', async (_case, from, held) => {
    const lost = cleanRun('ended');
    report(markRaised(lost), ...from());
    expect(late).not.toHaveBeenCalled();
    expect(await heldForACard(runtimeOpens())).toBe(held);
  });

  it.each([
    { mark: 'alias_level', fromChatId: 'chat-a', toChatId: 'chat-b' },
    { mark: 'teammate_meter', costUsd: 1 },
  ])('refuses a late $mark, which is not a mark of outside words', async (raised) => {
    const ended = cleanRun('ended');
    const body = markRaised(ended);
    report({ ...body, record: { ...body.record, raised } });
    expect(late).not.toHaveBeenCalled();
    expect(await heldForACard(runtimeOpens())).toBe(false);
  });

  it('is refused for an ended run when its actor is not the run’s, and still marks it', async () => {
    const lost = cleanRun('ended');
    const raised = markRaised(lost);
    raised.record.actor.agentId = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
    report(raised);
    expect(late).not.toHaveBeenCalled();
    expect(await heldForACard(runtimeOpens())).toBe(true);
  });

  it('raised by a runtime’s own web read, holds the turn that follows', async () => {
    setRecordPorts({ agentOf: () => ({ name: 'Prober', path: AGENT_PATH }), outsider: () => {} });
    const run = cleanRun('running');
    report(markRaised(run, 'outsider', { kind: 'web', host: 'example.com' }));
    report({ op: 'run.fact', fact: { kind: 'ended', runId: run, ending: 'completed' } });
    resetRecordPorts();
    expect(await heldForACard(runtimeOpens())).toBe(true);
  });

  it.each(['outsider', 'outside_text', 'room_words', 'cleared_read'])(
    'raised as %s on a live run, is kept on its row, by its run or its chat',
    (mark) => {
      setRecordPorts({
        agentOf: () => ({ name: 'Prober', path: AGENT_PATH }),
        outsider: () => {},
        outsideText: () => {},
        roomWords: () => {},
        clearedRead: () => {},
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

describe('a DorkOS tool call from a remote turn’s background work', () => {
  it('is refused once the turn ended with no level saved for it', async () => {
    const runId = cleanRun('running');
    report({
      op: 'records.put',
      record: {
        kind: 'background_work_registered',
        actor: { kind: 'agent', agentId: AGENT },
        at: Date.now(),
        runId,
        backgroundWorkId: 'bash-1',
        workKind: 'bash',
        label: 'Build',
        startedAt: Date.now(),
      },
    });
    report({ op: 'run.fact', fact: { kind: 'ended', runId, ending: 'completed' } });
    expect(createRunBackgroundWork(db, store).itemsOf(runId)).toEqual(['bash-1']);
    const call = mcpAddCall(runId, { backgroundWorkId: 'bash-1' });
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    const answer = await server().serve(call, new AbortController().signal, caller());
    resetAuditTrail();
    expect(answer).toMatchObject({ ok: false, code: 'not_your_run' });
    expect(ran).toEqual([]);
    expect(
      db.$client
        .prepare("select reason from audit_events where action = 'hub.relay.tools.refused'")
        .all()
    ).toEqual([{ reason: 'a run with no frozen level' }]);
  });
});

describe('a chat’s read mark when a turn starts on another computer', () => {
  /** A turn the home sends starts there; `over` changes its start, `marks` its row. */
  function homeSends(over: Partial<TurnStartRequest> = {}, marks: string | null = null): string {
    const run = store.create({
      chatKey: chatId,
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    db.update(turnRuns)
      .set({ status: 'starting', agentId: AGENT, ownerEpoch: remoteRunOwner(hostId, BOOT), marks })
      .where(eq(turnRuns.id, run.id))
      .run();
    noteRemoteStart({
      runId: run.id,
      attempt: 1,
      sessionId: chatId,
      agentId: AGENT,
      content: 'Add the ledger.',
      origin: { kind: 'interactive' },
      wireOrigin: 'chat',
      tier: 'owner',
      launcher: { kind: 'person' },
      chatBox: { window: 'window-made-up' },
      ...over,
    } as TurnStartRequest);
    return run.id;
  }

  /** The computer says it started, and the agent calls `mcp.add` in it. */
  async function startedHeld(runId: string): Promise<boolean> {
    report({
      op: 'run.fact',
      fact: {
        kind: 'started',
        runId,
        sessionId: chatId,
        runtime: 'codex',
        runtimeTurnRef: 1,
        openedBy: 'caller',
      },
    });
    return heldForACard(runId);
  }

  // An earlier turn's read marked the chat in this process.
  beforeEach(() => noteReadMark(primaryOf(chatId), AGENT_PATH, { kind: 'unknown' }));
  afterEach(() => endReadMark(primaryOf(chatId)));

  it('ends when a person’s own clean turn starts: its calls wait for no card', async () => {
    expect(await startedHeld(homeSends())).toBe(false);
    expect(ran).toEqual(['ledger']);
  });

  it('stays until the computer says that turn started', () => {
    homeSends();
    expect(sessionReadOutsideText(primaryOf(chatId))).toBe(true);
  });

  it.each<[string, Partial<TurnStartRequest>, string | null]>([
    ['whose run is marked', {}, '{"outsider":true}'],
    ['that carries a mark', { carriedMarks: { outsider: true } }, null],
    ['held to a bound', { permissionCeiling: 'runtime-default' }, null],
    ['another chat’s message started', { origin: { kind: 'chat-message' } }, null],
    ['a schedule started', { origin: { kind: 'schedule' }, unattended: true }, null],
    ['DorkOS carried on', { origin: { kind: 'resume' } }, null],
    ['nobody typed in the chat', { chatBox: undefined }, null],
  ])('stays for a turn %s: its calls still wait for a card', async (_case, over, marks) => {
    expect(await startedHeld(homeSends(over, marks))).toBe(true);
    expect(ran).toEqual([]);
  });
});

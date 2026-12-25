/**
 * A direct send's waiting queue row (spec `send-to-an-agent` §18.1 items 6-8,
 * P15, P17's queue-row half, P49): each one runs as a turn of its own, Send now
 * never takes it into the running turn, a revoked caller's run is cancelled
 * `caller_revoked` at admission and as its row drains, and a person's own send
 * to a paused agent is refused at the door.
 *
 * Real dispatcher, projector, SQLite queue and run record; only the runtime
 * underneath is a double.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agents, sessionMetadata, type Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import { chatClientId } from '@dorkos/shared/chat-client-id';
import type { TurnOrigin } from '@dorkos/shared/turn-port';
import type { StreamEvent } from '@dorkos/shared/types';

import { runtimeRegistry } from '../../core/runtime-registry.js';
import { setAgentHomeRegistry } from '../../core/agent-identity/agent-home.js';
import {
  dispatchMessage,
  listQueuedMessages,
  resetMessageDispatcher,
  setQueuedChatCeilingResolver,
} from '../../session/message-dispatcher.js';
import { setQueuedChatJoiner } from '../../session/message-dispatcher/state.js';
import { MessageQueueStore, setMessageQueueStore } from '../../session/message-queue-store.js';
import { createComputerTurnPort } from '../../session/turn-port/computer-turn-port.js';
import { disposeProjector, getOrCreateProjector } from '../../session/session-state-projector.js';
import {
  setQueuedChatActionsDeps,
  steerQueuedChatMessage,
  type QueuedChatActionsDeps,
} from '../../conversations/chat-messages/queued/queued-chat-actions.js';
import { getRunRecord, installRunRecord, uninstallRunRecord, type RunRecord } from '../index.js';
import type { RunStore, TurnRun } from '../run-store.js';
import { runDoorCapabilities } from '../sends/run-doors.js';
import type { DirectSendDeps } from '../sends/send-deps.js';
import { SendLimits } from '../sends/send-limits.js';
import { AgentSendStore } from '../sends/send-store.js';

/** A made-up agent and its home. */
const BETA = { id: '01BETAAGENTSENDQ0000000000', home: '/demo/agents/beta' } as const;
const EPOCH = '01BOOTEPOCHSENDQ0000000000';

let db: Db;
let queue: MessageQueueStore;
let inner: FakeAgentRuntime;
let runs: RunStore;
let record: RunRecord;
let sessionId: string;
let releaseLongTurn: (() => void) | undefined;
/** The runs whose caller's key reads as revoked. */
let revoked: Set<string>;
let paused: boolean;

const longTurn = async function* (): AsyncGenerator<StreamEvent> {
  yield { type: 'text_delta', data: { text: 'working' } };
  await new Promise<void>((resolve) => {
    releaseLongTurn = resolve;
  });
  yield { type: 'done', data: {} };
};

const quick = async function* (): AsyncGenerator<StreamEvent> {
  yield { type: 'text_delta', data: { text: 'reply' } };
  yield { type: 'done', data: {} };
};

/** A direct send's origin, from the caller named. */
function directSend(caller: 'person' | 'program' | 'agent'): TurnOrigin {
  return { kind: 'direct-send', caller, wordsTrusted: caller === 'person', marked: false };
}

/** Send through the real dispatcher. */
function send(clientId: string, content: string, origin: TurnOrigin = { kind: 'interactive' }) {
  return dispatchMessage({
    origin,
    sessionId,
    clientId,
    content,
    projector: getOrCreateProjector(sessionId, BETA.home),
    runtime: runtimeRegistry.get(inner.type),
    cwd: BETA.home,
  });
}

/** A person's turn that works until released. */
async function personWorking(): Promise<void> {
  await send('person-window', 'the running turn');
  await vi.waitFor(() => expect(inner.isTurnOpen(sessionId)).toBe(true));
}

/** The run that waits (or waited) on a queue row. */
function runOfRow(rowId: string): TurnRun {
  const run = runs.findByQueueMessage(rowId);
  expect(run).toBeDefined();
  return run!;
}

/** What each turn the runtime ran was given. */
function turnsRun(): string[] {
  return inner.sendMessage.mock.calls.map((call) => String(call[1]));
}

/** Let every pending microtask and timer-0 callback run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  db = createTestDb();
  const now = new Date().toISOString();
  db.insert(agents)
    .values({
      id: BETA.id,
      name: 'beta',
      displayName: 'Beta',
      runtime: 'claude-code',
      projectPath: BETA.home,
      registeredAt: now,
      updatedAt: now,
    })
    .run();
  setAgentHomeRegistry({
    isRegisteredHome: (dir) => dir === BETA.home,
    listRegisteredHomes: () => [BETA.home],
    managedWorkspaceOwner: () => null,
    roomsDir: null,
  });
  queue = new MessageQueueStore(db);
  setMessageQueueStore(queue);
  revoked = new Set();
  paused = false;
  const computer = createComputerTurnPort({
    meshCore: () => undefined,
    roomSessionPlace: () => undefined,
  });
  runs = installRunRecord(db, {
    epoch: EPOCH,
    computer: () => computer,
    callerRevoked: (run) => revoked.has(run.id),
    admission: {
      admission: {
        pausedAgent: () => (paused ? { name: 'Beta' } : undefined),
        machineFull: () => false,
      },
    },
  });
  record = getRunRecord()!;
  inner = new FakeAgentRuntime('send-queue-demo').withScenarios([longTurn, quick, quick, quick]);
  inner.getInternalSessionId.mockReturnValue(undefined);
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(inner);
  runtimeRegistry.setDefault(inner.type);
  sessionId = crypto.randomUUID();
  db.insert(sessionMetadata)
    .values({ sessionId, runtime: inner.type, agentPath: BETA.home, createdAt: now })
    .onConflictDoNothing()
    .run();
  setQueuedChatCeilingResolver(() => 'runtime-default');
});

afterEach(async () => {
  releaseLongTurn?.();
  releaseLongTurn = undefined;
  await vi.waitFor(() => expect(inner.isTurnOpen(sessionId)).toBe(false));
  await settle();
  setQueuedChatActionsDeps(undefined);
  setQueuedChatCeilingResolver(undefined);
  setQueuedChatJoiner(undefined);
  resetMessageDispatcher();
  uninstallRunRecord();
  setMessageQueueStore(undefined);
  disposeProjector(sessionId);
  setAgentHomeRegistry(undefined);
  vi.restoreAllMocks();
});

describe('a direct send waiting as a queue row (P49)', () => {
  it('runs as a turn of its own, in order, never folded, and Send now refuses it', async () => {
    // Purpose: fails if the drain join or Send now read only the client id. The two
    // direct sends carry a chat's client id here on purpose, so only the row's
    // `origin_kind` keeps them out of a join that would fold all three rows.
    setQueuedChatJoiner(() => {});
    setQueuedChatActionsDeps({
      store: { listByQueueMessage: () => [] },
      isBusy: async () => true,
      turnLevelOf: () => undefined,
      steerInto: async () => true,
      emitActivity: () => undefined,
      operatorName: () => null,
    } as unknown as QueuedChatActionsDeps);
    await personWorking();
    await send(chatClientId('program-a'), 'first send from A', directSend('agent'));
    await send(chatClientId('program-a'), 'second send from A', directSend('agent'));
    await send(chatClientId('chat-b'), 'from B', { kind: 'chat-message' });
    const rows = listQueuedMessages(sessionId).map((row) => row.id);
    expect(rows).toHaveLength(3);
    const [first, second, other] = rows.map(runOfRow);

    expect(await steerQueuedChatMessage(sessionId, rows[0]!)).toEqual({ outcome: 'not-chat-row' });
    expect(listQueuedMessages(sessionId).map((row) => row.id)).toEqual(rows);

    releaseLongTurn?.();
    await vi.waitFor(() => expect(runs.get(other!.id)?.status).toBe('ended'));
    expect(turnsRun()).toEqual([
      'the running turn',
      'first send from A',
      'second send from A',
      'from B',
    ]);
    for (const run of [first, second, other]) {
      expect(runs.get(run!.id)).toMatchObject({ status: 'ended', ending: 'completed' });
    }
  });
});

describe('stopping a send that waits as a queue row (§9.6, P38)', () => {
  it('takes its row alone and records stopped_by_caller', async () => {
    await personWorking();
    await send('program-a', 'stop this one', directSend('program'));
    await send('program-b', 'leave this one', directSend('program'));
    const [mine, other] = listQueuedMessages(sessionId).map((row) => runOfRow(row.id));
    const deps = {
      store: new AgentSendStore(db),
      limits: new SendLimits(),
      port: () => record.port,
      runs: () => runs,
    } as unknown as DirectSendDeps;
    const halt = runDoorCapabilities.find((capability) => capability.id === 'runs.halt')!;
    const answer = await halt.invoke(
      { logger: noopLogger, directSendDeps: deps },
      { runId: mine!.id },
      {
        caller: { kind: 'person', accountId: 'owner-1' },
      } as never
    );
    expect(answer).toMatchObject({ status: 'cancelled', stopped: true });
    expect(runs.get(mine!.id)?.endingDetail.cancelledBecause).toBe('stopped_by_caller');
    expect(listQueuedMessages(sessionId).map((row) => runOfRow(row.id).id)).toEqual([other!.id]);
  });
});

describe('a revoked caller (§8.6, P17)', () => {
  it('a direct send waiting as a queue row is cancelled caller_revoked as its row drains', async () => {
    // Purpose: fails if the drain launched a revoked caller's words, or left its row in line.
    await personWorking();
    await send('program-a', 'from a key that is about to go', directSend('program'));
    const [rowId] = listQueuedMessages(sessionId).map((row) => row.id);
    const run = runOfRow(rowId!);
    revoked.add(run.id);

    releaseLongTurn?.();
    await vi.waitFor(() => expect(runs.get(run.id)?.status).toBe('cancelled'));
    await settle();
    expect(runs.get(run.id)?.endingDetail.cancelledBecause).toBe('caller_revoked');
    expect(turnsRun()).toEqual(['the running turn']);
    expect(queue.get(rowId!)).toBeUndefined();
  });

  it('a direct send held on the space side is cancelled caller_revoked at admission', async () => {
    // Purpose: fails if admission handed over (or kept waiting) a revoked caller's run.
    const { runId } = record.port.start({
      sessionId,
      agentId: BETA.id,
      cwd: BETA.home,
      content: 'held while the agent is paused',
      origin: directSend('program'),
      tier: 'owner',
    });
    paused = true;
    await record.worker.runOnce();
    expect(runs.get(runId)).toMatchObject({ status: 'queued', waitReason: 'paused' });

    revoked.add(runId);
    record.effects.wakeAllStarts();
    await record.worker.runOnce();
    expect(runs.get(runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'caller_revoked' },
    });
    expect(turnsRun()).toEqual([]);
  });
});

describe('a direct send to a paused agent (§18.1 item 8, P15)', () => {
  it('is refused at the door when the person sent it, and saved to wait for anyone else', () => {
    paused = true;
    const start = (caller: 'person' | 'program') =>
      record.port.start({
        sessionId,
        agentId: BETA.id,
        cwd: BETA.home,
        content: `a ${caller}'s send`,
        origin: directSend(caller),
        tier: 'owner',
      });
    expect(() => start('person')).toThrow(expect.objectContaining({ reason: 'agent_paused' }));
    expect(runs.listForChat(sessionId)).toEqual([]);
    const { runId } = start('program');
    expect(runs.get(runId)?.status).toBe('queued');
  });
});

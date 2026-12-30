/**
 * W9 (DOR-5296): `POST /api/sessions/:id/command-intents/:intent` starts its
 * `/compact` through the turn port. Driven through the route's own hand-over
 * (`handOverIntent`) over the real run record, computer face and dispatcher;
 * only the runtime underneath is a double. The DOR-1101 rule holds: a person
 * told it failed never has it run afterwards.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { resetMessageDispatcher } from '../../services/session/message-dispatcher.js';
import { disposeProjector } from '../../services/session/session-state-projector.js';
import { createComputerTurnPort } from '../../services/session/turn-port/computer-turn-port.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../services/runs/index.js';
import type { TurnRun } from '../../services/runs/run-store.js';
import { handOverIntent } from '../session-command-intent-handover.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../services/rooms/reseat/required-launch-store.js';

const FOLDER = '/demo/agents/compact-route';

let db: Db;
let inner: FakeAgentRuntime;
let sessionId: string;

/** The run the last hand-over saved. */
let handedRun: string | undefined;

const turns = {
  handOver: async (input: StartTurnInput) => {
    const answer = await getRunRecord()!.handOver(input);
    handedRun = answer.runId;
    return answer;
  },
  port: () => getRunRecord()!.port,
};

beforeEach(() => {
  db = createTestDb();
  inner = new FakeAgentRuntime('compact-route-demo');
  inner.getInternalSessionId.mockReturnValue(undefined);
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(inner);
  runtimeRegistry.setDefault(inner.type);
  sessionId = crypto.randomUUID();
  handedRun = undefined;
  const computer = createComputerTurnPort({
    meshCore: () => undefined,
    roomSessionPlace: () => undefined,
    registry: runtimeRegistry,
  });
  installRunRecord(db, {
    epoch: '01BOOTEPOCHCOMPACTROUTE000',
    computer: () => computer,
    // The busy chat's run is held by this process, as a dispatcher's turn is.
    ownerHolds: () => true,
  });
});

afterEach(() => {
  resetMessageDispatcher();
  uninstallRunRecord();
  disposeProjector(sessionId);
  vi.restoreAllMocks();
});

/** The window sending the `/compact`. */
const WINDOW = 'web-7d1c2f00-0000-4000-8000-0000000000c2';

/** What a hand-over came to, as the status and body its route sends. */
function sent(answer: Awaited<ReturnType<typeof handOverIntent>>): {
  status: number;
  body: Record<string, unknown>;
} {
  if (answer === 'accepted') return { status: 202, body: { sessionId } };
  if (!answer) return { status: 500, body: {} };
  return { status: answer.refused.status, body: { ...answer.refused } };
}

/** Answer one `/compact` through the route's hand-over, as the route answers it. */
async function compact(
  windowId?: string,
  waitMs?: number
): Promise<{ status: number; body: Record<string, unknown> }> {
  const start: StartTurnInput = {
    sessionId,
    cwd: FOLDER,
    commandIntent: { id: 'compact', instructions: 'keep the decisions' },
    origin: { kind: 'interactive' },
    tier: 'owner',
  };
  return sent(await handOverIntent(turns, start, inner, windowId, waitMs));
}

/** A `running` run of the chat, by legal moves only: the chat is busy. */
function chatBusy(): TurnRun {
  const runs = getRunRecord()!.store;
  let run = runs.create({ chatKey: sessionId, status: 'queued', openedBy: 'caller', origin: null });
  run = runs.move(run, 'starting', runs.lease());
  run = runs.move(run, 'started', { runtime: inner.type, runtimeTurnRef: 1 });
  return runs.move(run, 'running');
}

/** The busy turn is this window's own: it holds the chat's lock. */
function windowHoldsLock(): void {
  inner.getLockInfo.mockReturnValue({ clientId: WINDOW, acquiredAt: Date.now() });
}

/** The busy turn ends, and the worker takes its next pass. */
async function busyTurnEnds(busy: TurnRun): Promise<void> {
  inner.getLockInfo.mockReturnValue(null);
  getRunRecord()!.store.move(getRunRecord()!.store.get(busy.id)!, 'ended');
  await getRunRecord()!.worker.runOnce();
}

describe('a /compact sent to the route, through the turn port', () => {
  it('is accepted, and its run runs the intent with the instructions typed', async () => {
    const { status, body } = await compact();

    expect(status).toBe(202);
    expect(body).toEqual({ sessionId });
    await vi.waitFor(() =>
      expect(inner.executeCommandIntent).toHaveBeenCalledWith(
        sessionId,
        'compact',
        expect.objectContaining({ instructions: 'keep the decisions' })
      )
    );
  });

  it('gets its run’s turn-usage row, as a message’s run does (O18)', async () => {
    // A runtime the ledger knows; the double's own name is not one.
    (inner as { type: string }).type = 'codex';
    expect((await compact()).status).toBe(202);

    await vi.waitFor(() => expect(getRunRecord()!.store.get(handedRun!)?.status).toBe('ended'));
    await vi.waitFor(() =>
      expect(getRunRecord()!.usage.get(handedRun!)).toMatchObject({ runId: handedRun })
    );
  });

  it('is refused at once on a busy chat, and never runs afterwards', async () => {
    chatBusy();
    const { status, body } = await compact();

    expect(status).toBe(409);
    expect(body.code).toBe('session_locked');
    // Nothing is left to start it later.
    expect(getRunRecord()!.store.get(handedRun!)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'refused_busy' },
    });
    expect(getRunRecord()!.effects.openStartOf(handedRun!)).toBeUndefined();
    expect(inner.executeCommandIntent).not.toHaveBeenCalled();
  });

  it('waits for the same window’s own turn, then runs, as it always did', async () => {
    const busy = chatBusy();
    windowHoldsLock();
    const answered = compact(WINDOW, 5_000);
    await vi.waitFor(() =>
      expect(getRunRecord()!.store.get(handedRun!)).toMatchObject({
        status: 'queued',
        waitReason: 'chat_busy',
      })
    );
    expect(inner.executeCommandIntent).not.toHaveBeenCalled();

    await busyTurnEnds(busy);

    expect((await answered).status).toBe(202);
    await vi.waitFor(() => expect(inner.executeCommandIntent).toHaveBeenCalledOnce());
  });

  it('answers 202 only once the summary runs, when the window’s lock outlives the busy run', async () => {
    const busy = chatBusy();
    windowHoldsLock();
    // The runtime's lock stays the window's after the record says its turn ended.
    inner.acquireLock.mockReturnValue(false);
    let answer: number | undefined;
    const answered = compact(WINDOW, 4_000).then((res) => (answer = res.status));
    await vi.waitFor(() =>
      expect(getRunRecord()!.store.get(handedRun!)?.waitReason).toBe('chat_busy')
    );

    // The worker launches the intent into the held lock: it is refused and waits again.
    getRunRecord()!.store.move(getRunRecord()!.store.get(busy.id)!, 'ended');
    await getRunRecord()!.worker.runOnce();
    expect(inner.acquireLock).toHaveBeenCalledOnce();
    expect(getRunRecord()!.store.get(handedRun!)).toMatchObject({
      status: 'queued',
      waitReason: 'chat_busy',
    });
    // No 202 yet: a launch refused at the lock is not a summary that began.
    expect(answer).toBeUndefined();

    // The window lets the lock go; the intent's next try runs it, and only then is it a 202.
    inner.getLockInfo.mockReturnValue(null);
    inner.acquireLock.mockReturnValue(true);
    await vi.waitFor(
      async () => {
        await getRunRecord()!.worker.runOnce();
        expect(inner.executeCommandIntent).toHaveBeenCalledOnce();
      },
      { timeout: 3_000, interval: 100 }
    );
    await answered;
    expect(answer).toBe(202);
  }, 10_000);

  it('waits for its own window’s turn only to the bound, then is taken back and never runs', async () => {
    const busy = chatBusy();
    windowHoldsLock();

    const { status, body } = await compact(WINDOW, 50);

    expect(status).toBe(409);
    expect(body.code).toBe('session_locked');
    // Not `expired`: its refusal already told the person, so the chat shows no line later.
    expect(getRunRecord()!.store.get(handedRun!)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'refused_busy' },
    });
    // The person was told it failed: the turn ending later starts nothing.
    await busyTurnEnds(busy);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(inner.executeCommandIntent).not.toHaveBeenCalled();
  });
});

describe('a /compact the computer face refuses because its agent is paused', () => {
  it('answers agent_paused with the refusal’s sentence and agent, never session_locked', async () => {
    const refusing = {
      handOver: async () => ({
        kind: 'refused' as const,
        runId: 'run-paused-1',
        reason: 'agent_paused' as const,
        refusal: {
          code: 'AGENT_PAUSED',
          message: 'Scout is paused.',
          agentId: '01SCOUTAGENTULID0000000000',
        },
      }),
      port: () => getRunRecord()!.port,
    };
    const start: StartTurnInput = {
      sessionId,
      cwd: FOLDER,
      commandIntent: { id: 'compact' },
      origin: { kind: 'interactive' },
      tier: 'owner',
    };
    const { status, body } = sent(await handOverIntent(refusing, start, inner));

    expect(status).toBe(409);
    expect(body).toMatchObject({
      code: 'agent_paused',
      detail: 'Scout is paused.',
      agentId: '01SCOUTAGENTULID0000000000',
    });
    expect(inner.executeCommandIntent).not.toHaveBeenCalled();
  });
});

/**
 * W9 (DOR-5296): `POST /api/sessions/:id/command-intents/:intent` starts its
 * `/compact` through the turn port. Driven through the route's own hand-over
 * (`handOverIntent`) over the real run record, computer face and dispatcher;
 * only the runtime underneath is a double. The DOR-1101 rule holds: a person
 * told it failed never has it run afterwards.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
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
import { handOverIntent } from '../session-command-intent-handler.js';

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

/** Answer one `/compact` through the route's hand-over, as the route answers it. */
async function compact(): Promise<{ status: number; body: Record<string, unknown> }> {
  const start: StartTurnInput = {
    sessionId,
    cwd: FOLDER,
    commandIntent: { id: 'compact', instructions: 'keep the decisions' },
    origin: { kind: 'interactive' },
    tier: 'owner',
  };
  const app = new Hono();
  app.post(
    '/c',
    async (c) => (await handOverIntent(c as never, turns, start, inner)) ?? c.body(null, 500)
  );
  const res = await app.request('/c', { method: 'POST' });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** A `running` run of the chat, by legal moves only: the chat is busy. */
function chatBusy(): TurnRun {
  const runs = getRunRecord()!.store;
  let run = runs.create({ chatKey: sessionId, status: 'queued', openedBy: 'caller', origin: null });
  run = runs.move(run, 'starting', runs.lease());
  run = runs.move(run, 'started', { runtime: inner.type, runtimeTurnRef: 1 });
  return runs.move(run, 'running');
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
});

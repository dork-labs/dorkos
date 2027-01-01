/**
 * W9 (DOR-5296): a person's `/compact` starts through the turn port. Its run is
 * saved like a typed message's, its intent is held in this process only (the
 * instructions a person typed are words, and never reach the database), and
 * the computer face runs it on the dispatcher's one path for an intent, which
 * marks the run `started` and `ended`. A restart before it starts loses it,
 * and the person is told to ask again. Real SQLite, dispatcher and projector;
 * only the runtime underneath is a double.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionMetadata, type Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { resetMessageDispatcher } from '../../session/message-dispatcher.js';
import { MessageQueueStore, setMessageQueueStore } from '../../session/message-queue-store.js';
import { disposeProjector } from '../../session/session-state-projector.js';
import { createComputerTurnPort } from '../../session/turn-port/computer-turn-port.js';
import { getRunRecord, installRunRecord, uninstallRunRecord, type RunRecord } from '../index.js';
import { RUN_LEASE_MS } from '../run-store.js';
import { EFFECT_LEASE_MS } from '../effects/worker.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../rooms/reseat/required-launch-store.js';

const FOLDER = '/demo/agents/summary';
const INSTRUCTIONS = 'keep the API decisions, drop the chatter';

let db: Db;
let inner: FakeAgentRuntime;
let record: RunRecord;
let sessionId: string;
let clock: number;

/** Let every pending microtask and timer-0 callback run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** One worker pass, and everything it set going. */
async function pass(): Promise<void> {
  await record.worker.runOnce();
  await settle();
}

/** Build the run record as a boot does, over the same database. */
function boot(epoch: string): RunRecord {
  const computer = createComputerTurnPort({
    meshCore: () => undefined,
    roomSessionPlace: () => undefined,
    registry: runtimeRegistry,
  });
  installRunRecord(db, { epoch, now: () => clock, computer: () => computer });
  return getRunRecord()!;
}

/** A person's `/compact` with instructions, as the route starts it. */
function compact(extra: Partial<StartTurnInput> = {}): StartTurnInput {
  return {
    sessionId,
    cwd: FOLDER,
    commandIntent: { id: 'compact', instructions: INSTRUCTIONS },
    origin: { kind: 'interactive' },
    tier: 'owner',
    ...extra,
  };
}

/** The run's `start_turn` effect. */
function startEffect(runId: string) {
  return record.effects.listForRun(runId).find((effect) => effect.kind === 'start_turn')!;
}

beforeEach(() => {
  db = createTestDb();
  clock = Date.now();
  setMessageQueueStore(new MessageQueueStore(db));
  inner = new FakeAgentRuntime('compact-demo');
  inner.getInternalSessionId.mockReturnValue(undefined);
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(inner);
  runtimeRegistry.setDefault(inner.type);
  sessionId = crypto.randomUUID();
  db.insert(sessionMetadata)
    .values({
      sessionId,
      runtime: inner.type,
      agentPath: FOLDER,
      createdAt: new Date().toISOString(),
    })
    .onConflictDoNothing()
    .run();
  record = boot('01BOOTEPOCHCOMPACT000000000');
});

afterEach(async () => {
  await settle();
  resetMessageDispatcher();
  uninstallRunRecord();
  setMessageQueueStore(undefined);
  disposeProjector(sessionId);
  vi.restoreAllMocks();
});

describe('a /compact through the turn port', () => {
  it('is saved as a run, with its intent held in this process and never its words on disk', () => {
    const { runId, status } = record.port.start(compact());

    expect(status).toBe('queued');
    expect(record.port.commandIntentOf(runId)).toEqual({
      id: 'compact',
      instructions: INSTRUCTIONS,
    });
    // The start names which intent it is, so a lost one can be told; the instructions stay out.
    expect(startEffect(runId).payload).toMatchObject({ commandIntent: { id: 'compact' } });
    expect(JSON.stringify(startEffect(runId).payload)).not.toContain(INSTRUCTIONS);
  });

  it('runs on the dispatcher’s intent path, which marks the run started and ended', async () => {
    const { runId } = record.port.start(compact());
    await pass();

    await vi.waitFor(() => expect(record.store.get(runId)?.status).toBe('ended'));
    expect(record.store.get(runId)).toMatchObject({ ending: 'completed' });
    expect(inner.executeCommandIntent).toHaveBeenCalledWith(sessionId, 'compact', {
      cwd: FOLDER,
      instructions: INSTRUCTIONS,
      asTyped: true,
      // The port's run rides the send, so the turn holds that run's rules object (C3).
      runId,
    });
    expect(inner.sendMessage).not.toHaveBeenCalled();
  });

  it('is lost by a restart before it starts, and the person is told to ask again', async () => {
    const { runId } = record.port.start(compact());
    uninstallRunRecord();
    clock += Math.max(RUN_LEASE_MS, EFFECT_LEASE_MS) + 1;
    record = boot('01BOOTEPOCHCOMPACT000000001');
    await pass();

    expect(record.store.get(runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'start_lost' },
    });
    expect(record.effects.byKey(`notify:${runId}:command_lost`)).toBeDefined();
    expect(record.effects.byKey(`notify:${runId}:start_lost`)).toBeUndefined();
    expect(inner.executeCommandIntent).not.toHaveBeenCalled();
  });

  it.each([
    ['a source', { sourceRef: 'demo-send:1' }],
    ['a protected source', { sourceRef: 'demo-send:1', protectedWords: true as const }],
  ])('is refused before anything is saved when it names %s', (_name, extra) => {
    expect(() => record.port.start(compact(extra))).toThrow(
      expect.objectContaining({ reason: 'invalid_input' })
    );
    expect(record.store.liveRunOf(sessionId)).toBeUndefined();
  });
});

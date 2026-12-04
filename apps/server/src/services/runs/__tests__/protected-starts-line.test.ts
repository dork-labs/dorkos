/**
 * T11b (DOR-5500, spec `turns-survive-restarts` §4.7): the line a protected
 * launch passes only while its run is `starting` for it, the clean stop, and
 * the wake for a chat that is busy with no run behind it, including that the
 * wake cannot spin a launch that keeps being refused.
 *
 * Over the hand-over-now world's store and run record; a room hand-off's
 * ending stands for the three sources whose claim only reads.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { eq, sessionMessageAcceptanceReceipts } from '@dorkos/db';
import {
  PrivateSessionMessageAcceptanceService,
  type PrivateSessionMessageSourceAdapter,
} from '../../conversations/private-messages/acceptance.js';
import { getMessageQueueStore } from '../../session/message-queue-store.js';
import { turnFacts } from '../../session/turn-port/facts.js';
import {
  forgetLine,
  handBackProtectedLaunches,
  markLaunchDead,
  protectedLine,
} from '../../session/turn-port/protected-line.js';
import { droppedAtLine } from '../../session/launch/protected-launch.js';
import { endUnstartedLaunch } from '../../session/message-dispatcher/launch.js';
import { pumpLocked } from '../../session/message-dispatcher/pump.js';
import type { HandOverResult } from '../../session/turn-port/index.js';
import { wireProtectedStarts } from '../../../startup/protected-starts.js';
import { getRunRecord, installRunRecord, uninstallRunRecord, type RunRecord } from '../index.js';
import {
  AGENT,
  chat,
  db,
  fromTheWeb,
  inner,
  record,
  useHandOverNow,
} from './hand-over-now.fixture.js';

useHandOverNow();

/** The runs whose line a case built: this process's marks outlive a case otherwise. */
const lines: string[] = [];
afterEach(() => {
  for (const runId of lines.splice(0)) forgetLine(runId);
});

/** A room hand-off's ending whose claim always admits. */
function handoffSource(sessionId: string): PrivateSessionMessageSourceAdapter {
  return {
    kind: 'room_handoff_terminal',
    consume: (_tx, ref) => ({
      sourceKind: 'room_handoff_terminal',
      sourceId: (ref as { handoffId: string }).handoffId,
      sourceGeneration: ref.sourceGeneration,
      sessionId,
      agentId: AGENT.id,
      originRuntime: inner.type,
      originAgentPath: AGENT.home,
      originAuthorityDigest: 'digest',
      queuePlaceholder: '[Room handoff update]',
    }),
    prepare: async (receipt) => ({
      sourceKind: receipt.sourceKind,
      sourceId: receipt.sourceId,
      sourceGeneration: receipt.sourceGeneration,
      content: 'The hand-off ended.',
    }),
    revalidate: () => ({ content: 'The hand-off ended.' }),
  };
}

/** One chat and its protected source, wired through `runs`' port. */
function world(runs: RunRecord = record) {
  const sessionId = chat();
  const acceptance = new PrivateSessionMessageAcceptanceService(
    db,
    getMessageQueueStore()!,
    [handoffSource(sessionId)],
    'boot-1'
  );
  wireProtectedStarts({ db, acceptance, port: runs.port, queue: getMessageQueueStore() });
  const { receipt } = acceptance.accept({
    kind: 'room_handoff_terminal',
    handoffId: `h-${sessionId}`,
    sourceGeneration: '1',
  });
  const state = () =>
    db
      .select()
      .from(sessionMessageAcceptanceReceipts)
      .where(eq(sessionMessageAcceptanceReceipts.id, receipt.id))
      .get()?.state;
  return { sessionId, receipt, runId: receipt.queueMessageId, state };
}

/** Claimed and launching: the computer face built its line, then the launch began. */
async function launching() {
  const w = world();
  const line = protectedLine(w.runId);
  lines.push(w.runId);
  const built = await record.port.build(record.port.get(w.runId)!, { tier: 'owner' });
  expect(built.kind).toBe('turn');
  expect(turnFacts()!.dispatcher.launchBegins(w.runId)).toEqual({ kind: 'starting' });
  expect(line.lineHolds()).toBe(true);
  return { ...w, line };
}

describe('the line', () => {
  it('a launch whose run was handed back is dropped at the line, and gives the runtime nothing', async () => {
    // Purpose: fails if a launch the space side already took back can still give a runtime the words.
    const { runId, line, state } = await launching();
    turnFacts()!.dispatcher.handBack(runId);
    expect(state()).toBe('accepted');
    let cleaned = false;
    const dropped = droppedAtLine({ protectedTurn: line }, { cleanup: () => (cleaned = true) });
    expect(dropped).toBe(true);
    expect(cleaned).toBe(true);
    expect(record.port.get(runId)?.status).toBe('queued');
  });

  it('a withdrawn launch is dropped at the line while its run still reads starting', async () => {
    const { runId, line } = await launching();
    markLaunchDead(runId);
    expect(record.port.get(runId)?.status).toBe('starting');
    expect(droppedAtLine({ protectedTurn: line }, { cleanup: () => {} })).toBe(true);
  });

  it('a launch that crossed the line and reached no started fact ends outcome_unknown, never back in line', async () => {
    const { runId, line, state } = await launching();
    line.crossed();
    endUnstartedLaunch({ turn: { protectedTurn: line } }, turnFacts()!.dispatcher, runId);
    expect(record.port.get(runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'outcome_unknown' },
    });
    expect(state()).toBe('outcome_unknown');
  });

  it('one short of the line that ends without a turn is handed back, and its claim given back', async () => {
    const { runId, line, state } = await launching();
    endUnstartedLaunch({ turn: { protectedTurn: line } }, turnFacts()!.dispatcher, runId);
    expect(record.port.get(runId)?.status).toBe('queued');
    expect(state()).toBe('accepted');
  });
});

describe('a clean stop', () => {
  it('hands back every protected launch short of the line before the exit, and none past it', async () => {
    // Purpose: fails if a clean stop leaves a claimed start for the next boot to mark outcome_unknown.
    const short = await launching();
    const past = await launching();
    past.line.crossed();
    expect(handBackProtectedLaunches()).toBe(1);
    expect(record.port.get(short.runId)?.status).toBe('queued');
    expect(short.state()).toBe('accepted');
    expect(short.line.lineHolds()).toBe(false);
    expect(record.port.get(past.runId)?.status).toBe('starting');
    expect(past.state()).toBe('dispatching');
  });
});

describe('the wake for a chat busy with no run behind it', () => {
  it('the pump, finding the chat free, hands a protected run waiting chat_busy over now', () => {
    const w = world();
    const run = record.port.get(w.runId)!;
    record.store.move(run, 'queued', { waitReason: 'chat_busy' });
    record.starts.reopen(record.store.get(w.runId)!, 60_000);
    // Another caller's run waiting the same way is left to its own backoff.
    const other = record.port.start({
      ...fromTheWeb(w.sessionId, 'hello'),
      notAfter: Date.now() + 60_000,
    });
    record.store.move(record.store.get(other.runId)!, 'queued', { waitReason: 'chat_busy' });
    record.starts.reopen(record.store.get(other.runId)!, 60_000);
    const before = Date.now();

    pumpLocked(w.sessionId);

    expect(record.effects.openStartOf(w.runId)!.availableAt).toBeLessThanOrEqual(before + 1);
    expect(record.effects.openStartOf(other.runId)!.availableAt).toBeGreaterThan(before + 1_000);
  });

  it('a launch refused every time after the wake is handed over a bounded number of times', async () => {
    // Purpose: fails if the wake re-hands a refused protected run with no delay, without end.
    let clock = Date.now();
    let handOvers = 0;
    let sessionId = '';
    const handOver = async ({ runId }: { runId: string }): Promise<HandOverResult> => {
      handOvers += 1;
      // As the dispatcher does for a chat busy with no run: accepted, handed back at once,
      // and its pump finds the chat free again.
      turnFacts()!.dispatcher.handBack(runId);
      turnFacts()!.dispatcher.chatMayBeFree?.(sessionId);
      return { answer: { accepted: true } };
    };
    uninstallRunRecord();
    installRunRecord(db, {
      epoch: '01BOOTEPOCHPROTECTEDWAKE00',
      now: () => clock,
      computer: () =>
        ({
          holds: () => false,
          withdraw: () => true,
          removeQueued: () => false,
          stop: async () => undefined,
          start: async (request: { runId: string }) => (await handOver(request)).answer,
          handOver,
        }) as never,
      admission: { admission: { pausedAgent: () => undefined, machineFull: () => false } },
    });
    const runs = getRunRecord()!;
    const w = world(runs);
    sessionId = w.sessionId;
    runs.store.move(runs.store.get(w.runId)!, 'queued', { waitReason: 'chat_busy' });
    for (let i = 0; i < 10; i++) {
      await runs.worker.runOnce();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    // The first hand-over, and the one wake for its wait; then the normal backoff holds.
    expect(handOvers).toBeLessThanOrEqual(2);
    clock += 10 * 60_000;
    await runs.worker.runOnce();
    expect(handOvers).toBeLessThanOrEqual(3);
  });
});

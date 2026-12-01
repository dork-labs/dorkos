/**
 * A page's events start through the turn port (spec `turns-survive-restarts`
 * §4.7, T11b step 2, DOR-5500): the pump's admission saves the receipt, its run
 * and its `start_turn` together; the run's source claims the batch when the
 * run is let go; and every way a receipt ends, ends its run with it.
 *
 * Over the real page source, grants, acceptance service and run record on a
 * migrated SQLite store; the computer face, where a case needs one, is a double.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  canvasDocBatches,
  canvasDocEvents,
  eq,
  sessionMessageAcceptanceReceipts,
  sessionMessageQueue,
  turnEffects,
  type Db,
} from '@dorkos/db';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../../runs/index.js';
import { turnFacts } from '../../../session/turn-port/facts.js';
import type { HandOverResult } from '../../../session/turn-port/index.js';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { wireProtectedStarts } from '../../../../startup/protected-starts.js';
import { DocBatchDeliveryPump } from '../delivery/pump.js';
import { inspectAcceptedDocIntegrity } from '../delivery/resume.js';
import type { DocBeforeClaim } from '../delivery/final-budget.js';
import { privateDocTurnBudget } from '../delivery/final-budget.js';
import { batchFixture, NOW, type BatchFixture } from './batch-fixtures.js';

const databases: Db[] = [];
afterEach(() => {
  uninstallRunRecord();
  for (const db of databases.splice(0)) if (db.$client.open) db.$client.close();
});

const EPOCH = '01DOCB00T1000000000000000A';
const LATER_EPOCH = '01DOCB00T2000000000000000B';

/** The page world: the run record over the fixture's store, and pages wired as startup wires them. */
function pageWorld(
  opts: {
    beforeClaim?: DocBeforeClaim;
    handOver?: (request: TurnStartRequest) => Promise<HandOverResult>;
    file?: BatchFixture;
  } = {}
) {
  let time = Date.parse(NOW);
  const now = () => new Date(time);
  const f =
    opts.file ??
    batchFixture(
      ':memory:',
      null,
      undefined,
      'boot-1',
      'claude-code',
      now,
      opts.beforeClaim ?? privateDocTurnBudget
    );
  if (!opts.file) databases.push(f.db);
  const requests: TurnStartRequest[] = [];
  const answer = opts.handOver ?? (async () => ({ answer: { accepted: true } }) as never);
  const handOver = (request: TurnStartRequest) => {
    requests.push(request);
    return answer(request);
  };
  installRunRecord(f.db, {
    epoch: EPOCH,
    now: () => time,
    ownerHolds: () => true,
    computer: () =>
      ({
        holds: () => false,
        withdraw: () => true,
        removeQueued: () => false,
        stop: async () => undefined,
        start: async (request: TurnStartRequest) => (await handOver(request)).answer,
        handOver,
      }) as never,
    admission: { admission: { pausedAgent: () => undefined, machineFull: () => false } },
  });
  const record = getRunRecord()!;
  wireProtectedStarts({
    db: f.db,
    acceptance: f.admission.acceptance,
    port: record.port,
    queue: f.queue,
    now: () => time,
  });
  const pump = new DocBatchDeliveryPump({
    db: f.db,
    store: f.store,
    grants: f.grants,
    admission: f.admission,
    now,
    capacity: () => ({ available: true }),
    budget: () => ({ available: true }),
    markWaitingWarning: () => false,
  });
  const receipt = (id: string) =>
    f.db
      .select()
      .from(sessionMessageAcceptanceReceipts)
      .where(eq(sessionMessageAcceptanceReceipts.id, id))
      .get();
  /** One page input, admitted by the pump: its receipt. */
  const admitted = () => {
    f.input();
    time += 1001;
    expect(pump.run()).toMatchObject({ admitted: 1 });
    return f.db.select().from(sessionMessageAcceptanceReceipts).all().at(-1)!;
  };
  const run = (id: string) => record.store.get(id);
  const build = (id: string) => record.port.build(record.store.get(id)!, { tier: 'owner' });
  return {
    f,
    record,
    requests,
    pump,
    receipt,
    admitted,
    run,
    build,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

/** The page's own status lines, newest last. */
function statuses(f: BatchFixture): Record<string, unknown>[] {
  return f.db
    .select()
    .from(canvasDocEvents)
    .where(eq(canvasDocEvents.direction, 'system'))
    .all()
    .map((event) => event.payload as Record<string, unknown>);
}

describe('a page’s events start through the port', () => {
  it('the pump’s admission saves the run and its start with the receipt, and no queue row (F69)', () => {
    // Purpose: fails if a page's words wait as a queue row, or its status names anything but its run.
    const w = pageWorld();
    const receipt = w.admitted();
    const run = w.run(receipt.queueMessageId);
    expect(run).toMatchObject({
      status: 'queued',
      origin: { kind: 'extension-message' },
      sourceRef: `doc-batch:${receipt.sourceId}`,
    });
    expect(w.record.effects.openStartOf(run!.id)).toBeDefined();
    expect(w.f.db.select().from(sessionMessageQueue).all()).toEqual([]);
    expect(receipt.state).toBe('accepted');
    expect(w.f.store.getBatch(receipt.sourceId)).toMatchObject({
      status: 'accepted',
      admissionReceiptId: receipt.id,
    });
    expect(statuses(w.f).at(-1)).toMatchObject({ status: 'routed', messageId: run!.id });
  });

  it('its run is claimed at build: the batch goes dispatching and the start carries the page’s events (F70)', async () => {
    const w = pageWorld();
    const receipt = w.admitted();
    const built = await w.build(receipt.queueMessageId);
    expect(built.kind).toBe('turn');
    if (built.kind !== 'turn') return;
    expect(built.input).toMatchObject({
      protectedWords: true,
      unattended: true,
      runtime: 'claude-code',
      carriedMarks: { outsider: true },
      docEvents: { batchId: receipt.sourceId, documentId: w.f.documentId },
    });
    expect(w.receipt(receipt.id)?.state).toBe('dispatching');
    expect(w.f.store.getBatch(receipt.sourceId)?.status).toBe('dispatching');
    // The page's events are never saved with the run's start (property 1).
    const saved = w.f.db
      .select()
      .from(turnEffects)
      .where(eq(turnEffects.runId, receipt.queueMessageId))
      .all();
    expect(JSON.stringify(saved)).not.toContain('docEvents');
  });

  it('a claim given back unused puts the batch back for the next claim', async () => {
    // Purpose: fails if a give-back leaves the batch `dispatching`, so every later claim is refused.
    const w = pageWorld();
    const receipt = w.admitted();
    await w.build(receipt.queueMessageId);
    w.f.admission.acceptance.giveBackClaim(receipt.id);
    expect(w.receipt(receipt.id)?.state).toBe('accepted');
    expect(w.f.store.getBatch(receipt.sourceId)?.status).toBe('accepted');
    expect((await w.build(receipt.queueMessageId)).kind).toBe('turn');
  });
});

describe('a page’s budget is its own wait (source_deferred)', () => {
  it('a budget deferral at the claim names its time, and the next hand-over waits for it before any claim (F71)', async () => {
    const at = '2026-10-01T13:00:00.000Z';
    const w = pageWorld({
      beforeClaim: () => ({ decision: 'defer', reason: 'route_turn_budget', nextEligibleAt: at }),
    });
    const receipt = w.admitted();
    expect(await w.build(receipt.queueMessageId)).toEqual({
      kind: 'busy',
      retryAt: Date.parse(at),
      wait: 'source_deferred',
    });
    expect(w.receipt(receipt.id)?.state).toBe('accepted');
    expect(statuses(w.f).at(-1)).toMatchObject({
      status: 'waiting',
      reason: 'route_turn_budget',
      nextEligibleAt: at,
      messageId: receipt.queueMessageId,
    });
    // Before its time the source answers from the deferral alone: no claim is tried.
    const before = w.f.store.getBatch(receipt.sourceId);
    expect(await w.build(receipt.queueMessageId)).toEqual({
      kind: 'busy',
      retryAt: Date.parse(at),
      wait: 'source_deferred',
    });
    expect(w.f.store.getBatch(receipt.sourceId)).toEqual(before);
  });
});

describe('every way a page’s receipt ends, ends its run', () => {
  it('a kill between the claim and turn_start, then a boot: in doubt, cancelled, never handed over again (F76)', async () => {
    const w = pageWorld();
    const receipt = w.admitted();
    const runId = receipt.queueMessageId;
    await w.build(runId);
    expect(turnFacts()!.dispatcher.launchBegins(runId)).toEqual({ kind: 'starting' });
    // The process dies. The next boot: the run record, then the receipts' boot pass.
    installRunRecord(w.f.db, { epoch: LATER_EPOCH, ownerHolds: () => false });
    const reboot = batchFixture(
      ':memory:',
      null,
      { db: w.f.db, documentId: w.f.documentId, grantId: w.f.grantId },
      'boot-2'
    );
    wireProtectedStarts({
      db: w.f.db,
      acceptance: reboot.admission.acceptance,
      port: getRunRecord()!.port,
      queue: reboot.queue,
    });
    expect(w.receipt(receipt.id)?.state).toBe('outcome_unknown');
    expect(w.f.store.getBatch(receipt.sourceId)?.status).toBe('in_doubt');
    // The dead boot's run is retired at the next pass and, its claim made, never handed over.
    await getRunRecord()!.worker.runOnce();
    expect(getRunRecord()!.store.get(runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'outcome_unknown' },
    });
    expect(w.requests).toEqual([]);
    expect(getRunRecord()!.effects.openStartOf(runId)).toBeUndefined();
  });

  it('the boot pass ends a dead boot’s claimed receipt before its run’s end is wired; the run ends when it comes back in line (F84)', async () => {
    // Purpose: names the order this depends on (§4.7, "Built in step 2"). At boot the receipts'
    // pass (`DocBatchAdmission.initializeBoot`, in `connector-services`) runs before
    // `wireProtectedStarts` (in `doc-delivery`) sets `protectedEndRun`, so the pass cannot end the
    // run itself. If that order changes, the first block below turns red: update F84 and §4.7.
    const w = pageWorld();
    const receipt = w.admitted();
    const runId = receipt.queueMessageId;
    await w.build(runId);
    expect(turnFacts()!.dispatcher.launchBegins(runId)).toEqual({ kind: 'starting' });
    // The process dies. The next boot, in startup's order: the run record, the receipts' boot pass
    // (inside the admission's construction), and only then the wiring.
    installRunRecord(w.f.db, { epoch: LATER_EPOCH, ownerHolds: () => false });
    const reboot = batchFixture(
      ':memory:',
      null,
      { db: w.f.db, documentId: w.f.documentId, grantId: w.f.grantId },
      'boot-2'
    );
    expect(reboot.admission.acceptance.protectedEndRun).toBeUndefined();
    // The boot pass ended the receipt first, and could not reach the run.
    expect(w.receipt(receipt.id)?.state).toBe('outcome_unknown');
    expect(getRunRecord()!.store.get(runId)?.status).toBe('starting');
    wireProtectedStarts({
      db: w.f.db,
      acceptance: reboot.admission.acceptance,
      port: getRunRecord()!.port,
      queue: reboot.queue,
    });
    // Back in line, its receipt already ended: cancelled, never handed over.
    await getRunRecord()!.worker.runOnce();
    expect(getRunRecord()!.store.get(runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'outcome_unknown' },
    });
    expect(w.requests).toEqual([]);
    expect(getRunRecord()!.effects.openStartOf(runId)).toBeUndefined();
  });

  it('the integrity pass cancels an accepted receipt and its run in one write (F77)', async () => {
    const w = pageWorld();
    const receipt = w.admitted();
    // The batch no longer waits on its receipt, and its source proves it changed: cancelled.
    w.f.db
      .update(canvasDocBatches)
      .set({ status: 'waiting' })
      .where(eq(canvasDocBatches.batchId, receipt.sourceId))
      .run();
    await inspectAcceptedDocIntegrity({
      db: w.f.db,
      admission: w.f.admission,
      now: () => new Date(NOW),
    });
    expect(w.receipt(receipt.id)).toMatchObject({
      state: 'cancelled',
      cancellationCode: 'document_recovery_authority_refused',
    });
    expect(w.run(receipt.queueMessageId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'document_recovery_authority_refused' },
    });
  });

  it('a page whose grant is gone at hand-over: receipt, batch and run cancelled together, nothing starts', async () => {
    const w = pageWorld();
    const receipt = w.admitted();
    w.f.grants.revoke(w.f.documentId, w.f.grantId, w.f.actor);
    await w.record.worker.runOnce();
    expect(w.receipt(receipt.id)?.state).toBe('cancelled');
    expect(w.f.store.getBatch(receipt.sourceId)?.status).toBe('cancelled');
    expect(w.run(receipt.queueMessageId)?.status).toBe('cancelled');
  });

  it('a paused agent gives the claim back, batch and all, and the run waits paused (F75)', async () => {
    let answer: HandOverResult = { answer: { refused: 'agent_paused' } };
    const w = pageWorld({ handOver: async () => answer });
    const receipt = w.admitted();
    await w.record.worker.runOnce();
    expect(w.run(receipt.queueMessageId)).toMatchObject({ status: 'queued', waitReason: 'paused' });
    expect(w.receipt(receipt.id)?.state).toBe('accepted');
    expect(w.f.store.getBatch(receipt.sourceId)?.status).toBe('accepted');
    // The pause lifts: the next hand-over claims again and is taken.
    answer = { answer: { accepted: true } } as never;
    w.advance(60_000);
    await w.record.worker.runOnce();
    expect(w.receipt(receipt.id)?.state).toBe('dispatching');
  });

  it('a person’s drop of a waiting page run cancels run, receipt and batch together (F75)', async () => {
    const w = pageWorld({ handOver: async () => ({ answer: { refused: 'agent_paused' } }) });
    const receipt = w.admitted();
    await w.record.worker.runOnce();
    expect(w.record.port.withdraw(receipt.queueMessageId, 'removed')).toBe(true);
    expect(w.run(receipt.queueMessageId)?.status).toBe('cancelled');
    expect(w.receipt(receipt.id)).toMatchObject({
      state: 'cancelled',
      cancellationCode: 'removed',
    });
    expect(w.f.store.getBatch(receipt.sourceId)?.status).toBe('cancelled');
  });
});

describe('a page’s run when its chat is rekeyed before the claim (F80)', () => {
  it('ends with a reason a person can see, or is claimed: never left waiting on a mismatched receipt', async () => {
    const w = pageWorld();
    const receipt = w.admitted();
    turnFacts()!.dispatcher.rekeyChat('session-1', 'canonical');
    expect(w.run(receipt.queueMessageId)?.sessionId).toBe('canonical');
    await w.record.worker.runOnce();
    const run = w.run(receipt.queueMessageId)!;
    const after = w.receipt(receipt.id)!;
    if (run.status === 'cancelled') {
      expect(after.state).toBe('cancelled');
      expect(w.f.store.getBatch(receipt.sourceId)?.status).toBe('cancelled');
      expect(statuses(w.f).at(-1)).toMatchObject({ status: 'cancelled' });
    } else {
      // Claimed and handed over, to the chat by the id it answers to now.
      expect(after.state).toBe('dispatching');
      expect(w.requests.map((request) => request.sessionId)).toEqual(['canonical']);
    }
  });
});

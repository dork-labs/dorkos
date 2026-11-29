/**
 * The run record a rooms harness runs on: the real record, its outbox and its
 * worker on the harness's own database, with a computer face that stands in for
 * the launch path (T10b). Admission, the room's slots and every write a trigger's
 * waiting run makes are the real ones; only the turn itself is scripted, by the
 * harness's runner, which ends the run here once its outcome settles.
 *
 * @module server/services/rooms/__tests__/room-test-record
 */
import { afterEach } from 'vitest';
import { ulid } from 'ulidx';
import type { Db } from '@dorkos/db';
import type { InterruptReceipt } from '@dorkos/shared/types';
import type { RunEnding, TurnStartAnswer, TurnStartRequest } from '@dorkos/shared/turn-port';
import type { ComputerTurnPort, HandOverResult } from '../../session/turn-port/index.js';
import { createRunFactsSink, createRunRecord, type RunRecord } from '../../runs/index.js';

/** Every record a harness made in this test, stopped when it ends. */
const live = new Set<RunRecord>();
afterEach(() => {
  for (const record of live) record.worker.stop();
  live.clear();
});

/** How a scripted turn tells the harness its run is over. */
export interface RunEnder {
  /**
   * End a run this computer took, with how its turn ended.
   *
   * @param runId - The run.
   * @param ending - How it ended.
   */
  end(runId: string, ending: RunEnding): void;
}

/**
 * This harness's computer face: it takes every run it is handed, says the turn
 * started and the runtime read its words, and ends it when the scripted runner
 * says so. A run it already holds is `already_held`, as the real face answers.
 */
export class HarnessComputer implements ComputerTurnPort, RunEnder {
  /** The runs this computer holds, by id: handed over and not ended yet. */
  readonly held = new Map<string, TurnStartRequest>();
  /** Every request it was handed, in order, for a test that reads them. */
  readonly requests: TurnStartRequest[] = [];
  private seq = 0;

  constructor(private readonly record: () => RunRecord) {}

  private facts() {
    const { store, notices, starts } = this.record();
    return createRunFactsSink(store, notices, starts);
  }

  /** @inheritdoc */
  async start(request: TurnStartRequest): Promise<TurnStartAnswer> {
    return (await this.handOver(request)).answer;
  }

  /** @inheritdoc */
  async handOver(request: TurnStartRequest): Promise<HandOverResult> {
    if (this.held.has(request.runId)) return { answer: { refused: 'already_held' } };
    this.held.set(request.runId, request);
    this.requests.push(request);
    const facts = this.facts();
    facts.report({
      kind: 'started',
      runId: request.runId,
      sessionId: request.sessionId,
      openedBy: 'caller',
      runtime: 'test-mode',
      runtimeTurnRef: (this.seq += 1),
    });
    facts.report({ kind: 'delivered', runId: request.runId });
    return { answer: { accepted: true } };
  }

  /** @inheritdoc */
  end(runId: string, ending: RunEnding): void {
    if (!this.held.delete(runId)) return;
    this.facts().report({ kind: 'ended', runId, ending });
  }

  /** @inheritdoc */
  withdraw(runId: string): boolean {
    return !this.held.has(runId);
  }

  /** @inheritdoc */
  holds(runId: string): boolean {
    return this.held.has(runId);
  }

  /** @inheritdoc */
  removeQueued(): boolean {
    return false;
  }

  /** @inheritdoc */
  async stop(): Promise<InterruptReceipt | undefined> {
    return undefined;
  }
}

/** A harness's record and the computer face it hands its runs to. */
export interface HarnessRecord {
  record: RunRecord;
  computer: HarnessComputer;
}

/**
 * The real run record on `db`, its worker started, its runs handed to a
 * {@link HarnessComputer}. Stopped after the test.
 *
 * @param db - The harness's database.
 */
export function createHarnessRecord(db: Db): HarnessRecord {
  const computer: HarnessComputer = new HarnessComputer(() => record);
  const record: RunRecord = createRunRecord(db, {
    epoch: ulid(),
    computer: () => computer,
    admission: { admission: { pausedAgent: () => undefined, machineFull: () => false } },
  });
  record.worker.start();
  live.add(record);
  return { record, computer };
}

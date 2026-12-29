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
import { forgetHeldRuns, holdRun, releaseRun } from '../../session/turn-port/facts.js';
import {
  createRunFactsSink,
  createRunRecord,
  type RoomSlotSeat,
  type RunRecord,
  type RunRecordOptions,
} from '../../runs/index.js';
import type { RoomService } from '../room-service.js';
import type { RoomTurnRunner } from '../room-turn-port.js';
import { overThePort } from './room-test-runners.js';

/** Every record a harness made in this test, stopped when it ends. */
const live = new Set<RunRecord>();
afterEach(() => {
  for (const record of live) record.worker.stop();
  live.clear();
  forgetHeldRuns();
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
  private busyLeft = 0;

  /**
   * Refuse the next hand-overs as `chat_busy`, as the dispatcher does when a
   * holder that is not this room's has the chat (a person typing into it).
   *
   * @param times - How many hand-overs to refuse; `Infinity` for every one.
   */
  refuseAsBusy(times: number): void {
    this.busyLeft = times;
  }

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
    if (this.busyLeft > 0) {
      this.busyLeft -= 1;
      return { answer: { refused: 'chat_busy' } };
    }
    this.held.set(request.runId, request);
    this.requests.push(request);
    // This process holds the turn, as the dispatcher does, so the record keeps it.
    holdRun(request.runId);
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

  /**
   * Production's order, when set: a turn's frame hears `turn_end` and finishes
   * before its run is recorded ended (the dispatcher's settle, once background
   * work drains). `later` records the end on the next task; `held` keeps it
   * until {@link flushEnds}, or for good, as a process that dies in between.
   */
  deferEnds: false | 'later' | 'held' = false;
  private readonly deferred: Array<[string, RunEnding]> = [];

  /** Record every ended run {@link deferEnds} held back, in order. */
  flushEnds(): void {
    for (const [runId, ending] of this.deferred.splice(0)) this.endNow(runId, ending);
  }

  /** @inheritdoc */
  end(runId: string, ending: RunEnding): void {
    if (this.deferEnds === 'held') this.deferred.push([runId, ending]);
    else if (this.deferEnds === 'later') setTimeout(() => this.endNow(runId, ending), 0);
    else this.endNow(runId, ending);
  }

  private endNow(runId: string, ending: RunEnding): void {
    if (!this.held.delete(runId)) return;
    this.facts().report({ kind: 'ended', runId, ending });
    releaseRun(runId);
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
  /** Room rows never stop a chat's background work. */
  async stopBackgroundWork(): Promise<'unsupported'> {
    return 'unsupported';
  }

  /** No runtime holds background work here. */
  async holdsBackgroundWork(): Promise<boolean> {
    return false;
  }
}

/** A harness's record and the computer face it hands its runs to. */
export interface HarnessRecord {
  record: RunRecord;
  computer: HarnessComputer;
}

/**
 * The real run record on `db`, its runs handed to a {@link HarnessComputer}.
 * A fresh boot: a new epoch on whatever the database already holds. The caller
 * starts its worker once the room is connected (`createRoomHarness`, which
 * rebuilds the room's slots first, as startup does). Stopped after the test.
 *
 * @param db - The harness's database.
 * @param opts - The room's slots admission asks (T10b), read at call time; the
 *   record's clock; a pause admission reads; and the other computers (W15).
 */
export function createHarnessRecord(
  db: Db,
  opts: Pick<RunRecordOptions, 'roomSlots' | 'now' | 'recovery' | 'remote'> & {
    pausedAgent?: (agentId: string | null, cwd: string | undefined) => { name: string } | undefined;
  } = {}
): HarnessRecord {
  const computer: HarnessComputer = new HarnessComputer(() => record);
  const record: RunRecord = createRunRecord(db, {
    epoch: ulid(),
    computer: () => computer,
    admission: {
      admission: {
        pausedAgent: (agentId, cwd) => opts.pausedAgent?.(agentId, cwd),
        machineFull: () => false,
      },
    },
    ...(opts.roomSlots ? { roomSlots: opts.roomSlots } : {}),
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.recovery ? { recovery: opts.recovery } : {}),
    ...(opts.remote ? { remote: opts.remote } : {}),
  });
  live.add(record);
  return { record, computer };
}

/**
 * The run record and computer face for a room service a test composes itself
 * (`createRoomSubsystem`, as the route tests do), outside `createRoomHarness`.
 * Hand the service `turns`, then `connect` it once it is built.
 *
 * @param db - The test's database.
 * @param runner - The scripted runner the test drives.
 * @param remote - The other computers a run may go to; none, every run is here.
 */
export function testTurnLine(
  db: Db,
  runner: RoomTurnRunner,
  remote?: RunRecordOptions['remote']
): { turns: RoomTurnRunner; connect(service: RoomService): HarnessRecord } {
  let slots: RoomSlotSeat | undefined;
  const own = createHarnessRecord(db, { roomSlots: () => slots, ...(remote ? { remote } : {}) });
  return {
    turns: overThePort(runner, own.computer),
    connect(service) {
      slots = service.connectTurnLine(own.record.line).slots;
      own.record.rebuildRoomSlots();
      own.record.worker.start();
      return own;
    },
  };
}

/**
 * An agent computer and its home, for what the computer reports: its real
 * outbox and sender over its own database, and the home's real receiver, run
 * record and record writers over another. The link between them is a function
 * call the test opens and closes.
 */
import { expect, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { setRecordSinkSlot } from '../../../services/core/record-producer/record-producer.js';
import {
  keepRecords,
  type RecordKeeper,
} from '../../../services/core/session-relay/wire-clients/outbox/kept-until-taken.js';
import {
  OutboxSender,
  type OutboxCall,
} from '../../../services/core/session-relay/wire-clients/outbox/outbox-sender.js';
import { outboxReports } from '../../../services/core/session-relay/wire-clients/outbox/outbox-sink.js';
import { ComputerOutbox } from '../../../services/core/session-relay/wire-clients/outbox/outbox-store.js';
import { createRecordWriters } from '../../../services/runs/records/index.js';
import { remoteFactsOver } from '../../../services/runs/remote-runs/__tests__/remote-fact-fakes.js';
import { createRunBackgroundWork } from '../../../services/runs/run-background-work.js';
import { RunStore } from '../../../services/runs/run-store.js';
import { createTurnUsageStore } from '../../../services/runs/turn-usage/turn-usage-store.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { createWireReceiver } from '../../../services/runs/wire-receipts/wire-receiver.js';

export const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
export const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
export const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';

/** The two computers, and the link between them. */
export class ComputerAndHome {
  /** The home's database and run record. */
  readonly db: Db = createTestDb();
  readonly store = new RunStore(this.db, { epoch: '01BOOTEPOCH000000000000000' });
  /** Whether the computer's disk takes a record now. */
  diskTakes = true;
  outbox!: ComputerOutbox;
  keeper!: RecordKeeper;
  private sender!: OutboxSender;

  constructor(readonly computerDb: Db = createTestDb()) {
    this.bootComputer(BOOT);
  }

  /** The computer's outbox and its sender, as a boot opens them over what is on disk. */
  bootComputer(boot: string): void {
    this.outbox = new ComputerOutbox(this.computerDb, () => boot);
    this.sender = new OutboxSender(this.outbox, 10);
    const sink = outboxReports(this.outbox);
    this.keeper = keepRecords({
      write: (record) => {
        if (!this.diskTakes) throw new Error('disk is full');
        sink.record(record);
      },
      inTransaction: () => this.computerDb.$client.inTransaction,
      warn: () => undefined,
    });
    setRecordSinkSlot({ record: (record) => this.keeper.record(record) });
  }

  /** The home comes back, and takes everything the outbox holds. */
  async homeIsHere(): Promise<void> {
    const { db, store } = this;
    const receiver = createWireReceiver({
      db,
      store,
      writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
      facts: remoteFactsOver(store),
      usage: createTurnUsageStore(db, store),
    });
    const call: OutboxCall = async (report) => {
      try {
        receiver.receive(report, { hostId: HOST });
      } catch {
        return { ok: false, error: { code: 'busy', message: 'Try again.' } as never };
      }
      return { ok: true, body: { ok: true } };
    };
    this.sender.attach(call);
    this.sender.kick();
    await vi.waitFor(() => expect(this.outbox.heads()).toEqual([]));
  }

  /** The home goes away. */
  homeIsAway(): void {
    this.sender.detach();
  }

  /** A run of a chat on the computer, by the home's own row. */
  run(
    chatKey: string,
    { runtime = 'claude-code', agentId = AGENT, openedBy = 'caller' as 'caller' | 'runtime' } = {}
  ): string {
    const run = this.store.create({ chatKey, status: 'queued', openedBy, origin: null });
    this.db
      .update(turnRuns)
      .set({ status: 'running', agentId, runtime, ownerEpoch: remoteRunOwner(HOST, BOOT) })
      .where(eq(turnRuns.id, run.id))
      .run();
    return run.id;
  }
}

/**
 * An agent computer and its home, for what the computer reports: its real
 * outbox and sender over its own database, and the home's real receiver, run
 * record and record writers over another. The link between them is a function
 * call the test opens and closes.
 */
import { expect, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { renameRecord } from '@dorkos/shared/computer-records';
import { WIRE_REPORT_SOON } from '@dorkos/shared/wire/records';
import { saysAskAgainSoon } from '../../../services/core/hub-relay/records-receiver/index.js';
import { setRecordSinkSlot } from '../../../services/core/record-producer/record-producer.js';
import {
  keepRecords,
  type RecordKeeper,
} from '../../../services/core/session-relay/wire-clients/outbox/kept-until-taken.js';
import type { HeldTurn } from '../../../services/core/session-relay/wire-clients/held-turns.js';
import { LocalMarks } from '../../../services/core/session-relay/wire-clients/local-marks.js';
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
import type { UnreadMarkPorts } from '../../../services/runs/wire-receipts/unread-marks.js';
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
  /** What the computer holds of its marks and renames; none of its runs outlives a boot. */
  marks!: LocalMarks;
  /** The same, as the computer's producers reach it across boots. */
  readonly heldHere: Pick<LocalMarks, 'renamed' | 'renameOwed'> = {
    renamed: (from, to) => this.marks.renamed(from, to),
    renameOwed: (chat) => this.marks.renameOwed(chat),
  };
  /** The turns taken on the computer and not over. */
  readonly taken: HeldTurn[] = [];
  /** The ids the computer keeps under another: each older id, and the chat's newest. */
  readonly newestIds = new Map<string, string>();
  /** The chat each run of this boot ran in, by the id it is kept under. */
  readonly ranIn = new Map<string, string>();
  /** Whether the home's answers are lost on their way: the computer then sends again. */
  losesAnswers = false;
  /** What happens once the home took a report, before its answer arrives. */
  onAnswer: (() => void) | undefined;
  private sender!: OutboxSender;
  /** What marks a chat of the computer's when a report is not written. */
  unreadMarks: UnreadMarkPorts | undefined;

  constructor(readonly computerDb: Db = createTestDb()) {
    this.bootComputer(BOOT);
  }

  /** The computer's outbox and its sender, as a boot opens them over what is on disk. */
  bootComputer(boot: string): void {
    this.outbox = new ComputerOutbox(this.computerDb, () => boot);
    this.sender = new OutboxSender(this.outbox, 10, (entry) => this.marks.answered(entry));
    this.marks = new LocalMarks({
      outbox: this.outbox,
      turns: { chatRanIn: (run) => this.ranIn.get(run), all: () => this.taken },
      live: { raiseChat: () => undefined },
      chatKeyOf: (chat) => this.newestIds.get(chat) ?? chat,
      sendRename: (rename) => this.keeper.record(renameRecord(rename, Date.now())),
      chatMarked: () => undefined,
    });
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
    this.connect();
    await vi.waitFor(() => expect(this.outbox.heads()).toEqual([]));
  }

  /**
   * The home comes back, and is sent what the outbox holds.
   *
   * @param change - What the link does to a report on its way.
   */
  connect(change: (report: Parameters<OutboxCall>[0]) => unknown = (report) => report): void {
    const { db, store } = this;
    const receiver = createWireReceiver({
      db,
      store,
      writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
      facts: remoteFactsOver(store),
      usage: createTurnUsageStore(db, store),
      marks: this.unreadMarks,
    });
    const call: OutboxCall = async (report) => {
      try {
        receiver.receive(change(report) as typeof report, { hostId: HOST });
      } catch (error) {
        const code = saysAskAgainSoon(error) ? WIRE_REPORT_SOON : 'busy';
        return { ok: false, error: { code, message: 'Try again.' } as never };
      }
      this.onAnswer?.();
      if (this.losesAnswers) {
        return { ok: false, error: { code: 'offline', message: 'Gone.' } as never };
      }
      return { ok: true, body: { ok: true } };
    };
    this.sender.attach(call);
    this.sender.kick();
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

  /** Outside words are read in a turn of a chat on the computer. */
  readsOutsideWords(chat: string): void {
    const runId = this.run(chat);
    this.ranIn.set(runId, this.newestIds.get(chat) ?? chat);
    const record = {
      kind: 'mark_raised',
      actor: { kind: 'runtime', runtime: 'test-mode' },
      at: Date.now(),
      runId,
      raised: { mark: 'outsider', source: { kind: 'web' } },
    } as never;
    this.keeper.record(record);
    this.marks.saved(record);
  }
}

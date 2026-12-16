/**
 * A facts sink for tests that keeps the records turn code reports, in place
 * of the run record's writers, or writes them through the real writers.
 *
 * @module services/session/turn-port/__tests__/record-capture
 */
import type {
  ComputerRecord,
  ComputerRecordKind,
  ComputerRecordOf,
} from '@dorkos/shared/computer-records';
import { createTestDb } from '@dorkos/test-utils/db';
import { createRunBackgroundWork } from '../../../runs/run-background-work.js';
import { RunStore } from '../../../runs/run-store.js';
import { mintLocalRecordFrom } from '../../../runs/records/from.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
  type RecordWriters,
} from '../../../runs/records/index.js';
import { setTurnFactsSink, type TurnFactsSink } from '../facts.js';

/** One reported `activity` record. */
export type ReportedActivity = ComputerRecordOf<'activity'>;

/**
 * Keep every record of the given kinds reported from now on.
 *
 * @param into - Where each record goes.
 * @param kinds - The kinds to keep; the sink takes only these.
 */
export function captureRecords(into: ComputerRecord[], kinds: readonly ComputerRecordKind[]): void {
  setTurnFactsSink({
    report: () => undefined,
    dispatcher: {} as TurnFactsSink['dispatcher'],
    record: (record) => {
      if (kinds.includes(record.kind)) into.push(record);
    },
    takes: (kind) => kinds.includes(kind),
  });
}

/**
 * Keep every `activity` record reported from now on.
 *
 * @param into - Where each record goes.
 */
export function captureActivityRecords(into: ReportedActivity[]): void {
  captureRecords(into as ComputerRecord[], ['activity']);
}

/**
 * Write every record reported from now on through the run record's real
 * writers, on a fresh store, with the given ports, as the boot does.
 *
 * @param ports - The space services the writers hand on to.
 */
export function writeRecordsThrough(ports: RecordPorts): void {
  const db = createTestDb();
  const store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000' });
  setRecordPorts(ports);
  sendRecordsTo(createRecordWriters({ work: createRunBackgroundWork(db, store), store }));
}

/**
 * Send every record reported from now on to these writers, from this Mac's
 * own sink, as the run record's sink does.
 *
 * @param writers - The writers.
 */
export function sendRecordsTo(writers: RecordWriters): void {
  setTurnFactsSink({
    report: () => undefined,
    dispatcher: {} as TurnFactsSink['dispatcher'],
    record: (record) => void writers.write(record, mintLocalRecordFrom()),
    takes: (kind) => writers.takes(kind),
  });
}

/** Stop keeping records. */
export function stopCapturingRecords(): void {
  setTurnFactsSink(undefined);
}

/** Stop writing records, and forget the writers' ports. */
export function stopWritingRecords(): void {
  setTurnFactsSink(undefined);
  resetRecordPorts();
}

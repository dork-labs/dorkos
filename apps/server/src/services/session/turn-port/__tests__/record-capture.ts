/**
 * A facts sink for tests that keeps the `activity` records turn code
 * reports, in place of the run record's writers.
 *
 * @module services/session/turn-port/__tests__/record-capture
 */
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { setTurnFactsSink, type TurnFactsSink } from '../facts.js';

/** One reported `activity` record. */
export type ReportedActivity = ComputerRecordOf<'activity'>;

/**
 * Keep every `activity` record reported from now on.
 *
 * @param into - Where each record goes.
 */
export function captureActivityRecords(into: ReportedActivity[]): void {
  setTurnFactsSink({
    report: () => undefined,
    dispatcher: {} as TurnFactsSink['dispatcher'],
    record: (record) => {
      if (record.kind === 'activity') into.push(record);
    },
    takes: (kind) => kind === 'activity',
  });
}

/** Stop keeping records. */
export function stopCapturingRecords(): void {
  setTurnFactsSink(undefined);
}

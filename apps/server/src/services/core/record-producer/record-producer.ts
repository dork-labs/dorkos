/**
 * How turn code reports a computer record (spec `computer-side-starts-alone`
 * §5.5, step C13): the one list of record producers, each with the kinds it
 * reports, and the slot the facts sink fills. A leaf port (listed in `PORTS`,
 * `eslint-rules/import-boundary.js`): every runtime that reports a record
 * imports it, and it imports no domain, only types from `packages/shared`.
 *
 * `session/turn-port/facts.ts` fills the slot when the run record registers
 * its sink, and its boot check (`requireRecordSink`) reads this list.
 *
 * @module services/core/record-producer/record-producer
 */
import type { ComputerRecord, ComputerRecordKind } from '@dorkos/shared/computer-records';

/** What a reported record goes to: the facts sink's record half. */
export interface RecordSinkSlot {
  /**
   * One record a computer reports.
   *
   * @param record - What the computer reports.
   */
  record?(record: ComputerRecord): void;
}

let slot: RecordSinkSlot | undefined;

/** The turn code that reports records, by name, with the kinds each reports, declared as each module loads. */
const recordProducers = new Map<string, Set<ComputerRecordKind>>();

/** A record was reported with no sink that takes records: never dropped silently. */
export class RecordSinkMissingError extends Error {
  /**
   * Name the producer and the kind.
   *
   * @param producer - The producer that reported it.
   * @param kind - The record's kind.
   */
  constructor(
    readonly producer: string,
    readonly kind: ComputerRecordKind
  ) {
    super(`No facts sink takes records; ${producer} reported ${kind}.`);
    this.name = 'RecordSinkMissingError';
  }
}

/**
 * Put the facts sink in the slot, or clear it. Called only by `setTurnFactsSink`.
 *
 * @param next - The sink, or `undefined`.
 */
export function setRecordSinkSlot(next: RecordSinkSlot | undefined): void {
  slot = next;
}

/** Every declared producer, by name, with the kinds it reports. */
export function declaredRecordProducers(): ReadonlyMap<string, ReadonlySet<ComputerRecordKind>> {
  return recordProducers;
}

/**
 * Declare a record producer, and get the one way it reports (security R4).
 * A record is never dropped: reporting one with no sink that takes records
 * throws. The boot makes that impossible in production, by calling
 * `requireRecordSink` once the run record is composed and before any turn
 * can start.
 *
 * @param name - The producer, as a boot failure names it.
 * @param kinds - The record kinds it reports.
 * @returns Reports one record to the sink; throws {@link RecordSinkMissingError} when no sink takes records.
 */
export function recordProducer(
  name: string,
  kinds: readonly ComputerRecordKind[]
): (record: ComputerRecord) => void {
  const declared = recordProducers.get(name) ?? new Set<ComputerRecordKind>();
  for (const kind of kinds) declared.add(kind);
  recordProducers.set(name, declared);
  return (record) => {
    if (!slot?.record) throw new RecordSinkMissingError(name, record.kind);
    slot.record(record);
  };
}

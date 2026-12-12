/**
 * How turn code reports a computer record (spec `computer-side-starts-alone`
 * §5.5, step C13): the one list of record producers, each with the kinds it
 * reports, and the slot the facts sink fills. A leaf port (listed in `PORTS`,
 * `eslint-rules/import-boundary.js`): every runtime that reports a record
 * imports it, and it imports no domain, only types from `packages/shared`.
 *
 * `session/turn-port/facts.ts` fills the slot when the run record registers
 * its sink, and its boot check (`requireRecordSink`) reads this list. A notice
 * producer (step C13-3) declares itself here too ({@link noticeProducer}).
 *
 * @module services/core/record-producer/record-producer
 */
import type {
  ComputerRecord,
  ComputerRecordActor,
  ComputerRecordKind,
  ComputerRecordOf,
} from '@dorkos/shared/computer-records';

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

/** One notice, as a producer hands it over: its kind and that kind's payload. */
export type Notice = ComputerRecordOf<'notice'>['notice'];

/** Who reports a notice, and about which chat. */
export interface NoticeBy {
  /** The agent the notice is about, or the runtime acting for the computer or an agentless chat. */
  actor: ComputerRecordActor;
  /** The chat it is about, when it is about one. */
  chatId?: string;
  /** Whether it also arms the kind's escalation. */
  escalate?: boolean;
}

/** Where a notice producer says a notice could not be recorded: its own logger, handed in. */
export type NoticeWarn = (line: string, data: Record<string, unknown>) => void;

/**
 * Declare a notice producer (step C13-3) and get the function it reports
 * through. A notice carries ids, numbers, times and flags, never words; the
 * space side renders it. Recording never fails the work that raised it: a
 * report that throws goes to `warn`.
 *
 * @param name - The producer, as boot's check names it.
 * @param warn - The producer's own logger.
 * @param now - The computer's clock.
 * @returns Report one notice; never throws.
 */
export function noticeProducer(
  name: string,
  warn: NoticeWarn,
  now: () => number = Date.now
): (notice: Notice, by: NoticeBy) => void {
  const report = recordProducer(name, ['notice']);
  return (notice, by) => {
    try {
      report({
        kind: 'notice',
        actor: by.actor,
        at: now(),
        ...(by.chatId !== undefined ? { chatId: by.chatId } : {}),
        notice,
        ...(by.escalate === true ? { escalate: true } : {}),
      });
    } catch (error) {
      warn('[record-producer] a notice could not be recorded', {
        producer: name,
        kind: 'notice',
        notificationKind: notice.notificationKind,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
}

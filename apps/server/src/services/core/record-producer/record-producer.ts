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

/**
 * A record was reported with no sink that takes records: never dropped silently.
 *
 * @internal Exported for testing.
 */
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

/**
 * The actor of a record this computer's own DorkOS code reports, where no
 * runtime and no agent acted (a relay pin's upkeep, a profile's Forget). With
 * no run and no chat it is attributed to the computer, never to an agent.
 *
 * @public Staged for W14 (DOR-5292, specs/space-computer-contract): kept for the record
 *   receiver over the wire. Remove the tag when W14 uses it.
 */
export const THIS_COMPUTER: ComputerRecordActor = Object.freeze({
  kind: 'runtime',
  runtime: 'dorkos',
});

/** One audit row, as an audit producer hands it over: `recordAudit`'s input, minus who and where. */
export type AuditEntry = Omit<
  Extract<ComputerRecordOf<'tool_use'>['entry'], { via: 'audit' }>,
  'via'
>;

/**
 * Declare an audit producer (step C13-4) and get the function it reports
 * through. Each row is the computer's own `tool_use` record, with no run or
 * chat; on a Mac the space side writes it with the ambient audit scope's actor,
 * as the direct call did. Recording never fails the work that raised it: a
 * report that throws goes to `warn`.
 *
 * @param name - The producer, as boot's check names it.
 * @param warn - The producer's own logger.
 * @param now - The computer's clock.
 * @returns Report one audit row; never throws.
 */
export function auditProducer(
  name: string,
  warn: NoticeWarn,
  now: () => number = Date.now
): (entry: AuditEntry) => void {
  const report = recordProducer(name, ['tool_use']);
  return (entry) => {
    try {
      report({
        kind: 'tool_use',
        actor: THIS_COMPUTER,
        at: now(),
        entry: { via: 'audit', ...entry },
      });
    } catch (error) {
      warn('[record-producer] an audit row could not be recorded', {
        producer: name,
        kind: 'tool_use',
        action: entry.action,
        error: error instanceof Error ? error.message : String(error),
      });
    }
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

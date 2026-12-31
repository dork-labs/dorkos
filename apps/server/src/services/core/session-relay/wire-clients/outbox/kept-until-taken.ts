/**
 * Keeps a record an agent computer could not save until it can (step W20
 * S4a). It stands in front of the outbox, so it serves every producer.
 *
 * - **Kept in memory**, since the disk is what failed: if the computer stops
 *   while its disk still takes nothing, what is kept is lost, and so is the
 *   count of it. Only this computer's log says so.
 * - **In order.** What is kept goes before the next record, and before a run's
 *   `ended` ({@link RecordKeeper.flush}), since its home refuses most records
 *   about a run that is over.
 * - **One that can never be sent** (`UnsendableError`) is not kept: it is
 *   counted as lost, so its home is told there was one.
 * - **Two sorts are never kept**, and throw to their producer: one it finds
 *   again by itself, a restart included, and a required one, whose producer
 *   must not go on without it.
 *
 * @module services/core/session-relay/wire-clients/outbox/kept-until-taken
 */
import { recordCount, type ComputerRecord } from '@dorkos/shared/computer-records';
import { recordProducer, type NoticeWarn } from '../../../record-producer/record-producer.js';
import { UnsendableError } from './outbox-sink.js';

/** How long before a record that could not be saved is tried again. */
const RETRY_MS = 5_000;

/**
 * The most records kept while none can be saved; past it one is lost, and said.
 *
 * @internal Exported for testing.
 */
export const KEPT_MAX = 1_000;

/** The count of lost records is a record too, declared as this module loads so boot's check sees it (R4). */
recordProducer('lost-records', ['records_lost']);

/** The records given up since the home was last told: how many, and the first and last one's time. */
interface LostRecords {
  count: number;
  firstAt: number;
  lastAt: number;
}

/** What the keeper writes through. */
export interface RecordKeeperDeps {
  /** Save one record, now; it throws when it could not be saved. */
  write(record: ComputerRecord): void;
  /** Whether a database transaction is open: what is written in one can still be undone. */
  inTransaction(): boolean;
  /** Where a record that could not be saved is said on this computer. */
  warn: NoticeWarn;
  /** The computer's clock. */
  now?: () => number;
}

/** The records one computer keeps until they are saved. */
export interface RecordKeeper {
  /**
   * Save one record, after those kept before it, or keep it as it was built.
   *
   * @param record - What the computer reports.
   * @throws When it could not be saved and is not one that is kept.
   */
  record(record: ComputerRecord): void;
  /** Count one more thing its home will never hear of, made now. */
  lost(): void;
  /**
   * Save everything kept, now.
   *
   * @throws When something still cannot be saved, or while a transaction is open and could undo it.
   */
  flush(): void;
  /** Try once more as the computer stops, and say what is lost with it. */
  close(): void;
}

/** Whether a record's producer must not go on without it. */
function isRequired(record: ComputerRecord): boolean {
  return (
    (record.kind === 'mark_raised' || record.kind === 'chat_rekeyed') && record.required === true
  );
}

/** Whether a record's producer deals with a failed save itself, so keeping it would write it twice. */
function throwsToItsProducer(record: ComputerRecord): boolean {
  // The next look at the folder, or the next launch, finds it again.
  return (
    record.kind === 'own_folder_changed' ||
    record.kind === 'package_hooks' ||
    record.kind === 'full_load' ||
    isRequired(record)
  );
}

/**
 * Open the keeper. What it keeps is also tried every {@link RETRY_MS}. Records
 * given up are counted, and the count goes home as one record once records can
 * be saved again, so the loss shows there and not only in this computer's log.
 *
 * @param deps - See {@link RecordKeeperDeps}.
 */
export function keepRecords(deps: RecordKeeperDeps): RecordKeeper {
  const { write, inTransaction, warn, now = Date.now } = deps;
  const kept: ComputerRecord[] = [];
  let lost: LostRecords | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const countLost = (madeAt: number) => {
    // A record that did not parse may have no time a record can carry.
    const at = Number.isInteger(madeAt) && madeAt >= 0 ? Math.min(madeAt, now()) : now();
    lost = {
      count: (lost?.count ?? 0) + 1,
      firstAt: Math.min(lost?.firstAt ?? at, at),
      lastAt: Math.max(lost?.lastAt ?? at, at),
    };
  };

  /** Save one record; one that can never be sent is counted instead, unless its producer needs it. */
  const writeOrCount = (record: ComputerRecord) => {
    try {
      write(record);
    } catch (error) {
      if (!(error instanceof UnsendableError) || isRequired(record)) throw error;
      countLost(record.at);
      if (!closed) tryLater();
    }
  };

  const flush = () => {
    if (kept.length === 0 && lost === undefined) return;
    // Forgotten here once written, so never written where a rollback could still undo it.
    if (inTransaction()) throw new Error('Kept records wait for the open transaction');
    while (kept.length > 0) {
      writeOrCount(kept[0]!);
      kept.shift();
    }
    if (lost === undefined) return;
    write({
      kind: 'records_lost',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: now(),
      ...lost,
      count: recordCount(lost.count),
    });
    lost = undefined;
  };

  /** Give up the oldest tool call, or the oldest record when none is kept: a mark matters more. */
  const giveUpOne = () => {
    const at = Math.max(
      kept.findIndex(({ kind }) => kind === 'tool_use'),
      0
    );
    const record = kept.splice(at, 1)[0]!;
    countLost(record.at);
    // Said here once until the home is told, not once for each.
    if (lost!.count > 1) return;
    warn('[record-producer] records are being given up: too many wait to be written', {
      kind: record.kind,
      runId: record.runId,
      at: new Date(record.at).toISOString(),
    });
  };

  const tryLater = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      try {
        flush();
      } catch {
        tryLater();
      }
    }, RETRY_MS);
    timer.unref?.();
  };

  const keep = (record: ComputerRecord, error: unknown) => {
    kept.push(record);
    // The name only: a failed query's own text lists the values it was given.
    if (kept.length === 1) {
      warn('[record-producer] a record could not be saved; it is kept and tried again', {
        kind: record.kind,
        runId: record.runId,
        error: error instanceof Error ? error.name : 'unknown error',
      });
    }
    if (kept.length > KEPT_MAX) giveUpOne();
    tryLater();
  };

  return {
    record: (record) => {
      if (closed || throwsToItsProducer(record)) return writeOrCount(record);
      try {
        flush();
        writeOrCount(record);
      } catch (error) {
        keep(record, error);
      }
    },
    lost: () => {
      countLost(now());
      if (!closed) tryLater();
    },
    flush,
    close: () => {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
      try {
        flush();
      } catch {
        warn('[record-producer] this computer stopped before its kept records could be saved', {
          count: kept.length + (lost?.count ?? 0),
        });
      }
    },
  };
}

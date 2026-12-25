/**
 * Outside text a runtime's turn read, as a `mark_raised` record on the chat's run (spec
 * `computer-side-starts-alone` §5.5, C23b part 3): the space marks the turn, taking its agent from
 * the run, and adds the mark to the rules object the turn's gates read.
 *
 * A mark that could not be placed throws, so its caller keeps the text from the turn. A run that has
 * ended still takes one, since its background work may read after the stream is over.
 *
 * @module services/runtimes/shared/policy/mark-report
 */
import {
  ComputerRecordSchema,
  type ComputerRecordOf,
  type ReadMarkSource,
} from '@dorkos/shared/computer-records';
import { logger } from '../../../../lib/logger.js';
import {
  recordProducer,
  runRecordProducer,
} from '../../../core/record-producer/record-producer.js';

/** The producer, declared as this module loads so boot's check sees it (R4). */
const OUTSIDE_READS = 'outside-reads';
recordProducer(OUTSIDE_READS, ['mark_raised']);

const report = runRecordProducer(
  OUTSIDE_READS,
  ['mark_raised'],
  (line, data) => logger.warn(line, data),
  undefined,
  { ended: true }
);

/** A read's turn could not be marked for it, so what it reads must not reach the turn. */
export class UnmarkedReadError extends Error {
  /** The one line it says; it names nothing that was read. */
  constructor() {
    super('This turn could not be marked as one that read outside text.');
    this.name = 'UnmarkedReadError';
  }
}

type Raised = ComputerRecordOf<'mark_raised'>['raised'];

/** Report one mark on a chat's run, or throw when it was not placed. */
function raise(chatId: string, raised: Raised): void {
  // The chat is the run's own, from the space's record, whatever id the runtime calls it by.
  const placed = report(chatId, ({ runId, actor, at }) => {
    const record = {
      kind: 'mark_raised' as const,
      actor,
      at,
      runId,
      raised,
      required: true as const,
    };
    // A source the record cannot carry (a name past its bound) is one nobody can name: it marks.
    if (raised.mark !== 'outsider' || ComputerRecordSchema.safeParse(record).success) return record;
    return { ...record, raised: { mark: 'outsider', source: { kind: 'unknown' } } };
  });
  if (!placed) throw new UnmarkedReadError();
}

/**
 * Mark a chat's turn for something its runtime is about to read.
 *
 * @param chatId - The chat, by any id it answers to.
 * @param source - What the read reads.
 * @param callId - The tool call, when its end will be reported ({@link reportReadEnded}).
 * @throws When the mark was not placed.
 */
export function reportOutsideRead(chatId: string, source: ReadMarkSource, callId?: string): void {
  raise(chatId, {
    mark: 'outsider',
    source: source as Extract<Raised, { mark: 'outsider' }>['source'],
    ...(callId ? { callId } : {}),
  });
}

/**
 * Mark a cleared chat's turn with its launcher's sources: it reads a file that changed since.
 *
 * @param chatId - The chat, by any id it answers to.
 * @throws When the mark was not placed.
 */
export function reportClearedRead(chatId: string): void {
  raise(chatId, { mark: 'cleared_read' });
}

/**
 * Say a call that read a room's file is over, so the space checks the file again.
 *
 * @param chatId - The chat, by any id it answers to.
 * @param callId - The tool call.
 * @throws When it could not be said.
 */
export function reportReadEnded(chatId: string, callId: string): void {
  raise(chatId, { mark: 'read_ended', callId });
}

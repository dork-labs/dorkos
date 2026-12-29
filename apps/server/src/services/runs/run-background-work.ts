/**
 * The background work each run registered (spec `computer-side-starts-alone`
 * §5.1 condition 1 and §5.5, step C10-3b).
 *
 * A `background_work_registered` record is a claim (security K3). It is
 * written only when, in one transaction:
 *
 * - it parses: every string bounded, the item's id within its set (an id that
 *   does not fit registers nothing);
 * - its run is live and past starting (`started` or `running`);
 * - its actor is the run's: the run's agent, or the runtime the run runs on;
 * - the run has not registered that item before (the primary key: once per
 *   item, never overwritten).
 *
 * Anything else is refused with a log line naming only the run and why. In
 * C10 the rows are only written: every call from background work is refused
 * (security M2), and C11 reads them.
 *
 * Only this file reads or writes `run_background_work`.
 *
 * @module services/runs/run-background-work
 */
import { and, desc, eq, isNull, runBackgroundWork, type Db } from '@dorkos/db';
import {
  ComputerRecordSchema,
  type ComputerRecord,
  type ComputerRecordOf,
} from '@dorkos/shared/computer-records';
import { logger } from '../../lib/logger.js';
import { isUniqueViolation, type RunStore } from './run-store.js';

/** One item a run registered. */
type RegisteredWork = typeof runBackgroundWork.$inferSelect;

/** Registers a run's background work, and reads it back. */
export interface RunBackgroundWork {
  /**
   * Register one item, when the record holds.
   *
   * @param record - What the computer reported.
   * @returns Whether it registered.
   */
  register(record: ComputerRecord): boolean;
  /**
   * The item a run registered under an id, or `undefined`.
   *
   * @param runId - The run.
   * @param backgroundWorkId - The runtime's id for the item.
   */
  registered(runId: string, backgroundWorkId: string): RegisteredWork | undefined;
  /**
   * The runs that registered an item under an id, newest first: what a task
   * stop finds the item's run by (W9 part 2).
   *
   * @param backgroundWorkId - The runtime's id for the item.
   */
  runsOf(backgroundWorkId: string): string[];
  /**
   * Every item a run registered, oldest first, stopped ones included: what
   * the cap on items and the marks of a chat's past work count.
   *
   * @param runId - The run.
   */
  itemsOf(runId: string): string[];
  /**
   * The items of a run nobody stopped, oldest first: what its background copy
   * names when its turn ends on another computer (W17).
   *
   * @param runId - The run.
   */
  unstoppedOf(runId: string): string[];
  /**
   * Keep that an item was stopped, so a home that restarts still knows (W18).
   * The first stop's time stays; an item the run never registered changes nothing.
   *
   * @param runId - The run.
   * @param backgroundWorkId - The runtime's id for the item.
   */
  stopped(runId: string, backgroundWorkId: string): void;
}

/**
 * Open the background work register over the machine store.
 *
 * @param db - The machine store.
 * @param store - The run record, for the run and its transaction.
 */
export function createRunBackgroundWork(db: Db, store: RunStore): RunBackgroundWork {
  /** Why a parsed record may not register, or `undefined` when it may. */
  function refusal(record: ComputerRecordOf<'background_work_registered'>): string | undefined {
    const run = store.get(record.runId);
    if (!run) return 'no such run';
    if (run.status !== 'started' && run.status !== 'running') return 'a run that is not live';
    const actor = record.actor;
    const own =
      actor.kind === 'agent' ? actor.agentId === run.agentId : actor.runtime === run.runtime;
    return own ? undefined : 'an actor that is not the run’s';
  }

  return {
    register(raw) {
      const parsed = ComputerRecordSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn('[runs] a background work record was refused', {
          runId: typeof raw?.runId === 'string' ? raw.runId.slice(0, 64) : undefined,
          why: 'a record that does not parse',
        });
        return false;
      }
      const record = parsed.data;
      if (record.kind !== 'background_work_registered') return false;
      return store.transaction(() => {
        const why = refusal(record);
        if (why !== undefined) {
          logger.warn('[runs] a background work record was refused', { runId: record.runId, why });
          return false;
        }
        try {
          db.insert(runBackgroundWork)
            .values({
              runId: record.runId,
              backgroundWorkId: record.backgroundWorkId,
              workKind: record.workKind,
              label: record.label,
              startedAt: record.startedAt,
              subagentSessionId: record.subagentSessionId ?? null,
              toolUseId: record.toolUseId ?? null,
              registeredAt: store.stamp(),
            })
            .run();
          return true;
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          return false;
        }
      });
    },
    registered(runId, backgroundWorkId) {
      return db
        .select()
        .from(runBackgroundWork)
        .where(
          and(
            eq(runBackgroundWork.runId, runId),
            eq(runBackgroundWork.backgroundWorkId, backgroundWorkId)
          )
        )
        .get();
    },
    itemsOf(runId) {
      return db
        .select({ id: runBackgroundWork.backgroundWorkId })
        .from(runBackgroundWork)
        .where(eq(runBackgroundWork.runId, runId))
        .orderBy(runBackgroundWork.registeredAt)
        .all()
        .map((row) => row.id);
    },
    unstoppedOf(runId) {
      return db
        .select({ id: runBackgroundWork.backgroundWorkId })
        .from(runBackgroundWork)
        .where(and(eq(runBackgroundWork.runId, runId), isNull(runBackgroundWork.stoppedAt)))
        .orderBy(runBackgroundWork.registeredAt)
        .all()
        .map((row) => row.id);
    },
    stopped(runId, backgroundWorkId) {
      db.update(runBackgroundWork)
        .set({ stoppedAt: store.stamp() })
        .where(
          and(
            eq(runBackgroundWork.runId, runId),
            eq(runBackgroundWork.backgroundWorkId, backgroundWorkId),
            isNull(runBackgroundWork.stoppedAt)
          )
        )
        .run();
    },
    runsOf(backgroundWorkId) {
      return db
        .select({ runId: runBackgroundWork.runId })
        .from(runBackgroundWork)
        .where(eq(runBackgroundWork.backgroundWorkId, backgroundWorkId))
        .orderBy(desc(runBackgroundWork.registeredAt))
        .all()
        .map((row) => row.runId);
    },
  };
}

/**
 * The run of a chat that registered a background item, the newest when more
 * than one did: what a task stop sends its stop to (W9 part 2). `undefined`
 * when no run of that chat registered it.
 *
 * @param db - The machine store.
 * @param store - The run record.
 * @param chatKeyOf - The chat's key, from any id it answers to.
 */
export function workRunOfChat(
  db: Db,
  store: RunStore,
  chatKeyOf: (chatId: string) => string
): (chatId: string, backgroundWorkId: string) => string | undefined {
  const work = createRunBackgroundWork(db, store);
  return (chatId, backgroundWorkId) => {
    const chatKey = chatKeyOf(chatId);
    return work.runsOf(backgroundWorkId).find((runId) => store.get(runId)?.sessionId === chatKey);
  };
}

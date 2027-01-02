/** Durable history and ownership reads for scheduled conversations. */
import {
  and,
  desc,
  eq,
  isNotNull,
  isNull,
  pulseRuns,
  roomSessions,
  sessionBirthAllocations,
  sessionMetadata,
  sessionNativeBindings,
  sql,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import { strictestTrustModeId } from '@dorkos/shared/permission-semantics';
import type { StartingMode } from '../../core/runtime-seam/run-birth-source.js';
import type { TaskRunBirthWriteContext } from '../../core/runtime-seam/session-birth-write.js';
import { capabilitiesForTaskRuntime } from '../scheduled-run-power.js';

type BirthTrigger = 'scheduled' | 'manual';

function taskBirthIsCurrent(
  tx: DbTransaction,
  context: TaskRunBirthWriteContext,
  trigger: BirthTrigger
): boolean {
  const run = tx.select().from(pulseRuns).where(eq(pulseRuns.id, context.runId)).get();
  return (
    run?.scheduleId === context.scheduleId &&
    run.sessionId === context.sessionId &&
    run.status === 'running' &&
    run.finishedAt === null &&
    run.trigger === trigger &&
    run.resolvedRuntime === context.runtime
  );
}

/**
 * The mode set on the chat a schedule started over from, for its new one: the
 * same runtime runs both, so the new chat starts exactly as strict. One that
 * runtime no longer declares becomes the strictest it does. A chat that can't
 * be read throws, and no run starts.
 */
function modeOf(tx: DbTransaction, leftChat: string, runtime: string): StartingMode {
  const row = tx
    .select({
      mode: sessionMetadata.permissionMode,
      byPerson: sessionMetadata.permissionModeByPerson,
    })
    .from(sessionMetadata)
    .where(eq(sessionMetadata.sessionId, leftChat))
    .get();
  if (!row) throw new Error('The chat this schedule goes on from can’t be read.');
  if (row.mode === null) return {};
  const values = capabilitiesForTaskRuntime(runtime)?.permissionModes.values ?? [];
  if (values.some(({ id }) => id === row.mode))
    return { permissionMode: row.mode, permissionModeByPerson: row.byPerson };
  return {
    permissionMode: strictestTrustModeId({ values }) ?? row.mode,
    permissionModeByPerson: true,
  };
}

/** Authoritative ownership, read together from one session metadata row. */
export interface RunSessionBinding {
  runtime: string | null;
  agentPath: string | null;
}

/** What a schedule's runs need to know of the other computers agents run on. */
export interface RunsElsewhere {
  /**
   * The id of the other computer an agent runs on now, or `null` for this one.
   * A throw means nobody knows, and no run starts.
   */
  computerOf(agentId: string): string | null;
  /**
   * Save what started a chat and its agent, never a runtime, which its first
   * turn on that computer binds.
   */
  recordChat(
    db: Db,
    sessionId: string,
    agentPath: string | undefined,
    birth: TaskRunBirthWriteContext | undefined
  ): void;
}

/** The run and session tables behind sticky-session decisions. */
export class RunSessionStore {
  constructor(private readonly db: Db) {}

  /** Where agents run now. Startup sets it; until then every agent runs here. */
  elsewhere: RunsElsewhere = {
    computerOf: () => null,
    recordChat: () => {
      throw new Error('Nothing records a chat on another computer yet.');
    },
  };

  /**
   * Record a fresh chat whose first turn runs on another computer.
   *
   * @param sessionId - The chat.
   * @param agentPath - The run's verified agent; absent for a run its changed file capped.
   * @param birth - The run's reservation, when it made one.
   */
  recordElsewhere(sessionId: string, agentPath?: string, birth?: TaskRunBirthWriteContext): void {
    this.elsewhere.recordChat(this.db, sessionId, agentPath, birth);
  }

  /**
   * A reservation whose chat starts with the mode of the one the schedule left.
   *
   * @param birth - The reservation.
   * @param leftChat - The chat it left.
   */
  startingAs(birth: TaskRunBirthWriteContext, leftChat: string): TaskRunBirthWriteContext {
    return { ...birth, startingMode: (tx) => modeOf(tx, leftChat, birth.runtime) };
  }

  /**
   * Give a new chat no reservation made the mode of the one the schedule left.
   *
   * @param sessionId - The new chat, already recorded.
   * @param leftChat - The chat it left.
   * @param runtime - The runtime both run on.
   */
  keepMode(sessionId: string, leftChat: string, runtime: string): void {
    this.db.transaction((tx) => {
      const mode = modeOf(tx, leftChat, runtime);
      if (!mode.permissionMode) return;
      const kept = tx
        .update(sessionMetadata)
        .set(mode)
        .where(eq(sessionMetadata.sessionId, sessionId))
        .run();
      if (kept.changes !== 1) throw new Error('The new chat’s mode could not be saved.');
    });
  }

  /** Publish the run's first chat and its reservation as one write before binding. */
  reserveFreshSession(
    runId: string,
    scheduleId: string,
    runtime: string,
    sessionId: string,
    trigger: BirthTrigger = 'scheduled'
  ): TaskRunBirthWriteContext {
    return this.db.transaction(
      (tx): TaskRunBirthWriteContext => {
        if (
          tx.select().from(pulseRuns).where(eq(pulseRuns.sessionId, sessionId)).get() ||
          tx.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get() ||
          tx
            .select()
            .from(sessionNativeBindings)
            .where(eq(sessionNativeBindings.sessionId, sessionId))
            .get() ||
          tx.select().from(roomSessions).where(eq(roomSessions.sessionId, sessionId)).get()
        )
          throw new Error('This task chat already exists.');
        const reserved = tx
          .update(pulseRuns)
          .set({ sessionId })
          .where(
            and(
              eq(pulseRuns.id, runId),
              eq(pulseRuns.scheduleId, scheduleId),
              eq(pulseRuns.resolvedRuntime, runtime),
              eq(pulseRuns.trigger, trigger),
              eq(pulseRuns.status, 'running'),
              isNull(pulseRuns.finishedAt),
              isNull(pulseRuns.sessionId)
            )
          )
          .run();
        if (reserved.changes !== 1) throw new Error('This task run cannot reserve a new chat.');
        const allocationCreatedAt = new Date().toISOString();
        tx.insert(sessionBirthAllocations)
          .values({
            sessionId,
            version: 1,
            createdAt: allocationCreatedAt,
            sourceKind: 'internal',
            internalSource: { kind: 'task-run', runId, mintedSessionId: sessionId },
          })
          .run();
        return {
          kind: 'task-run',
          runId,
          scheduleId,
          sessionId,
          runtime,
          allocationCreatedAt,
          sourceIsCurrent: (binding, context) => taskBirthIsCurrent(binding, context, trigger),
        };
      },
      { behavior: 'immediate' }
    );
  }

  /** Read the id and runtime from the same most recent run. */
  latestStickyRun(taskId: string): { sessionId: string; runtime: string | null } | null {
    const row = this.db
      .select({ sessionId: pulseRuns.sessionId, runtime: pulseRuns.resolvedRuntime })
      .from(pulseRuns)
      .where(and(eq(pulseRuns.scheduleId, taskId), isNotNull(pulseRuns.sessionId)))
      // Millisecond timestamps can tie. Insertion order breaks that tie toward
      // the last run, so the next fire never resumes an older conversation.
      .orderBy(desc(pulseRuns.createdAt), sql`rowid DESC`)
      .limit(1)
      .get();
    return row?.sessionId ? { sessionId: row.sessionId, runtime: row.runtime ?? null } : null;
  }

  /** Read only recorded ownership: a working directory confers no authority. */
  getRunSessionBinding(sessionId: string): RunSessionBinding | null {
    return (
      this.db
        .select({ runtime: sessionMetadata.runtime, agentPath: sessionMetadata.agentPath })
        .from(sessionMetadata)
        .where(eq(sessionMetadata.sessionId, sessionId))
        .get() ?? null
    );
  }
}

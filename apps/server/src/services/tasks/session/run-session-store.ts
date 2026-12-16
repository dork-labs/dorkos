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
import type { TaskRunBirthWriteContext } from '../../core/runtime-seam/session-birth-write.js';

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

/** Authoritative ownership, read together from one session metadata row. */
export interface RunSessionBinding {
  runtime: string | null;
  agentPath: string | null;
}

/** The run and session tables behind sticky-session decisions. */
export class RunSessionStore {
  constructor(private readonly db: Db) {}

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

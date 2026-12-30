import type { TaskRun } from '@dorkos/shared/types';
import { createTaggedLogger, logError } from '../../../lib/logger.js';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import type { TaskRunBirthWriteContext } from '../../core/runtime-seam/session-birth-write.js';
import type { RunExecution } from '../execution/resolve-run-execution.js';
import type { TaskStore } from '../task-store.js';
import type { RunSession } from './sticky-session.js';

const logger = createTaggedLogger('Tasks');

/** The task run could not save its selected fresh chat. */
export class TaskRunSessionReservationError extends Error {
  constructor(cause: unknown) {
    super('Could not save the task chat.', { cause });
  }
}

/** Attach a turn to its task run and record a fresh chat when the run owns one. */
export async function bindRunSession(
  store: Pick<TaskStore, 'getRun' | 'runSessions' | 'updateRun'>,
  run: TaskRun,
  execution: RunExecution,
  session: RunSession,
  forAgent: string | undefined,
  onSession?: (sessionId: string, persist?: boolean) => void
): Promise<void> {
  const { sessionId, hasStarted, leftChat } = session;
  const runtime = execution.runtimeType;
  let birth: TaskRunBirthWriteContext | undefined;
  if (!hasStarted && (run.trigger === 'scheduled' || run.trigger === 'manual')) {
    try {
      birth = store.runSessions.reserveFreshSession(
        run.id,
        run.scheduleId,
        runtime,
        sessionId,
        run.trigger
      );
      if (leftChat !== undefined) birth = store.runSessions.startingAs(birth, leftChat);
    } catch (cause) {
      throw new TaskRunSessionReservationError(cause);
    }
  }
  // The fresh reservation already persisted this link. Keep the in-memory
  // turn and keep-awake indexing for every path.
  onSession?.(sessionId, birth === undefined);
  // File-capped content retains its turn identity without connected-app authority.
  const connectedAgent = store.getRun(run.id)?.cappedAt ? undefined : forAgent;
  // Its first turn elsewhere binds the runtime there; this computer's would keep the chat here.
  if (!session.elsewhere) await recordRunSession(sessionId, runtime, connectedAgent, birth);
  else if (!hasStarted) store.runSessions.recordElsewhere(sessionId, connectedAgent, birth);
  if (leftChat !== undefined) {
    // Before the run names the chat, so no later run goes on in it without its mode.
    if (!birth) store.runSessions.keepMode(sessionId, leftChat, runtime);
    store.updateRun(run.id, { startedOver: true });
  }
  // An attended run's chat must remain reachable while it waits for an answer.
  if (!birth && run.trigger !== 'scheduled') store.updateRun(run.id, { sessionId });
}

/**
 * Record a run's runtime and verified agent before either dispatch path starts.
 *
 * `agentPath` comes from the schedule's Mesh link, never its working directory.
 * File-capped runs omit it so their changed content gets no connected apps.
 * The registry's first authoritative write wins, so a sticky run cannot replace
 * a recorded owner. A failed write leaves connected apps unavailable: their
 * authority resolver still requires the exact durable runtime and agent path.
 * Legacy binding remains best-effort. A fresh reservation must finalize its
 * metadata before the turn starts.
 */
async function recordRunSession(
  sessionId: string,
  runtimeType: string,
  agentPath?: string,
  birth?: TaskRunBirthWriteContext
): Promise<void> {
  // A schedule seeds no permission mode. Its power still comes from the task
  // row through ensureSession/sendMessage, including the unattended ask rules.
  await runtimeRegistry
    .persistSessionRuntime(sessionId, runtimeType, { kind: 'schedule' }, agentPath, birth)
    .catch((err: unknown) => {
      // A typed reservation must transfer before this turn can start.
      if (birth) throw err;
      logger.warn('could not record a task session binding', logError(err));
    });
}

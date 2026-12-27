/**
 * Join schedules to the run record for one thing (DOR-4545): telling an agent,
 * or the person, that a schedule keeps being refused a tool. The tasks domain
 * decides and words it, the runs domain carries it, and neither imports the
 * other's code, so both halves are built here.
 *
 * @module startup/steps/capability-wiring/schedules/refused-schedules
 */
import type { Db } from '@dorkos/db';
import { getSessionStartedByStore } from '../../../../services/conversations/chat-origin/session-started-by-store.js';
import { runtimeRegistry } from '../../../../services/core/runtime-registry.js';
import { agentPause } from '../../../../services/mesh/pause/agent-pause.js';
import { notifyRunCompleted } from '../../../../services/notifications/emitters/run-completed.js';
import { recordAudit } from '../../../../services/record/audit/audit-trail.js';
import type { RunRecord } from '../../../../services/runs/index.js';
import {
  REFUSED_SCHEDULE_SOURCE,
  refusedScheduleNotice,
  refusedScheduleWake,
  type RefusedSchedules,
} from '../../../../services/runs/effects/refused-schedule.js';
import { RefusedScheduleTeller } from '../../../../services/tasks/notices/refused-schedule-teller.js';
import { refusedSchedules } from '../../../../services/tasks/notices/refused-schedule-turn.js';
import type { ServerRefs } from '../../../server-refs.js';

const isPaused = (agentId: string): boolean => agentPause()?.pausedAgent(agentId) !== undefined;

/**
 * What the run record's outbox asks about a refused schedule. Schedules and Mesh
 * start later in boot, so both are read at call time.
 *
 * @param db - The machine store.
 * @param refs - The server's live references.
 */
export function refusedScheduleReads(
  db: Db,
  refs: Pick<ServerRefs, 'taskStore' | 'meshCore'>
): RefusedSchedules {
  return refusedSchedules({
    db,
    store: () => refs.taskStore,
    agentHome: (agentId) => refs.meshCore?.getProjectPath(agentId),
    paused: isPaused,
    audit: (line) => void recordAudit(line),
    notify: async (run, task, onStored) =>
      // A first run of its streak: whether it is told at all was decided already.
      (await notifyRunCompleted(run, task, 1, { onStored })) ?? {},
  });
}

/**
 * Hear every refused run, inside the write that ends it. Called once schedules,
 * Mesh and the run record exist, before the scheduler starts.
 *
 * @param db - The machine store.
 * @param refs - The server's live references.
 * @param record - The run record, whose outbox carries what is told.
 */
export function wireRefusedScheduleTeller(
  db: Db,
  refs: Pick<ServerRefs, 'taskStore' | 'meshCore'>,
  record: Pick<RunRecord, 'effects'>
): void {
  const { taskStore } = refs;
  if (!taskStore) return;
  const { effects } = record;
  new RefusedScheduleTeller({
    db,
    store: taskStore,
    agentCanAct: (agentId) =>
      refs.meshCore?.getProjectPath(agentId) !== undefined && !isPaused(agentId),
    wakesSince: (agentId, since) =>
      effects.countWakesFor(`wake:${REFUSED_SCHEDULE_SOURCE}:`, agentId, since),
    startedBy: (sessionId) =>
      getSessionStartedByStore()?.get(sessionId)?.startedBySessionId ?? null,
    launchOrigin: (sessionId) => runtimeRegistry.getSessionLaunchOrigin(sessionId),
    wakeAgent: (wake, run) => {
      const starts = getSessionStartedByStore();
      // The chat counts as the run's from birth. With nowhere to say so, no chat opens.
      if (!starts) throw new Error('No store of who started a chat is wired.');
      starts.insert({
        sessionId: wake.sessionId,
        kind: 'chat',
        extensionId: null,
        startedBySessionId: run.sessionId,
        originExtensionId: null,
        reason: 'Its schedule keeps being refused a tool.',
        scheduledOrigin: 'run',
        reportBack: false,
        createdAt: new Date().toISOString(),
      });
      effects.insert(refusedScheduleWake(wake, Date.now()));
    },
    tellPerson: (ref) => void effects.insert(refusedScheduleNotice(ref, Date.now())),
  }).observe();
}

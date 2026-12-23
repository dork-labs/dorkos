/**
 * The live helpers the tasks tools reach in other domains, built where the
 * tool deps are built (`AgentToolDeps.tasksReach`, C9a). Boot code may import
 * every domain; `services/tasks/agent-tools/` does not, so it is handed these.
 *
 * Each helper is read from its module at call time, as the tools' own imports
 * were, so a test that spies on one still sees the tools call it.
 *
 * @module startup/agent-tool-reach/task-tool-reach
 */
import * as auditTrail from '../../services/record/audit/audit-trail.js';
import * as operatorTimeZone from '../../services/core/config/operator-time-zone.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import * as turnMarks from '../../services/core/turn-power/turn-marks.js';
import * as declaredReaders from '../../services/core/turn-power/declared-readers.js';
import * as untrustedFence from '../../services/core/untrusted-text/untrusted-fence.js';
import * as agentPathLookup from '../../services/mesh/agent-path-lookup.js';
import * as scheduleArmed from '../../services/notifications/emitters/schedule-armed.js';
import * as schedulePark from '../../services/notifications/emitters/schedule-park.js';
import * as standingEvents from '../../services/notifications/standing-events.js';
import type { TaskToolReach } from '../../services/tasks/agent-tools/task-tool-reach.js';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import type { ConnectorRuntimePrincipalPort } from '../../services/core/connections-lease/index.js';
import type { CapabilityDeps } from '../../services/core/capabilities/capability-definition.js';
import { recordMarkRefused } from '../../services/core/turn-power/chat-outside-words.js';
import { taskRunHoldsOutsideText } from '../records/task-run-holds.js';
import { isFullLevel } from '../../services/core/turn-power/full-autonomy.js';
import { capabilitiesForTaskRuntime } from '../../services/tasks/scheduled-run-power.js';
import { keptGateHolds, keptMarksOf } from '../../services/core/turn-power/outsider-turn.js';

/** The status-read rule applied to the current native turn, including on approval resume. */
export function scheduleHistoryTurns(
  principals: Pick<ConnectorRuntimePrincipalPort, 'resolveToolTurn'>,
  runtimes: Parameters<typeof capabilitiesForTaskRuntime>[1] = runtimeRegistry
): Pick<CapabilityDeps, 'scheduleHistoryTurn'> {
  return {
    async scheduleHistoryTurn(principal) {
      const owner = await principals.resolveToolTurn(principal);
      const modes = capabilitiesForTaskRuntime(owner.runtime, runtimes)?.permissionModes;
      const full = (mode: string | undefined) =>
        modes !== undefined && isFullLevel(levelOfMode(modes, mode));
      return () => {
        const facts = owner.read();
        // Chosen Full keeps its no-ask rule even when the effective mode narrows the result.
        if (full(facts.chosenMode)) return full(facts.effectiveMode) ? 'full' : 'status';
        // Other agents' schedules are a gate the Outside text switch never lifts (D9).
        if (!keptGateHolds(owner.sessionId, owner.agentHome)) return 'status';
        if (!(facts.neverAsks || facts.unattended)) return 'ask';
        // Refused for the mark, with nobody to ask: on the record (spec `fewer-asks` §5.3).
        const turn = { sessionId: owner.sessionId, agentPath: owner.agentHome };
        recordMarkRefused(turn, 'tasks_get_run_history', 'run-history');
        return 'refuse';
      };
    },
  };
}

/** The tasks tools' reach, over this process's live services. */
export function createTaskToolReach(): TaskToolReach {
  return {
    recordAudit: (input) => auditTrail.recordAudit(input),
    readOperatorTimeZone: () => operatorTimeZone.readOperatorTimeZone(),
    runtimeRegistry,
    // The task tools change schedules: a gate the Outside text switch never lifts (D9).
    marksOf: (...args) => keptMarksOf(...args),
    marksHold: (marks) => turnMarks.marksHold(marks),
    settleDeclaredTask: (...args) => declaredReaders.settleDeclaredTask(...args),
    fenceUntrustedBlock: (...args) => untrustedFence.fenceUntrustedBlock(...args),
    resolveAgentIdForPath: (cwd) => agentPathLookup.resolveAgentIdForPath(cwd),
    resolveAgentNameForId: (id) => agentPathLookup.resolveAgentNameForId(id),
    resolveScheduleArmedPayload: (...args) => scheduleArmed.resolveScheduleArmedPayload(...args),
    postScheduleArmed: (...args) => scheduleArmed.postScheduleArmed(...args),
    resolveScheduleParkPayload: (...args) => schedulePark.resolveScheduleParkPayload(...args),
    resolveParkedScheduleRemoved: (task) => schedulePark.resolveParkedScheduleRemoved(task),
    raiseStanding: ((...args: Parameters<typeof standingEvents.raiseStanding>) =>
      standingEvents.raiseStanding(...args)) as typeof standingEvents.raiseStanding,
    unnamedProposer: schedulePark.UNNAMED_PROPOSER,
    runHoldsOutsideText: (run) => taskRunHoldsOutsideText(run),
  };
}

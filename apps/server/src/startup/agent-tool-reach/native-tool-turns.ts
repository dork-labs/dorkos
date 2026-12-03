import type { CapabilityDeps } from '../../services/core/capabilities/capability-definition.js';
import type { ConnectorRuntimePrincipalPort } from '../../services/core/connections-lease/index.js';
import { isFullLevel } from '../../services/core/turn-power/full-autonomy.js';
import { scheduleHistoryTurns } from './task-tool-reach.js';

/** Supply the live native caller to the capabilities that need the running turn. */
export function nativeToolTurns(
  principals: ConnectorRuntimePrincipalPort
): Pick<CapabilityDeps, 'scheduleHistoryTurn' | 'spinOffTurn'> {
  return {
    ...scheduleHistoryTurns(principals),
    spinOffTurn: { resolve: principals.resolveToolTurn.bind(principals), isFullLevel },
  };
}

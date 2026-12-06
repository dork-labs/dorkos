import type { CapabilityDeps } from '../../services/core/capabilities/capability-definition.js';
import type { ConnectorRuntimePrincipalPort } from '../../services/core/connections-lease/index.js';
import { isFullLevel } from '../../services/core/turn-power/full-autonomy.js';
import type { ServerRefs } from '../server-refs.js';
import { homeSkillToolDeps } from './home-skill-tool-deps.js';
import { scheduleHistoryTurns } from './task-tool-reach.js';

/** Supply the live native caller to the capabilities that need the running turn. */
export function nativeToolTurns(
  principals: ConnectorRuntimePrincipalPort,
  refs: Pick<ServerRefs, 'marketplaceMcpDeps' | 'meshCore'>
): Pick<CapabilityDeps, 'scheduleHistoryTurn' | 'spinOffTurn' | 'homeSkillTool'> {
  const marketplace = refs.marketplaceMcpDeps;
  return {
    ...scheduleHistoryTurns(principals),
    spinOffTurn: { resolve: principals.resolveToolTurn.bind(principals), isFullLevel },
    ...(marketplace && {
      homeSkillTool: homeSkillToolDeps(principals, marketplace.dorkHome, () => refs.meshCore),
    }),
  };
}

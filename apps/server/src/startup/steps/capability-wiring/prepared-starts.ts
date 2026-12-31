/** Connect a local prepared chat to the same services as an ordinary spin-off. */
import { isDeepStrictEqual } from 'node:util';
import { ceilingBounds } from '@dorkos/shared/permission-semantics';
import { joinCeilings } from '@dorkos/shared/merged-holds';
import { markedBoundOf } from '../../../services/core/turn-power/chat-row/chat-key-limit.js';
import type { Db } from '@dorkos/db';
import { noteSpinOffLaunch } from '../../../services/core/turn-power/mark-record/start-kind.js';
import { getAgentIdentityService } from '../../../services/core/agent-identity/index.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { writeSessionSettings } from '../../../services/core/runtime-seam/save-session-settings.js';
import { serverRolePolicy } from '../../compose/role-policy.js';
import {
  PreparedStartOwner,
  type PreparedStartAgent,
} from '../../../services/conversations/chat-messages/spin-off/prepared-start-owner.js';
import { getRunRecord } from '../../../services/runs/index.js';
import {
  preparedComputer,
  recheckRegisteredSpinOff,
} from '../../agent-tool-reach/session-start.js';
import type { ServerRefs } from '../../server-refs.js';

/** Own one maintenance loop while this computer has both identity and turn services. */
export function wirePreparedStarts(
  refs: Pick<ServerRefs, 'mcpToolDeps' | 'preparedStarts' | 'capabilityRegistry'>,
  db: Db
): PreparedStartOwner | undefined {
  const runs = getRunRecord();
  const tools = refs.mcpToolDeps;
  if (
    !serverRolePolicy().isPersonalComputer ||
    !runs ||
    !tools?.meshCore ||
    !tools.coreReach ||
    !getAgentIdentityService()
  )
    return;
  if (refs.preparedStarts) return refs.preparedStarts;
  const current = (owner: PreparedStartAgent) => {
    if (
      !owner.binding ||
      !serverRolePolicy().isPersonalComputer ||
      getRunRecord() !== runs ||
      refs.mcpToolDeps?.meshCore?.getByPath(owner.path)?.id !== owner.id
    )
      return null;
    return getAgentIdentityService()?.currentBoundAgent(owner.path, owner.binding) ?? null;
  };
  const starts = new PreparedStartOwner(db, {
    boot: runs.store.epoch,
    hasRunForKey: runs.store.hasRunForKey,
    computer: preparedComputer,
    ownerIsCurrent: (owner) => current(owner) !== null,
    revalidate: async (owner, start, review) => {
      const registry = refs.capabilityRegistry;
      if (!registry) return null;
      // The token's chat may have taken a stricter turn since preparation, even if
      // it is idle now. It can only narrow the stored plan, never become its parent.
      const callerLimit = () => {
        const chat = owner.binding && getAgentIdentityService()?.chats.chatOf(owner.binding);
        // An unnamed token must still carry limits from the agent's running turns.
        return markedBoundOf(undefined, owner.path, chat);
      };
      const permissionCeiling = joinCeilings(start.permissionCeiling, callerLimit());
      const checked = await recheckRegisteredSpinOff(
        registry,
        async (agent) => current(agent),
        tools
      )(owner, { ...start, permissionCeiling }, review);
      if (!checked) return null;
      const held = checked.permissionCeiling ? ceilingBounds(checked.permissionCeiling) : [];
      return {
        ...checked,
        stillCurrent: () => {
          const limit = callerLimit();
          return (
            !limit ||
            ceilingBounds(limit).every((bound) =>
              held.some((prior) => isDeepStrictEqual(bound, prior))
            )
          );
        },
      };
    },
    hasLiveSession: (id) =>
      runtimeRegistry.listRuntimes().some((runtime) => runtime.hasSession(id)),
    writeSettings: writeSessionSettings,
    handOver: runs.handOverPrepared,
    noteSpinOffLaunch,
    readRun: (id) => runs.store.get(id),
  });
  refs.preparedStarts = starts;
  starts.startMaintenance();
  return starts;
}

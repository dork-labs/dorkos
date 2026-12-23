/** Connect a local prepared chat to the same services as an ordinary spin-off. */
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
    revalidate: (owner, start, review) => {
      const registry = refs.capabilityRegistry;
      if (!registry) return Promise.resolve(null);
      return recheckRegisteredSpinOff(registry, async (agent) => current(agent), tools)(
        owner,
        start,
        review
      );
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

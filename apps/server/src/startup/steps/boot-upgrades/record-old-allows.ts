/**
 * Startup step: one history line for the saved Allows this start set to Ask
 * (`person-set/old-allows.ts`). The change itself is made as the permission stores are opened,
 * before anything reads them; the line waits for the agents' names and the Activity service.
 *
 * @module startup/steps/boot-upgrades/record-old-allows
 */
import { logger } from '../../../lib/logger.js';
import type { ActivityService } from '../../../services/record/activity/activity-service.js';
import {
  oldAllowChanges,
  permissionActions,
  permissionAgentRefs,
  type OldAllowsAsked,
} from '../../../services/core/permissions/index.js';
import {
  recordPermissionChange,
  UPGRADE_WRITER,
} from '../../../services/core/permissions/permission-history.js';
import { actionTitleFor } from '../../describe-approval-capability.js';
import type { ServerRefs } from '../../server-refs.js';

/** What the history line says about the change. */
const OLD_ALLOWS_NOTE =
  'These asked even when set to Allowed. They stay on Ask until you choose Allowed again.';

/**
 * Record the line. Never throws: a failure is logged and the server starts as it would have.
 *
 * @param refs - The server's live references.
 * @param input.asked - What this start set to Ask; nothing asked writes nothing.
 * @param input.activity - The Activity writer.
 */
export async function recordOldAllowsOnBoot(
  refs: Pick<ServerRefs, 'meshCore' | 'capabilityRegistry'>,
  input: { asked: OldAllowsAsked; activity: Pick<ActivityService, 'emit'> }
): Promise<void> {
  try {
    const agents = new Map(
      (refs.meshCore ? permissionAgentRefs(refs.meshCore) : []).map((agent) => [agent.id, agent])
    );
    const areas = new Map(
      permissionActions(refs.capabilityRegistry).map((action) => [action.id, action.area])
    );
    const changes = oldAllowChanges(
      input.asked,
      (agentId) => {
        const agent = agents.get(agentId);
        return agent
          ? {
              kind: 'agent',
              agentId,
              agentPath: agent.projectPath,
              agentName: agent.displayName || agent.name,
            }
          : undefined;
      },
      (actionId) => areas.get(actionId) ?? 'agents'
    );
    await recordPermissionChange(input.activity, {
      changes,
      surface: 'upgrade',
      writer: UPGRADE_WRITER,
      note: OLD_ALLOWS_NOTE,
      actionTitle: (id) => actionTitleFor(refs.capabilityRegistry, id),
    });
  } catch (err) {
    logger.warn('[Permissions] the Allows set to Ask by this upgrade were not recorded', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Permissions — what this agent may do, where it differs from everyone else
 * (spec `agent-permissions`). The same rows Settings → Permissions shows, at
 * this agent's layer, plus the history of changes that touched it. "Made by you"
 * comes first, then Outside text; a note that DorkOS tools don't apply sits under
 * Outside text, which still does (spec `fewer-asks`). On your own agents, who
 * can message it directly comes first (spec `send-to-an-agent` §10.1).
 *
 * @module features/profile/ui/pages/PermissionsPage
 */
import { useCapabilitiesForRuntime } from '@/layers/entities/runtime';
import {
  OwnerMadeRow,
  PermissionHistory,
  PermissionList,
  RULES_DONT_HIDE_FOLDER_FILES,
} from '@/layers/features/permissions';
import { deriveRelationship } from '../../lib/profile-relationship';
import { SendPolicySection } from './SendPolicySection';
import type { ProfilePageContentProps } from './types';

/** One agent's permissions, and the changes that touched it. */
export function PermissionsPage({ member, roster }: ProfilePageContentProps) {
  const capabilities = useCapabilitiesForRuntime(member.agent?.runtime);
  // Default to supported while capabilities load, so a Claude agent never
  // flashes the note below.
  const supportsDorkTools = capabilities?.supportsMcp ?? true;
  const relationship = deriveRelationship(member, roster);
  const agentId = member.agent?.manifestId;
  const yours = relationship === 'managed' || relationship === 'system';

  return (
    <div className="space-y-6">
      {yours && agentId && <SendPolicySection agentId={agentId} roster={roster} />}
      <OwnerMadeRow agentId={member.id} />
      <PermissionList
        scope={{ kind: 'agent', agentId: member.id }}
        // Under Outside text, which still applies: the agent reads outside text with its own tools.
        agentNote={
          supportsDorkTools ? undefined : (
            <p className="text-muted-foreground text-sm">
              This agent can’t use DorkOS tools, so these don’t apply.
            </p>
          )
        }
      />
      <p className="text-muted-foreground text-sm">
        {RULES_DONT_HIDE_FOLDER_FILES[0]} {RULES_DONT_HIDE_FOLDER_FILES[1]}
      </p>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">History</h3>
        <PermissionHistory agentId={member.id} />
      </section>
    </div>
  );
}

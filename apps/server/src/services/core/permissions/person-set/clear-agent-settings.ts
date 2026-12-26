/**
 * Clear some of several agents' own settings in one write: what brings agents
 * along with a new default or preset, and what forgets an extension's tools.
 * Kept apart from the permission service so its file stays under the line
 * ratchet.
 *
 * @module services/core/permissions/person-set/clear-agent-settings
 */
import {
  PERMISSION_AREA_IDS,
  type PermissionAreaId,
  type PermissionChange,
} from '@dorkos/shared/permissions';

import type { PermissionServiceDeps } from '../permission-service-deps.js';
import type { PermissionAgentRef } from '../permission-service.js';
import { ownState } from '../permission-values.js';
import { applyPersonSetWrite, type PersonSetWrite } from './person-set-write.js';

/** Which agents to clear, what to clear, and how the history names it. */
export interface ClearAgentSettingsInput {
  agents: readonly PermissionAgentRef[];
  /** What goes. It only ever removes settings. */
  write: Exclude<PersonSetWrite, { kind: 'keep-stricter' }>;
  /** The target a change to one agent records. */
  target: (agent: PermissionAgentRef) => PermissionChange['target'];
  /** An action's area; one with none is cleared but not listed. */
  areaOf: (actionId: string) => PermissionAreaId | null | undefined;
}

/**
 * Read what the write removes from each agent's settings, without writing yet.
 *
 * The person-set record can hold a key the settings a reader combines do not
 * show, so an agent with nothing to change in its file still has its record
 * cleared.
 *
 * @param agents - The agents' reader and writers.
 * @param input - Which agents, and what goes.
 * @returns The changes to record, and the step that writes them.
 */
export async function clearAgentSettings(
  agents: PermissionServiceDeps['agents'],
  input: ClearAgentSettingsInput
): Promise<{ changes: PermissionChange[]; write: () => Promise<void> }> {
  const changes: PermissionChange[] = [];
  const writes: Array<() => Promise<void> | void> = [];
  for (const agent of input.agents) {
    const stored = (await agents.readPermissions(agent.projectPath)) ?? {};
    const next = applyPersonSetWrite(stored, input.write, () => {
      throw new Error('clearing settings never reads the defaults');
    });
    const target = input.target(agent);
    let moved = false;
    for (const area of Object.keys(stored.areas ?? {})) {
      const before = ownState(stored.areas, area);
      if (before === null || ownState(next?.areas, area) !== null) continue;
      moved = true;
      if (!(PERMISSION_AREA_IDS as readonly string[]).includes(area)) continue;
      const key = { kind: 'area' as const, area: area as PermissionAreaId };
      changes.push({ target, key, before, after: null });
    }
    for (const action of Object.keys(stored.actions ?? {})) {
      const before = ownState(stored.actions, action);
      if (before === null || ownState(next?.actions, action) !== null) continue;
      moved = true;
      const area = input.areaOf(action);
      if (area)
        changes.push({ target, key: { kind: 'action', action, area }, before, after: null });
    }
    if (stored.filesAndCommands && !next?.filesAndCommands) {
      moved = true;
      const before = stored.filesAndCommands;
      changes.push({ target, key: { kind: 'files' }, before, after: null });
    }
    writes.push(() =>
      moved
        ? agents.writePermissions(agent.id, next, input.write)
        : agents.saveChoice(agent.id, input.write)
    );
  }
  return {
    changes,
    write: async () => {
      for (const write of writes) await write();
    },
  };
}

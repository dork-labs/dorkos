/**
 * When one agent's permissions were last changed outside DorkOS, for its page.
 *
 * @module services/core/permissions/person-set/changed-outside
 */
import { listPermissionHistory } from '../permission-history.js';
import type { PermissionServiceDeps } from '../permission-service-deps.js';

/** How far back the agent page looks for a change made outside DorkOS. */
const OUTSIDE_HISTORY_DEPTH = 50;

/**
 * For each area of one agent, when its most recent change was made outside DorkOS, or nothing when
 * the most recent change came through DorkOS. An action's change counts for the area it belongs to.
 *
 * @param activity - The Activity log, absent in a process with none.
 * @param agentId - The agent.
 */
export async function changedOutsideAt(
  activity: PermissionServiceDeps['activity'],
  agentId: string
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!activity) return found;
  const decided = new Set<string>();
  const history = await listPermissionHistory(activity, { agentId, limit: OUTSIDE_HISTORY_DEPTH });
  for (const entry of history.entries) {
    for (const change of entry.metadata.changes) {
      if (change.target.kind !== 'agent' || change.target.agentId !== agentId) continue;
      const area =
        change.key.kind === 'area' || change.key.kind === 'action' ? change.key.area : undefined;
      if (!area || decided.has(area)) continue;
      decided.add(area);
      if (entry.metadata.attribution === 'outside') found.set(area, entry.occurredAt);
    }
  }
  return found;
}

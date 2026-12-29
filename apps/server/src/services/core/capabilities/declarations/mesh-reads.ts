/**
 * How the agent registry's doors on `/api/mesh/*` (DOR-4978) class what they return, for
 * `DORKOS_TOOL_READS` (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that
 * file so it stays under the line limit.
 *
 * @module services/core/capabilities/declarations/mesh-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** Whether an agent, or any agent listed under `key`, came from a package. */
const fromPackage =
  (key?: string): DorkosToolRead =>
  (returned) => {
    const value = key ? (returned as Record<string, unknown> | null)?.[key] : returned;
    const list = Array.isArray(value) ? value : [value];
    return list.some((entry) => (entry as { fromPackage?: unknown } | null)?.fromPackage === true);
  };

/** The registry's doors, each with what it returns. */
export const MESH_READS: Readonly<Record<string, DorkosToolRead>> = {
  // An agent a package brought marks, as `mesh_list` and `mesh_inspect` do.
  'mesh.list_agents': fromPackage('agents'),
  'mesh.get_agent': fromPackage(),
  'mesh.update_agent': fromPackage(),
  'mesh.list_reachable_agents': fromPackage('agents'),
  // The rest: ids, names, health, counts, folders and a person's changes.
  'mesh.list_agent_paths': 'local',
  'mesh.agent_health': 'local',
  'mesh.status': 'local',
  'mesh.topology': 'local',
  'mesh.list_denied': 'local',
  'mesh.register_agent': 'local',
  'mesh.remove_agent': 'local',
  'mesh.delete_agent_data': 'local',
  'mesh.deny_folder': 'local',
  'mesh.clear_denial': 'local',
  'mesh.set_access_rule': 'local',
};

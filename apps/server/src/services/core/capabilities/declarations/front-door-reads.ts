/**
 * How the network access, remote access and own tunnel capabilities class what they return, for
 * `DORKOS_TOOL_READS` (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that
 * file so it stays under the line limit.
 *
 * @module services/core/capabilities/declarations/front-door-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/**
 * Network and remote access, withdrawing and closing the second, and turning off the own tunnel
 * (DOR-4978): this computer's own settings and statuses, or `{ ok: true }`.
 */
export const FRONT_DOOR_READS: Readonly<Record<string, DorkosToolRead>> = {
  'lan-access.status': 'local',
  'remote-access.report': 'local',
  'remote-access.start_setup': 'local',
  'remote-access.select_mode': 'local',
  'remote-access.withdraw': 'local',
  'remote-access.close': 'local',
  'tunnel.close_tunnel': 'local',
};

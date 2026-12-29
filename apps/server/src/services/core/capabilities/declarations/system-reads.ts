/**
 * How the `/api/system`, network access, remote access and own tunnel capabilities class what they
 * return, for `DORKOS_TOOL_READS`
 * (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that file so it stays under
 * the line limit.
 *
 * @module services/core/capabilities/declarations/system-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** This computer's own reads and a person's switches at it (DOR-4978), each with what it returns. */
export const SYSTEM_READS: Readonly<Record<string, DorkosToolRead>> = {
  // `system.requirements`, `system.memory` and `system.shell_check` are in `COMPUTER_READS`.
  // A person's switches at this computer: the waiting line names a job by its program only, beside
  // the agent's name and the chat's title this server holds; the shell check answers its own state.
  'system.load_gate_waiting': 'local',
  'system.let_load_gate_job_through': 'local',
  'system.mark_load_gate_job_urgent': 'local',
  'system.move_load_gate_job_to_front': 'local',
  'system.continue_without_shell_check': 'local',
};

/**
 * Network and remote access, withdrawing and closing the second, turning the own tunnel on and off,
 * and the owner's sign-in checks (DOR-4978): this computer's own settings and statuses, the tunnel's
 * address, or `{ ok: true }`.
 */
export const FRONT_DOOR_READS: Readonly<Record<string, DorkosToolRead>> = {
  'lan-access.status': 'local',
  'lan-access.set': 'local',
  'remote-access.report': 'local',
  'remote-access.start_setup': 'local',
  'remote-access.select_mode': 'local',
  'remote-access.withdraw': 'local',
  'remote-access.close': 'local',
  'tunnel.close_tunnel': 'local',
  'tunnel.open_tunnel': 'local',
  'owner-factors.list': 'local',
  'tunnel.get_status': 'local',
};

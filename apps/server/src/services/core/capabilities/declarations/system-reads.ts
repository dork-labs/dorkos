/**
 * How the `/api/system` capabilities class what they return, for `DORKOS_TOOL_READS`
 * (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that file so it stays under
 * the line limit.
 *
 * @module services/core/capabilities/declarations/system-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** This computer's own reads and a person's switches at it (DOR-4978), each with what it returns. */
export const SYSTEM_READS: Readonly<Record<string, DorkosToolRead>> = {
  // Counts, statuses and settings DorkOS wrote.
  'system.requirements': 'local',
  'system.memory': 'local',
  'system.shell_check': 'local',
  // A person's switches at this computer: the waiting line names a job by its program only, beside
  // the agent's name and the chat's title this server holds; the shell check answers its own state.
  'system.load_gate_waiting': 'local',
  'system.let_load_gate_job_through': 'local',
  'system.mark_load_gate_job_urgent': 'local',
  'system.move_load_gate_job_to_front': 'local',
  'system.continue_without_shell_check': 'local',
};

/**
 * How this computer's own reads class what they return, for `DORKOS_TOOL_READS`
 * (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that file so it stays under
 * the line limit.
 *
 * @module services/core/capabilities/declarations/computer-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/**
 * This computer's own reads (DOR-4978), each with what it returns: counts, statuses and settings
 * DorkOS wrote, so none of them marks.
 */
export const COMPUTER_READS: Readonly<Record<string, DorkosToolRead>> = {
  // The OpenRouter sign-in's error is one of DorkOS's own sentences, never OpenRouter's words.
  'runtimes.openrouter_sign_in_status': 'local',
  'debug.auto_mode_stops': 'local',
  'debug.chat_spine': 'local',
  // The operator's diagnostic reads (DOR-4978): ids, counts, coarse enums and times DorkOS
  // recorded. A relay subject is an address DorkOS made; an adapter's error text is left out.
  'debug.dispatches': 'local',
  'debug.refusals': 'local',
  'debug.phantom_cancellations': 'local',
  'debug.projectors': 'local',
  'debug.room_bindings': 'local',
  'debug.relay_trace': 'local',
  'debug.doc_channel_metrics': 'local',
  'system.requirements': 'local',
  'system.memory': 'local',
  'system.shell_check': 'local',
  'keep-awake.status': 'local',
  'git.status': 'local',
};

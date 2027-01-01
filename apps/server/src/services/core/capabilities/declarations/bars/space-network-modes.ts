/**
 * The owner's writes about their spaces that a sign-in on the network may make, for the closed list
 * of network modes (`../narrow-declarations.ts`, which spreads these in). Each keeps only the
 * `space-owner` bar, as its hand route did (DOR-4978).
 *
 * @module services/core/capabilities/declarations/bars/space-network-modes
 */
import type { CapabilityNetworkMode } from '../../capability-definition.js';

/** Each write, with the one mode it may declare. */
export const SPACE_NETWORK_MODES: readonly (readonly [string, CapabilityNetworkMode])[] = [
  ['space-connections.poll', 'handler-rules'],
  ['space-connections.submit_code', 'handler-rules'],
  ['space-connections.cancel_pairing', 'handler-rules'],
  ['space-connections.disconnect', 'handler-rules'],
  ['space-connections.move_in_navigation', 'handler-rules'],
  ['space-connections.save_last_page', 'handler-rules'],
  ['space-connections.save_last_room', 'handler-rules'],
  ['spaces.add_agent', 'handler-rules'],
  ['spaces.remove_agent', 'handler-rules'],
  ['spaces.add_agent_to_room', 'handler-rules'],
  ['spaces.remove_agent_from_room', 'handler-rules'],
  ['spaces.start_direct_message', 'handler-rules'],
  ['spaces.set_agent_direct_messages', 'handler-rules'],
  ['spaces.accept_rules', 'handler-rules'],
  ['spaces.set_display_name', 'handler-rules'],
  ['spaces.report_message', 'handler-rules'],
  ['spaces.report_member', 'handler-rules'],
  ['spaces.set_wake_agents_from', 'handler-rules'],
  ['spaces.set_answer_in', 'handler-rules'],
  ['spaces.post_message', 'handler-rules'],
  ['spaces.join_room', 'handler-rules'],
  ['spaces.leave_room', 'handler-rules'],
  ['spaces.set_read_cursor', 'handler-rules'],
  ['spaces.retry_delivery', 'handler-rules'],
  ['spaces.halt_room', 'handler-rules'],
  ['spaces.halt_agent', 'handler-rules'],
];

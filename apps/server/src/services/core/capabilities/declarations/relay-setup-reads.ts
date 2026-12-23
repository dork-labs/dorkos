/**
 * How the chat-connection doors on `/api/relay` (DOR-4978) class what they return, for
 * `DORKOS_TOOL_READS` (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that
 * file so it stays under the line limit.
 *
 * @module services/core/capabilities/declarations/relay-setup-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** The chat-connection setup reads, writes and claim feed, each with what it returns. */
export const RELAY_SETUP_READS: Readonly<Record<string, DorkosToolRead>> = {
  // The chat-connection setup reads (DOR-4978): settings with secrets masked, statuses and
  // routes, as `relay_list_adapters` reads them.
  'relay.list_connections': 'local',
  'relay.get_connection': 'local',
  'relay.list_chat_routes': 'local',
  // Removing a connection answers `{ ok }` only (DOR-4978, R6).
  'relay.remove_connection': 'local',
  // Turning a connection back on and taking back a confirm answer `{ ok }` only (DOR-4978).
  'relay.turn_on_connection': 'local',
  'relay.withdraw_setting_confirmation': 'local',
  // Changing and widening a chat route answer the route as stored (A1 ruling R6), as
  // `relay.get_chat_route` reads it.
  'relay.update_binding': 'local',
  'relay.widen_binding': 'local',
  'relay.get_chat_route': 'local',
  // The claim feed (DOR-4978): ids, counts and names the platform gave, never a message body.
  'relay.list_unclaimed_chats': 'local',
  'relay.ignore_unclaimed_chat': 'local',
  'relay.block_unclaimed_chat': 'local',
  'relay.leave_unclaimed_chat': 'local',
};

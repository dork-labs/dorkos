/**
 * How Relay's doors on `/api/relay` (DOR-4978) class what they return, for
 * `DORKOS_TOOL_READS` (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that
 * file so it stays under the line limit.
 *
 * @module services/core/capabilities/declarations/relay-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** Relay's doors, each with what it returns. */
export const RELAY_READS: Readonly<Record<string, DorkosToolRead>> = {
  // The chat-connection setup reads (DOR-4978): settings with secrets masked, statuses and
  // routes, as `relay_list_adapters` reads them.
  'relay.list_connections': 'local',
  'relay.get_connection': 'local',
  'relay.list_chat_routes': 'local',
  // Removing a connection answers `{ ok }` only (DOR-4978, R6).
  'relay.remove_connection': 'local',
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
  // Claiming one answers the chat route it made, and a fixed or DorkOS-written reason.
  'relay.claim_chat': 'local',
  // Relay's message doors (DOR-4978): the index, mailboxes and counts are addresses and ids
  // DorkOS made; a message's words ride an exchange, a dead letter's envelope and a trace.
  'relay.list_messages': 'local',
  'relay.get_message': 'local',
  'relay.get_message_trace': 'outside',
  // A delivery receipt holds ids, times and a status, never what the message said.
  'relay.get_delivery_status': 'local',
  'relay.list_exchanges': 'outside',
  'relay.list_mailboxes': 'local',
  'relay.add_mailbox': 'local',
  'relay.remove_mailbox': 'local',
  // A mailbox read carries what each waiting message says; a chat route's test is ids and
  // DorkOS's own words.
  'relay.read_mailbox': 'outside',
  'relay.test_binding': 'local',
  'relay.list_dead_letters': 'outside',
  'relay.group_dead_letters': 'outside',
  'relay.get_bus_metrics': 'local',
  'relay.get_delivery_metrics': 'local',
  // The connection doors: `{ ok }` from a write; an event log carries a platform's own error
  // text, and a seen chat the name its platform gave it, unsanitized here.
  'relay.reload_connections': 'local',
  'relay.turn_off_connection': 'local',
  'relay.turn_on_connection': 'local',
  'relay.list_connection_events': 'outside',
  'relay.list_connection_chats': 'outside',
  // Adding, saving and confirming a connection answer `{ ok }` (DOR-4978). A test answers what
  // the platform said back: its own error text and the bot name it gave.
  'relay.test_connection': 'outside',
  'relay.add_connection': 'local',
  'relay.save_connection': 'local',
  'relay.confirm_connection_settings': 'local',
  'relay.unconfirm_connection_settings': 'local',
};

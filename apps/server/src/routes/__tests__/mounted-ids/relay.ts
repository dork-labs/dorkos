/**
 * The chat connections and Relay capabilities the mount serves in one run: the part of
 * `../mounted-capability-ids.ts` kept here so that list stays under its line budget.
 *
 * @module routes/__tests__/mounted-ids/relay
 */

/** Each id in that run, in the order the mount holds them. */
export const MOUNTED_RELAY_CAPABILITY_IDS: readonly string[] = [
  'relay.list_connections',
  'relay.list_connection_kinds',
  'relay.get_connection',
  'relay.list_chat_routes',
  'relay.get_chat_route',
  'relay.remove_connection',
  // Changing and widening a chat route (A1 ruling R6).
  'relay.update_binding',
  'relay.widen_binding',
  // The claim feed, right after the setup reads (DOR-4978).
  'relay.list_unclaimed_chats',
  'relay.ignore_unclaimed_chat',
  'relay.block_unclaimed_chat',
  'relay.leave_unclaimed_chat',
  // Relay's message doors, then its connection doors, after the claim feed (DOR-4978).
  'relay.list_messages',
  'relay.get_message',
  'relay.get_message_trace',
  'relay.get_delivery_status',
  'relay.list_exchanges',
  'relay.list_mailboxes',
  'relay.add_mailbox',
  'relay.list_dead_letters',
  'relay.group_dead_letters',
  'relay.remove_dead_letters',
  'relay.get_bus_metrics',
  'relay.get_delivery_metrics',
  // One mailbox and testing a chat route (`relay-address-doors.ts`).
  'relay.read_mailbox',
  'relay.remove_mailbox',
  'relay.test_binding',
  'relay.reload_connections',
  'relay.turn_off_connection',
  'relay.turn_on_connection',
  'relay.list_connection_events',
  'relay.list_connection_chats',
  // Testing, adding and saving a connection, and confirming its settings (DOR-4978).
  'relay.test_connection',
  'relay.add_connection',
  'relay.save_connection',
  'relay.confirm_connection_settings',
  'relay.unconfirm_connection_settings',
  'relay.claim_chat',
];

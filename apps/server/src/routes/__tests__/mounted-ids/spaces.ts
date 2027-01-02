/**
 * The owner's space capabilities the mount serves, for `../mounted-capability-ids.ts`, which spreads
 * them in so it stays under its line budget.
 *
 * @module routes/__tests__/mounted-ids/spaces
 */

/** The owner's space connections, and where the app was in each (DOR-4978). */
export const SPACE_CONNECTION_IDS = [
  'space-connections.list',
  'space-connections.connect',
  'space-connections.get',
  'space-connections.poll',
  'space-connections.submit_code',
  'space-connections.cancel_pairing',
  'space-connections.get_disconnect_impact',
  'space-connections.disconnect',
  'space-connections.get_navigation',
  'space-connections.move_in_navigation',
  'space-connections.save_last_page',
  'space-connections.save_last_room',
  'space-connections.get_last_room',
] as const;

/** The owner's agents, direct messages, conduct and decisions in a space (DOR-4978). */
export const SPACE_IDS = [
  'spaces.list_agents',
  'spaces.add_agent',
  'spaces.remove_agent',
  'spaces.add_agent_to_room',
  'spaces.remove_agent_from_room',
  'spaces.list_direct_messages',
  'spaces.start_direct_message',
  'spaces.set_agent_direct_messages',
  'spaces.read_agent_direct_message',
  'spaces.get_standing',
  'spaces.accept_rules',
  'spaces.set_display_name',
  'spaces.report_message',
  'spaces.report_member',
  'spaces.get_wake_agents_from',
  'spaces.get_answer_in',
  'spaces.get_teammate_spend',
  'spaces.get_administer',
  'spaces.set_wake_agents_from',
  'spaces.set_answer_in',
  'spaces.set_teammate_spend',
  'spaces.get_settings',
  'spaces.get_membership',
  'spaces.list_members',
  'spaces.get_rules',
] as const;

/** The rooms of a space, and the owner's agents at work in them (DOR-4978). */
export const SPACE_ROOM_IDS = [
  'spaces.list_rooms',
  'spaces.get_room',
  'spaces.list_entries',
  'spaces.post_message',
  'spaces.list_room_members',
  'spaces.join_room',
  'spaces.leave_room',
  'spaces.get_read_cursor',
  'spaces.set_read_cursor',
  'spaces.retry_delivery',
  'spaces.halt_room',
  'spaces.halt_agent',
] as const;

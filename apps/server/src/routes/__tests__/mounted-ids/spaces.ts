/**
 * The owner's space capabilities the mount serves, for `../mounted-capability-ids.ts`, which spreads
 * them in so it stays under its line budget.
 *
 * @module routes/__tests__/mounted-ids/spaces
 */

/** The owner's agents, direct messages and conduct in a space (DOR-4978). */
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
] as const;

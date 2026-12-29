/**
 * The rooms, to-do, work and agent part of `MOUNTED_CAPABILITY_IDS`
 * (`mounted-capability-ids.ts`, which spreads this list in), in mount order.
 *
 * @module routes/__tests__/mounted-team-capability-ids
 */
import { MOUNTED_ROOM_IDS } from './mounted-ids/rooms.js';

/** The mounted capabilities from rooms to the work graph, in the order the mount serves them. */
export const MOUNTED_TEAM_CAPABILITY_IDS: readonly string[] = [
  ...MOUNTED_ROOM_IDS,
  'chat.view_received_message',
  'chat.stop_background_work',
  'todos.view_promises',
  'todos.add_promise_for_agent',
  'todos.change_promise',
  'todos.confirm_promise',
  'todos.view_list',
  'todos.view_card',
  'todos.add_as_person',
  'todos.change_as_person',
  'todos.run_again_as_person',
  'work-queue.view_queue',
  'work-queue.change_settings',
  'work-queue.stop_all',
  'mesh.list_agents',
  'mesh.status',
  'mesh.topology',
  'mesh.list_denied',
  'mesh.get_agent',
  'mesh.list_agent_paths',
  'mesh.list_reachable_agents',
  'mesh.agent_health',
  'mesh.register_agent',
  'mesh.remove_agent',
  'mesh.delete_agent_data',
  'mesh.deny_folder',
  'mesh.clear_denial',
  'mesh.set_access_rule',
  'mesh.update_agent',
  // A program's claims on work, behind the program bar (DOR-5463).
  'work-claims.create_program_claim',
  'work-claims.delete_program_claim',
  'work-claims.list_program_claims',
  'audit.verify',
  'audit.query',
  'audit.get',
  'audit.account_timeline',
  'audit.running_chats',
  // The work graph's reads, registered right after the audit domain they take their reader from.
  'work-graph.agent_chats',
  'work-graph.chat_tree',
  'work-graph.agent_work',
  'work-graph.chat_work',
  'work-graph.work_item_chats',
];

/**
 * The room capability ids the mount serves, in mount order: one part of
 * `mounted-team-capability-ids.ts`.
 *
 * @module routes/__tests__/mounted-ids/rooms
 */

/** Every room capability the mount serves, in the order it mounts them. */
export const MOUNTED_ROOM_IDS: readonly string[] = [
  'rooms.repo_status',
  'rooms.reseat_options',
  'rooms.remove_member',
  'rooms.halt',
  'rooms.halt_agent',
  'rooms.promote_hold',
  // Opening and changing a room, its members and handles, and talking in one (DOR-4978).
  'rooms.open',
  'rooms.change_settings',
  'rooms.seat_member',
  'rooms.set_member_response',
  'rooms.move_seat',
  'rooms.rename_author',
  'rooms.post_message',
  'rooms.reply_in_thread',
  'rooms.toggle_reaction',
  // Following somebody's browser in a room (DOR-4978).
  'rooms.follow',
  'rooms.unfollow',
  'rooms.share_view',
  'rooms.list_rooms',
  'rooms.list_threads',
  'rooms.read_room',
  'rooms.list_agent_chats',
  'rooms.list_entries',
  'rooms.list_files',
  'rooms.read_file',
  'rooms.save_file',
  'rooms.update_file',
  'rooms.delete_file',
  'rooms.create_file_from_attachment',
  'rooms.repair_files',
  'rooms.list_canvas',
  'rooms.read_canvas_document',
  'rooms.read_canvas_diff',
  // Changing a room's canvas (DOR-4978).
  'rooms.open_canvas_document',
  'rooms.change_canvas_document',
  'rooms.close_canvas_document',
  'rooms.mark_canvas_editing',
  'rooms.mark_canvas_viewing',
  'rooms.update_canvas_diff',
  'rooms.discuss_canvas_document',
  'rooms.merge_work',
  'rooms.start_files',
];

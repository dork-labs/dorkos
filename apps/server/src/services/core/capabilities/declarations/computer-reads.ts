/**
 * How this computer's own reads, and its workspaces, class what they return, for `DORKOS_TOOL_READS`
 * (`../dorkos-tool-reads.ts`, which spreads both tables in). Split out of that file so it stays under
 * the line limit.
 *
 * @module services/core/capabilities/declarations/computer-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/**
 * This computer's own reads and its agent computer's doors (DOR-4978), each with what it returns:
 * counts, statuses and settings DorkOS wrote, or doors no agent reaches, so none of them marks.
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
  // The agent computer's doors (DOR-4978): only the install's owner, from the app, reaches them
  // (the account-owner bar), and no agent does. They answer its state, its screen and receipts.
  'computers.get_status': 'local',
  'computers.get_frame': 'local',
  'computers.create': 'local',
  'computers.start': 'local',
  'computers.stop': 'local',
  'computers.open_sign_in_window': 'local',
  'computers.start_chat': 'local',
  'computers.take_control': 'local',
  'computers.return_control': 'local',
  'computers.send_input': 'local',
  // Whether a framed page has DorkOS's scripts (DOR-4978): one of DorkOS's own fixed words.
  'workbench.check_frame_scripts': 'local',
  // A person's room controls and removing dead letters (DOR-4978): each answers a count, a yes
  // or nothing, which DorkOS made; no agent reaches the dead-letter removal.
  'rooms.remove_member': 'local',
  'rooms.halt': 'local',
  'rooms.halt_agent': 'local',
  'rooms.promote_hold': 'local',
  // An entry id and a yes or no; a merge's branch, commit and counts; a room's new files, by ids.
  'rooms.discuss_canvas_document': 'local',
  'rooms.merge_work': 'local',
  'rooms.start_files': 'local',
  'relay.remove_dead_letters': 'local',
  // A person's own rooms (DOR-4978), as their twin tools answer: the room and its roster, or the
  // entry's id and who it reached.
  'rooms.open': 'local',
  'rooms.change_settings': 'local',
  'rooms.seat_member': 'local',
  'rooms.set_member_response': 'local',
  'rooms.move_seat': 'local',
  'rooms.rename_author': 'local',
  'rooms.post_message': 'local',
  'rooms.reply_in_thread': 'local',
  'rooms.toggle_reaction': 'local',
  // Following somebody's browser in a room: whether anybody is following, and nothing else.
  'rooms.follow': 'local',
  'rooms.unfollow': 'local',
  'rooms.share_view': 'local',
  // A room's canvas: the caller's own document as the room now has it, or its edit lock.
  'rooms.open_canvas_document': 'local',
  'rooms.close_canvas_document': 'local',
  'rooms.mark_canvas_editing': 'local',
  'rooms.mark_canvas_viewing': 'local',
  // Dealing with changes made to a room's files outside DorkOS: an action, a count and a commit
  // id, and a person's alone.
  'rooms.repair_files': 'local',
  // Where a room's work runs (DOR-4978): chat ids and agent names, and a person's alone.
  'rooms.list_agent_chats': 'local',
};

/** The workspace capabilities, each with what it returns. */
export const WORKSPACE_READS: Readonly<Record<string, DorkosToolRead>> = {
  'workspaces.list': 'local',
  // One workspace, by its id or a path inside it (DOR-4978): what DorkOS recorded making it.
  'workspaces.get': 'local',
  'workspaces.lookup': 'local',
  'workspaces.scan': 'local',
  'workspaces.pin': 'local',
  // A workspace's dev ports (DOR-4978): numbers DorkOS gave it.
  'workspaces.read_ports': 'local',
  // A new one that waits on its card writes out the settings files, links and commands it brings,
  // which a cloned repository's authors wrote (DOR-4978).
  'workspaces.create_workspace': (returned) =>
    (returned as { workspace?: unknown } | null)?.workspace !== undefined,
  // Removing one answers whether it went, and the removal commands of the team's own project.
  'workspaces.delete': 'local',
};

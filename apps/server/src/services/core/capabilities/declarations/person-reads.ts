/**
 * How the person's own doors, a window's doors on a chat and the team reads class what they return, for `DORKOS_TOOL_READS`
 * (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that file so it stays under
 * the line limit.
 *
 * @module services/core/capabilities/declarations/person-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/**
 * The person's own, team, chat window, chat canvas and chat-turn doors (DOR-4978), each with what
 * it returns.
 */
export const PERSON_READS: Readonly<Record<string, DorkosToolRead>> = {
  // The person's profile writes and read cursors: an agent is refused each; each answers a name
  // the person typed, nothing, or a read position.
  'profile.update': 'local',
  'profile.remove_photo': 'local',
  'profile.link_identity': 'local',
  'profile.unlink_identity': 'local',
  'read-cursors.get': 'local',
  'read-cursors.advance': 'local',
  // The owner's saved order of spaces and what leaving one removes: ids, places and the team's own
  // agent names.
  'space-connections.cancel_pairing': 'local',
  'space-connections.get_disconnect_impact': 'local',
  'space-connections.disconnect': 'local',
  'space-connections.get_navigation': 'local',
  'space-connections.move_in_navigation': 'local',
  'space-connections.save_last_page': 'local',
  'space-connections.save_last_room': 'local',
  'space-connections.get_last_room': 'local',
  // The owner's writes in a space that answer nothing, yes and no, or a count.
  'spaces.remove_agent': 'local',
  'spaces.add_agent_to_room': 'local',
  'spaces.remove_agent_from_room': 'local',
  'spaces.set_agent_direct_messages': 'local',
  'spaces.report_message': 'local',
  'spaces.report_member': 'local',
  // What the owner decided about a space, kept on this computer, and whether the app manages it.
  'spaces.get_wake_agents_from': 'local',
  'spaces.get_answer_in': 'local',
  'spaces.get_teammate_spend': 'local',
  'spaces.set_wake_agents_from': 'local',
  'spaces.set_answer_in': 'local',
  'spaces.set_teammate_spend': 'local',
  'spaces.get_administer': 'local',
  'spaces.leave_room': 'local',
  'spaces.set_read_cursor': 'local',
  'spaces.halt_room': 'local',
  'spaces.halt_agent': 'local',
  // The team roster and the rooms one member is in: names and statuses on this install.
  'team.list': 'local',
  'team.member_rooms': 'local',
  // What the app's window reads, reports and presses on a chat: day counts, a list of prompts an
  // agent reads empty, empty answers, three counts, and whether a running agent was switched.
  'sessions.list_daily_counts': 'local',
  'sessions.list_pending_interactions': 'local',
  'sessions.report_stream_health': 'local',
  'sessions.hand_in_page_captures': 'local',
  'sessions.hand_in_browser_result': 'local',
  'sessions.reload_plugins': 'local',
  'sessions.switch_now': 'local',
  // An agent's send policy: ids and choices its owner made (DOR-5314).
  'agent.get_send_policy': 'local',
  'agent.set_send_policy': 'local',
  // Starting a chat's turn from the app, and answering what it waits on: receipts, or one of two
  // fixed words.
  'sessions.send_message': 'local',
  'sessions.send_queued_message': 'local',
  'sessions.run_command_intent': 'local',
  'sessions.send_widget_action': 'local',
  'sessions.answer_ask': 'local',
  // A person's answer to an approval: its id, and one of a few fixed words (DOR-5542).
  'approvals.answer_approval': 'local',
  'approvals.dismiss_suggestion': 'local',
  'approvals.ask_again': 'local',
  // A person allowing a document's route: the route's own ids, times and agent name (DOR-4978).
  'canvas.allow_doc_route': 'local',
  // A person's skip answers with nothing (DOR-3069).
  'marketplace.skip_security_update': 'local',
  // A person's undo answers with the version now installed (DOR-4852); no agent reaches it.
  'marketplace.revert_update': 'local',
  // Moving a chat to another account, waiting for the reset, or cancelling the move: a chat id, or
  // the plan. A refusal names the project by name only.
  'sessions.continue': 'local',
  'sessions.wait_for_reset': 'local',
  'sessions.cancel_continue': 'local',
  // A chat's own canvas, which only its person reads and changes here.
  'sessions.list_canvas': 'local',
  'sessions.read_canvas_document': 'local',
  'sessions.open_canvas_document': 'local',
  'sessions.update_canvas_document': 'local',
  'sessions.close_canvas_document': 'local',
  'sessions.set_canvas_editing': 'local',
  // Saving a chat folder, reading it back, and starting a chat there or with an agent: ids and the
  // person's own folder, and an agent is refused.
  'sessions.save_location': 'local',
  'sessions.read_location': 'local',
  'sessions.create_location_chat': 'local',
  'sessions.create_agent_chat': 'local',
  // A person's views of what agents are told (DOR-4978): DorkOS's own blocks, as `instructions.read`.
  'instructions.view_template': 'local',
  'instructions.view_agent': 'local',
  // Sending a report (DOR-4978): it answers only whether the report arrived.
  'feedback.create': 'local',
  // The person's own marketplace writes (DOR-4978), which no agent reaches: what the person
  // sent back, file names, and which copy is installed now.
  'marketplace.remove_source': 'local',
  'marketplace.decide_held_back': 'local',
  'marketplace.keep_files': 'local',
  'marketplace.delete_dev_link': 'local',
  'marketplace.add_source': 'local',
  // The person's extension doors (DOR-4978): agents are refused; extension records only.
  'extensions.dismiss_approval': 'local',
  'extensions.remove': 'local',
  'extensions.forget_approval': 'local',
  'extensions.restart': 'local',
  'extensions.approve_run': 'local',
  'extensions.approve_set': 'local',
  'extensions.set_project_settings': 'local',
  'extensions.enable_extension': 'local',
  'extensions.disable_extension': 'local',
  'extensions.revoke_run_approval': 'local',
  'extensions.move_out': 'local',
  'extensions.trust_source': 'local',
  'extensions.stop_trusting_source': 'local',
  // One mini app's own writes (DOR-4978): `ok`, or a link DorkOS made.
  'extensions.save_data': 'local',
  'extensions.save_prefs': 'local',
  'extensions.create_media_ticket': 'local',
  'extensions.set_secret': 'local',
  'extensions.remove_secret': 'local',
  'extensions.set_setting': 'local',
  'extensions.reset_setting': 'local',
  // A person's answers (DOR-4978): agents are refused; the mini app's own words back to the person.
  'extensions.answer_decision': 'local',
  'extensions.answer_offer': 'local',
  'extensions.answer_own_decision': 'local',
  // A mini app's calls for the person (DOR-4978): agents are refused. A thread and an agent's
  // answers are other people's words.
  'extensions.forward': 'local',
  'extensions.allow_forward': 'local',
  'extensions.drop_forward': 'local',
  'extensions.list_forward_stamps': 'local',
  'extensions.list_forward_replies': 'outside',
  'extensions.get_forward_agents': 'local',
  'extensions.set_forward_agents': 'local',
  'extensions.list_rooms': 'local',
  'extensions.get_room_thread': 'outside',
  'extensions.get_room_unread': 'local',
  'extensions.reply_in_room': 'local',
  'extensions.mark_room_read': 'local',
  'extensions.get_room_access': 'local',
  'extensions.set_room_access': 'local',
  'extensions.start_work': 'local',
};

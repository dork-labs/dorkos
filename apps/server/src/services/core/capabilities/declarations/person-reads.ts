/**
 * How the person's own doors, a window's doors on a chat and the team reads class what they return, for `DORKOS_TOOL_READS`
 * (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that file so it stays under
 * the line limit.
 *
 * @module services/core/capabilities/declarations/person-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** The profile, read-state, chat window and team capabilities (DOR-4978), each with what it returns. */
export const PERSON_READS: Readonly<Record<string, DorkosToolRead>> = {
  // The person's profile writes and read cursors: an agent is refused each; each answers a name
  // the person typed, nothing, or a read position.
  'profile.update': 'local',
  'profile.remove_photo': 'local',
  'profile.link_identity': 'local',
  'profile.unlink_identity': 'local',
  'read-cursors.get': 'local',
  'read-cursors.advance': 'local',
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
};

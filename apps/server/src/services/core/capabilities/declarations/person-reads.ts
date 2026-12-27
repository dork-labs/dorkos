/**
 * How the person's own doors and the team reads class what they return, for `DORKOS_TOOL_READS`
 * (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that file so it stays under
 * the line limit.
 *
 * @module services/core/capabilities/declarations/person-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** The profile, read-state, team and chat canvas capabilities (DOR-4978), each with what it returns. */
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
  // An agent's send policy: ids and choices its owner made (DOR-5314).
  'agent.get_send_policy': 'local',
  'agent.set_send_policy': 'local',
  // Cancelling a chat's pending move to another account.
  'sessions.cancel_continue': 'local',
  // A chat's own canvas, which only its person reads and changes here.
  'sessions.list_canvas': 'local',
  'sessions.read_canvas_document': 'local',
  'sessions.open_canvas_document': 'local',
  'sessions.update_canvas_document': 'local',
  'sessions.close_canvas_document': 'local',
  'sessions.set_canvas_editing': 'local',
};

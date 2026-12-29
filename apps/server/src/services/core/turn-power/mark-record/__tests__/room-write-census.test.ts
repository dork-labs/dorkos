/**
 * The census of every way an agent's words reach a room (spec `fewer-asks` §8.1): each tool that
 * names a room is listed here, either as held, so a marked turn's call into a room with anyone
 * outside the team asks a person first or is refused with its `turn.mark_card` or
 * `turn.mark_refused` row, or as out, with why. A new tool that names a room fails this test until
 * someone decides which it is. Its model is the mark-refusal census next door. What each held
 * path does in a room with a guest or a bridge, and in a team-only room, is
 * `services/rooms/__tests__/marked-room-writes.test.ts`.
 *
 * @vitest-environment node
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { composeCapabilityRegistryForDocs } from '../../../self-description/dorkos-registry.js';
import { markedHoldByInput } from '../../../capabilities/pre-gate-refusals.js';
import { registerRoomPreGateChecks } from '../../../../rooms/attachments/protected-file-checks.js';
import { registerRoomWriteHolds } from '../../../../../startup/steps/capability-wiring/room-write-holds.js';

/** `apps/server/src`, from this file's folder. */
const SRC = path.resolve(import.meta.dirname, '../../../../..');

/** A path held by the permission gate, by its arguments: one call that must ask. */
interface HeldByInput {
  held: 'by-input';
  /** A call into a room with someone outside the team, which the hold must catch. */
  sample: Record<string, unknown>;
}

/** A path held outside the permission gate, by the file that holds it and writes its row. */
interface HeldElsewhere {
  held: 'elsewhere';
  file: string;
}

/** A path that carries no agent words to anyone outside the team, and why. */
interface Out {
  out: string;
}

const ROOM = 'room-with-a-guest';

/** Every tool that names a room, by capability id, with its decision. */
const CENSUS: Record<string, HeldByInput | HeldElsewhere | Out> = {
  // Held: the agent's words, or a file it shows, land where a guest or a bridge reads them.
  'rooms.post': { held: 'by-input', sample: { roomId: ROOM, text: 'Hello.' } },
  'rooms.post_message': { held: 'by-input', sample: { roomId: ROOM, text: 'Hello.' } },
  'rooms.reply_in_thread': {
    held: 'by-input',
    sample: { roomId: ROOM, rootEntryId: 'entry-1', text: 'Hello.' },
  },
  'rooms.merge': { held: 'by-input', sample: { roomId: ROOM, summary: 'Add the plan' } },
  'rooms.update': { held: 'by-input', sample: { roomId: ROOM, topic: 'Launch week' } },
  'rooms.create': { held: 'by-input', sample: { kind: 'channel', members: ['@taylor'] } },
  'rooms.open': {
    held: 'by-input',
    sample: { kind: 'channel', title: 'launch', members: ['author-taylor'], agentPaths: [] },
  },
  'rooms.open_canvas_document': {
    held: 'by-input',
    sample: { roomId: ROOM, content: { type: 'markdown', content: 'Notes' } },
  },
  'rooms.change_canvas_document': {
    held: 'by-input',
    sample: {
      roomId: ROOM,
      documentId: 'doc-1',
      content: { type: 'markdown', content: 'Notes' },
    },
  },
  'rooms.add_members': { held: 'by-input', sample: { roomId: ROOM, members: ['@taylor'] } },
  'ui.control': {
    held: 'by-input',
    sample: {
      action: 'open_canvas',
      content: { type: 'markdown', content: 'Notes' },
      target: { roomId: ROOM },
    },
  },
  'ui.send_canvas_event': {
    held: 'by-input',
    sample: { documentId: 'doc-1', eventId: 'event-1', type: 'agent.note', payload: {} },
  },
  'ui.patch_canvas_state': {
    held: 'by-input',
    sample: { documentId: 'doc-1', eventId: 'event-1', expectedStateRev: 0, operations: [] },
  },
  'heartbeat.end_beat': {
    held: 'elsewhere',
    file: 'services/heartbeats/raises/marked-room-raises.ts',
  },

  // Out: no words, or no reader outside the team.
  'rooms.react': { out: 'one emoji from a fixed set, no words of the agent’s own' },
  'rooms.remove_members': { out: 'takes people out; shows nobody anything new' },
  'rooms.leave': { out: 'the agent leaves; the room gets a line DorkOS writes' },
  'rooms.archive': { out: 'closes the room; the room gets a line DorkOS writes' },
  'rooms.reseat': { out: 'moves the agent’s own seat; carries no words' },
  'rooms.set_up_files': { out: 'writes DorkOS’s own starter files and line, not the agent’s' },
  // A person's room controls (DOR-4978): no agent may make them, and none carries words.
  'rooms.remove_member': { out: 'a person’s route; takes someone out, carries no words' },
  'rooms.halt': { out: 'a person’s route; the room gets a line DorkOS writes' },
  'rooms.halt_agent': { out: 'a person’s route; the room gets a line DorkOS writes' },
  'rooms.promote_hold': { out: 'a person’s route; reorders a wait, carries no words' },
  'rooms.discuss_canvas_document': { out: 'the room gets a line DorkOS writes' },
  'rooms.merge_work': {
    out: 'the app’s merge path; an agent’s call is decided as `rooms.merge`, held above',
  },
  'rooms.change_settings': { out: 'the owner’s route; an agent is refused' },
  'rooms.seat_member': { out: 'the owner’s route; an agent is refused' },
  'rooms.set_member_response': { out: 'the owner’s route; an agent is refused' },
  'rooms.move_seat': { out: 'a person’s route; an agent is refused' },
  'rooms.rename_author': { out: 'a person’s route; an agent is refused' },
  'rooms.toggle_reaction': { out: 'one emoji, no words' },
  'rooms.follow': { out: 'a person’s route; an agent is refused' },
  'rooms.unfollow': { out: 'a person’s route; an agent is refused' },
  'rooms.share_view': { out: 'a person’s route; an agent is refused' },
  'rooms.close_canvas_document': { out: 'takes a document off; carries no words' },
  'rooms.mark_canvas_editing': { out: 'says somebody is editing; carries no words' },
  'rooms.mark_canvas_viewing': { out: 'a person’s route; an agent is refused' },
  'rooms.start_files': { out: 'writes DorkOS’s own starter files and line, not the agent’s' },
  'rooms.update_canvas_diff': { out: 'a person’s route; writes their reviewed file, no room line' },
  // A person's writes to a room's files: an agent is refused each before anything is written.
  'rooms.save_file': { out: 'a person’s route; an agent is refused' },
  'rooms.update_file': { out: 'a person’s route; an agent is refused' },
  'rooms.delete_file': { out: 'a person’s route; an agent is refused' },
  'rooms.create_file_from_attachment': { out: 'a person’s route; an agent is refused' },
  'rooms.repair_files': { out: 'the owner’s route; an agent is refused' },
  // The owner's own doors into a space: an agent is refused each, reads included (DOR-4978).
  'space-connections.save_last_room': { out: 'the owner’s route; an agent is refused' },
  'spaces.add_agent_to_room': { out: 'the owner’s route; an agent is refused' },
  'spaces.remove_agent_from_room': { out: 'the owner’s route; an agent is refused' },
  'spaces.read_agent_direct_message': { out: 'the owner’s route; an agent is refused' },
  'spaces.get_standing': { out: 'the owner’s route; an agent is refused' },
  'spaces.report_message': { out: 'the owner’s route; an agent is refused' },
  'spaces.list_entries': { out: 'the owner’s route; an agent is refused' },
  'spaces.get_room': { out: 'the owner’s route; an agent is refused' },
  'spaces.list_room_members': { out: 'the owner’s route; an agent is refused' },
  'spaces.post_message': { out: 'the owner’s route; an agent is refused' },
  'spaces.join_room': { out: 'the owner’s route; an agent is refused' },
  'spaces.leave_room': { out: 'the owner’s route; an agent is refused' },
  'spaces.get_read_cursor': { out: 'the owner’s route; an agent is refused' },
  'spaces.set_read_cursor': { out: 'the owner’s route; an agent is refused' },
  'spaces.retry_delivery': {
    out: 'the owner’s route; sends again what an agent had already queued, and an agent is refused',
  },
  'spaces.halt_room': { out: 'the owner’s route; an agent is refused' },
  'spaces.halt_agent': { out: 'the owner’s route; an agent is refused' },
  // The person's own room calls through a mini app (DOR-4978): an agent is refused each.
  'extensions.reply_in_room': { out: 'a person’s route; an agent is refused' },
  'extensions.mark_room_read': { out: 'a person’s route; carries no words' },
  'extensions.set_room_access': { out: 'a person’s route; picks rooms, posts nothing' },
  'relay.create_binding': { out: 'asks in every marked turn already (`binding_create`)' },
  'relay.update_binding': { out: 'may only narrow a chat route; a widening is refused' },
  'relay.widen_binding': { out: 'only the person widens a chat route' },
  'operator.sidebar_add_to_group': { out: 'the person’s own sidebar; nobody else sees it' },
  'operator.sidebar_remove_from_group': { out: 'the person’s own sidebar; nobody else sees it' },
  'todos.add_as_person': { out: 'a person’s route; no agent can call it' },
  'sessions.open_canvas_document': {
    out: 'a person’s route, on their own chat’s canvas; an agent is refused',
  },
  'ui.configure_doc_channel': {
    out: 'says which turn a page’s events start (`room:self` is the agent’s own seat); posts nothing, and a person allows the route',
  },
  'feedback.create': { out: 'a person’s own report to the DorkOS team; an agent is refused' },
  'link.resolve': { out: 'reads' },
  // Internal, with no surface: only `control_ui` reaches them, as an inner call, and
  // `ui.control` above is held before it makes one.
  'rooms.apply_canvas_command': {
    out: 'internal; only `control_ui`’s door is pinned to it, and `control_ui` is held',
  },
  'rooms.read_room_canvas_state': { out: 'internal read for `control_ui`' },
  'rooms.read_canvas_folders': { out: 'internal read for `control_ui`' },
  // Reads.
  'rooms.repo_status': { out: 'reads' },
  'rooms.read_history': { out: 'reads' },
  'rooms.search_history': { out: 'reads' },
  'rooms.list_member_rooms': { out: 'reads' },
  'rooms.search_member_rooms': { out: 'reads' },
  'rooms.get_room': { out: 'reads' },
  'rooms.find_room': { out: 'reads' },
  'rooms.read_canvas': { out: 'reads' },
  'rooms.reseat_options': { out: 'reads' },
  'rooms.handoff_status': { out: 'reads' },
  'rooms.list_rooms': { out: 'reads' },
  'rooms.list_threads': { out: 'reads' },
  'rooms.read_room': { out: 'reads' },
  'rooms.list_agent_chats': { out: 'reads' },
  'rooms.list_entries': { out: 'reads' },
  'rooms.list_files': { out: 'reads' },
  'rooms.read_file': { out: 'reads' },
  'rooms.list_canvas': { out: 'reads' },
  'rooms.read_canvas_document': { out: 'reads' },
  'rooms.read_canvas_diff': { out: 'reads' },
  'todos.view_list': { out: 'reads' },
  'debug.room_bindings': { out: 'reads' },
  'extensions.get_room_thread': { out: 'reads' },
  'extensions.get_room_unread': { out: 'reads' },
  'page.list': { out: 'reads: the room only filters the owner’s pages' },
};

/**
 * Whether a tool names a room: a verb of the rooms domain, an argument named for a room, or a
 * `room:` reference anywhere in its arguments' schema (a scope, an address or a default).
 */
function namesARoom(capability: { id: string; input: z.ZodType }): boolean {
  if (capability.id.startsWith('rooms.')) return true;
  const schema = JSON.stringify(
    z.toJSONSchema(capability.input, { unrepresentable: 'any', io: 'input' })
  );
  return /"[A-Za-z]*[Rr]oom[A-Za-z]*":\{/.test(schema) || /\broom:/.test(schema);
}

describe('every way an agent’s words reach a room is held or left out on purpose', () => {
  const ids = composeCapabilityRegistryForDocs()
    .capabilities.filter(namesARoom)
    .map((capability): string => capability.id);

  beforeAll(() => {
    // The registered holds, with no rooms to read, so every room write is judged outside the team.
    registerRoomPreGateChecks();
    registerRoomWriteHolds({ channelScope: () => `room:${ROOM}`, roomTurnOf: () => undefined });
  });

  it('names every tool that names a room, as held or out', () => {
    expect(ids.filter((id) => !(id in CENSUS))).toEqual([]);
    expect(ids.length).toBeGreaterThan(25);
  });

  it('keeps no name for a tool that no longer names a room', () => {
    expect(Object.keys(CENSUS).filter((id) => !ids.includes(id))).toEqual([]);
  });

  it('registers the startup holds when the server boots', () => {
    const boot = readFileSync(path.join(SRC, 'startup/steps/doc-delivery.ts'), 'utf8');
    expect(boot).toMatch(/\bregisterRoomWriteHolds\(\{/);
  });

  it('finds the hold for every held path', () => {
    const unheld = Object.entries(CENSUS).filter(([id, decision]) => {
      if ('out' in decision) return false;
      if (decision.held === 'elsewhere') return !existsSync(path.join(SRC, decision.file));
      return markedHoldByInput(id, { input: decision.sample, sessionId: 'chat-1' }) === undefined;
    });
    expect(unheld.map(([id]) => id)).toEqual([]);
  });
});

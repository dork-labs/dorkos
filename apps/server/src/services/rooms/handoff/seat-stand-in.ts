/**
 * A hand-off its busy room chat has not taken in time, posted for that chat (DOR-4252).
 *
 * A hand-off used to wait up to an hour for a room chat busy with a long turn, and could then end
 * with only "it stayed busy for an hour". Now the room chat gets {@link HANDOFF_SEAT_WAIT_MS},
 * counted from when the draft was accepted. If it has not taken the hand-off as its own turn by
 * then, and nothing has been said in the room since the draft was written, DorkOS posts the draft
 * as written, as the agent, with where it came from kept as agent-only metadata (DOR-4065).
 *
 * **Why a post for the room chat, not a second turn in it.** A busy room chat cannot take a turn:
 * the room's one-turn-per-agent claim is held, or the runtime refuses the chat while background
 * work runs. Posting a draft that is still current needs no model. The post goes through
 * {@link RoomPosting.postStandIn}, which is `postFromTool`'s checks without the live turn, and it
 * binds the hand-off's saved record in the same transaction, so it lands once or not at all.
 *
 * **Only a draft that is still current, and only one the drafting chat could vouch for.** At
 * acceptance the hand-off records what the drafting chat had itself read of the room
 * (`chatSeenThroughSeq`). A stand-in posts only when no post has landed there since, by anyone,
 * the agent's own room chat included. Otherwise the draft stays with the room chat, which re-reads
 * the room when it is free and posts it or says why not (the 0.126.4 rule: a second chat of one
 * agent must not bring back a plan the room has moved past). Three drafts never get a stand-in, and
 * the receipt says so at once: one whose chat read words from outside the team (scenario E), in a
 * room where anyone is outside the team (spec `fewer-asks` §8.1), unless every outside word it took
 * was that room's own (§8.2.1); one whose chat's reads DorkOS
 * could not confirm; and one whose chat never read the room. A marked draft in a team-only room
 * stays with the room chat if somebody outside the team joins before its stand-in is due.
 *
 * @module server/services/rooms/handoff/seat-stand-in
 */
import { newDispatchId } from '../../../lib/identity/dispatch-id.js';
import type { TurnPermissionBound } from '@dorkos/shared/agent-runtime';
import { logger } from '../../../lib/logger.js';
import {
  mergeMarks,
  NO_MARKS,
  recordMarkRefused,
  type TurnMarks,
} from '../../core/turn-power/turn-marks.js';
import { draftReadThroughSwitch } from './seat-carry.js';
import { ownRoomReplyAllowed, withOwnRoomReply } from '../limits/own-room-reply.js';
import { agentPause } from '../../mesh/pause/agent-pause.js';
import { chatSeenThroughSeq } from '../messages/room-freshness.js';
import type { RoomPosting } from '../messages/room-posting.js';
import { RoomError } from '../room-errors.js';
import type { AsideCarry } from '../room-trigger/aside.js';
import type { RoomCore } from '../service/room-core.js';
import { authorRoomViewer } from '../../core/member-checks/member-gate.js';
import { authorOrigin, type AuthorRecord } from '../author-registry.js';
import {
  roomAuthorFacts,
  roomAuthorFactsById,
  roomWorkSpace,
} from '../service/room-author-facts.js';
import { sharedFromIn } from './handoff-presentation.js';
import {
  renderPostedHandoff,
  type HandoffOutcome,
  type HandoffStandIn,
  type RoomHandoff,
} from './handoff-presentation.js';

/** How long a room chat gets to take a hand-off as its own turn, from when it was accepted. */
export const HANDOFF_SEAT_WAIT_MS = 2 * 60_000;

/** What a stand-in post needs from the room service beyond the shared state. */
export interface SeatStandInPort {
  /** The posting door, with every check the room chat's own post gets. */
  post: RoomPosting['postStandIn'];
}

/** The hand-off's owner, for the durable record and the end notice. */
interface StandInOwner {
  /** Whether the room, the membership and the room chat are still the ones it was accepted for. */
  targetCurrent: () => boolean;
  /** The notice the sender gets once it is posted. */
  postedNotice: string;
}

/**
 * How a stand-in ended: posted, declined with a reason, or kept for the room chat, with
 * `outsideMember` when it was kept because somebody outside the team is in the room now.
 */
export type StandInResult = HandoffOutcome | { kept: true; outsideMember?: true };

const GONE = 'it is no longer in that room, or its room chat changed.';
const NOT_POSTED = "it couldn't be posted while its room chat was busy. Send it again.";
/** The most posts a currency check reads past the draft's floor before it calls the room moved. */
const CURRENCY_SCAN = 50;
/** Posts this module made, by the chat whose draft each was, so that chat's next draft is current. */
const postedFor = new Map<string, string>();
const POSTED_FOR_MAX = 5_000;

/**
 * The marks a hand-off saved from the chat that wrote it, as a post keeps them: the outsider mark
 * when outside words reached that chat, and every teammate its ceiling names.
 *
 * @param carried - What the drafting chat's turn carried.
 */
function marksOfCarry(carried: AsideCarry): TurnMarks {
  const ceiling = carried.permissionCeiling;
  const bounds: readonly TurnPermissionBound[] =
    ceiling === undefined
      ? []
      : Array.isArray(ceiling)
        ? ceiling
        : [ceiling as TurnPermissionBound];
  const outside = carried.externalAuthor || carried.outsider || carried.outsideWords;
  return bounds.reduce<TurnMarks>(
    (marks, bound) => (typeof bound === 'object' ? mergeMarks(marks, bound) : marks),
    outside ? { outsider: true } : NO_MARKS
  );
}

/** Whether one member is the owner or an agent the owner made (spec `fewer-asks` §7.3). */
function isTeamMember(
  core: Pick<RoomCore, 'isOwnerMadeAgent'>,
  record: AuthorRecord | undefined
): boolean {
  if (record === undefined || authorOrigin(record.naturalKey) !== 'local') return false;
  // A person is the team only as the Owner member, the one viewer that operates.
  if (record.kind === 'human') {
    return authorRoomViewer(roomAuthorFacts(record), roomWorkSpace()).operates;
  }
  if (record.kind !== 'agent') return false;
  // The record checks the agent still lives where it was made, so a row minted for an earlier
  // occupant of a folder, or a legacy row with no agent id, is outside.
  const agentId = record.mintedForManifestId;
  return agentId !== null && core.isOwnerMadeAgent(agentId);
}

/**
 * Whether everyone in a room is the team, read now (spec `fewer-asks` §8.1): no Telegram or Slack
 * bridge, not a copy of a shared space's channel, and every member the owner or an agent the owner
 * made, judged up its whole chain by the owner-made record. A guest, a person on a bridged
 * platform, a marketplace agent, another person's agent, or a member nobody can resolve is outside.
 * Never cached, since a member can join between two decisions; any failed lookup answers `false`.
 *
 * @param core - The room service's shared state.
 * @param roomId - The room.
 */
export function roomIsTeamOnly(core: RoomCore, roomId: string): boolean {
  return roomTeamOf(core, roomId) !== null;
}

/**
 * {@link roomIsTeamOnly}, and when it is, who counts as the team: the same test on any author, a
 * member now or not, so a post by someone who has left is judged by who wrote it (spec
 * `fewer-asks` §8.2.1). `null` when the room is not team-only, or any lookup fails.
 *
 * @param core - The room service's shared state.
 * @param roomId - The room.
 */
export function roomTeamOf(core: RoomCore, roomId: string): ((authorId: string) => boolean) | null {
  if (!teamOnlyNow(core, roomId)) return null;
  return (authorId) => {
    try {
      return isTeamMember(core, core.authors.getMany([authorId]).get(authorId));
    } catch {
      return false;
    }
  };
}

/** {@link roomIsTeamOnly}'s check, read now. */
function teamOnlyNow(core: RoomCore, roomId: string): boolean {
  try {
    if (core.store.getRoom(roomId) === null) return false;
    if (core.bridges.findBridgeByRoom(roomId) !== null) return false;
    if (core.triggers.deps.isSpaceRoom?.(roomId) === true) return false;
    const all = core.store.listMembers(roomId);
    const records = core.authors.getMany(all.map((member) => member.authorId));
    // DorkOS's own voice is passed over, and a room with nobody else in it is not team-only.
    const members = all.filter((member) => !isSystemVoice(records.get(member.authorId)));
    if (members.length === 0) return false;
    return members.every((member) => isTeamMember(core, records.get(member.authorId)));
  } catch {
    return false;
  }
}

/**
 * Whether a member is DorkOS's own voice, the author its notices are written by. It is no person
 * and no agent: it reads nothing and sends nothing on, so as a member it brings nobody outside the
 * team into the room. Only membership reads it; a post it wrote is judged by its words.
 */
function isSystemVoice(record: AuthorRecord | undefined): boolean {
  return (
    record?.kind === 'system' &&
    record.naturalKey === 'system' &&
    authorOrigin(record.naturalKey) === 'local'
  );
}

/**
 * Whether a marked draft may still be posted for its busy room chat in a room with people outside
 * the team: by the same-room reply rule the seat's own post gets (spec `fewer-asks` §8.2.1), judged
 * on the drafting chat, now: at acceptance, and again when the stand-in is due, whose post then
 * carries the yes to its `own-room-reply` row ({@link postForBusySeat}).
 */
function ownRoomDraft(handoff: RoomHandoff): boolean {
  // A read the switch let through is a source the rule can't see once its row is cleared.
  if (handoff.admission.switchRead === true) return false;
  const { callerSessionId, agentPath } = handoff.admission;
  return ownRoomReplyAllowed(callerSessionId, agentPath, handoff.roomId);
}

/**
 * A hand-off from a chat the "Outside text" switch let a read through, into a room with someone
 * outside the team in it (a Telegram or Slack bridge, a shared space, a guest, an agent the owner
 * didn't make): an outside send, which the switch never lifts (spec `fewer-asks` D9). Refused when
 * the draft is accepted, so no hand-off is left for the room chat or a stand-in to post later, with
 * a reason the agent can act on and one refusal row; `undefined` lets the hand-off through. A
 * switch read that can't be read counts as one. Only for a chat that is not the room chat: the
 * room chat's own post asks a person first, so a post they approved is never refused here.
 *
 * @param core - The room service's shared state, to read who is in the room now.
 * @param roomId - The room.
 * @param sessionId - The drafting chat, as the surface verified it.
 * @param author - The posting agent, whose natural key is its home.
 */
export function switchReadHandoffRefusal(
  core: RoomCore,
  roomId: string,
  sessionId: string,
  author: AuthorRecord
): Record<string, unknown> | undefined {
  const agentPath = author.naturalKey;
  if (!letReadThrough(sessionId, agentPath)) return undefined;
  if (roomIsTeamOnly(core, roomId)) return undefined;
  recordMarkRefused({ sessionId, agentPath }, 'rooms.post', 'room-outside-post');
  return {
    posted: false,
    reason: 'outside-words',
    instruction:
      'Not posted: this chat read text DorkOS can’t vouch for, and someone outside your team ' +
      'is in this room. Ask the person to post it, or post it in a room only your team is in.',
  };
}

/**
 * Whether a chat is the room chat of a running hand-off accepted from a chat the switch let a read
 * through, and not posted yet.
 *
 * @param running - The hand-offs room chats are running now.
 * @param sessionId - The chat asking.
 * @param isSeat - Whether a chat is the agent's room chat in a room.
 */
export function runsSwitchReadDraft(
  running: Iterable<RoomHandoff>,
  sessionId: string,
  isSeat: (seat: [roomId: string, authorId: string, sessionId: string]) => boolean
): boolean {
  for (const handoff of running) {
    if (handoff.admission.switchRead !== true || handoff.postedEntryId !== undefined) continue;
    if (isSeat([handoff.roomId, handoff.authorId, sessionId])) return true;
  }
  return false;
}

/** {@link draftReadThroughSwitch}, failing closed: a check that throws says a read was let through. */
function letReadThrough(sessionId: string, agentPath: string | undefined): boolean {
  try {
    return draftReadThroughSwitch(sessionId, agentPath);
  } catch {
    return true;
  }
}

/** Record that a marked draft went to the room chat alone, never posted for it (spec §5.3). */
function recordStandInRefused(handoff: RoomHandoff): void {
  const turn = {
    sessionId: handoff.admission.callerSessionId,
    agentPath: handoff.admission.agentPath,
  };
  recordMarkRefused(turn, 'rooms.post', 'room-stand-in', 'rerouted');
}

/**
 * Whether this hand-off may ever be posted for its room chat, decided at acceptance. A draft from
 * a chat that read outside words may be, in a room where everyone is the team (spec `fewer-asks`
 * §8.1); {@link postForBusySeat} asks that again when the stand-in is due.
 *
 * @param core - The room service's shared state, to read who is in the room now.
 * @param handoff - The hand-off just admitted.
 * @param acceptedAt - When it was accepted; the room chat's wait counts from here.
 * @returns The stand-in's window and the room as the drafting chat had read it, or why none.
 */
export function standInFor(
  core: RoomCore,
  handoff: RoomHandoff,
  acceptedAt: number
): HandoffStandIn {
  // Conservative evidence marks a chat as outside-marked because nothing was recorded; say that.
  if (handoff.admission.wordEvidence !== 'recorded') return { refused: 'unconfirmed' };
  // A read the "Outside text" switch let through counts too: a post for a room with someone
  // outside the team in it is an outside send, which the switch never lifts (fewer asks D9).
  const marked =
    marksOfCarry(handoff.carried).outsider === true ||
    draftReadThroughSwitch(handoff.admission.callerSessionId, handoff.admission.agentPath);
  if (marked && !roomIsTeamOnly(core, handoff.roomId) && !ownRoomDraft(handoff)) {
    recordStandInRefused(handoff);
    return { refused: 'outside-words' };
  }
  const freshThroughSeq = chatSeenThroughSeq(handoff.admission.callerSessionId, handoff.roomId);
  if (freshThroughSeq === undefined) return { refused: 'unread' };
  return {
    until: Math.min(acceptedAt + HANDOFF_SEAT_WAIT_MS, handoff.waitDeadlineAt),
    freshThroughSeq,
    ...(marked ? { marked: true as const } : {}),
  };
}

/**
 * Record that the room chat declined a hand-off because its turn read words from outside the team
 * (spec `fewer-asks` §5.3): its post was never made.
 *
 * @param handoff - The hand-off the room chat declined.
 */
export function recordSeatMarkDecline(handoff: RoomHandoff): void {
  const turn = { sessionId: handoff.ownedSeatSessionId, agentPath: handoff.admission.agentPath };
  recordMarkRefused(turn, 'rooms.post', 'room-seat-decline', 'declined');
}

/** Whether a post landed in the room after the draft's floor, other than this chat's own. */
function roomMovedOn(core: RoomCore, handoff: RoomHandoff, freshThroughSeq: number): boolean {
  const since = core.store.listEntries(handoff.roomId, {
    afterSeq: freshThroughSeq,
    limit: CURRENCY_SCAN,
  });
  const drafter = handoff.admission.callerSessionId;
  const posted = since.some(
    (entry) => entry.kind === 'post' && postedFor.get(entry.id) !== drafter
  );
  return posted || since.length === CURRENCY_SCAN;
}

/** Why the stand-in refused, or `kept` for an error it can't name: the room chat still has it. */
function refusalOf(error: unknown): StandInResult {
  const code = error instanceof RoomError ? error.code : undefined;
  if (code === 'TURN_WAS_STOPPED') return { posted: false, reason: 'somebody stopped it.' };
  if (code === 'ROOM_ARCHIVED') return { posted: false, reason: 'the room is archived.' };
  if (code === 'ROOM_NOT_FOUND' || code === 'MEMBER_NOT_FOUND')
    return { posted: false, reason: GONE };
  return { kept: true };
}

/** Whether a pause holds this agent, read by its home and, as a second guard, by its room chat. */
function paused(handoff: RoomHandoff): boolean {
  const pauses = agentPause();
  if (!pauses) return false;
  const forAgent = handoff.admission.agentPath;
  return (
    pauses.pausedAgentOfTurn({ forAgent }) !== undefined ||
    pauses.pausedAgentOfSession(handoff.ownedSeatSessionId, () => forAgent) !== undefined
  );
}

/**
 * Post a hand-off for its busy room chat, keep it for that chat, or say why not. Synchronous end
 * to end, so nothing else can move the hand-off's record between the checks and the post. Every
 * throw is caught: a named refusal declines it, and anything else keeps it for the room chat.
 *
 * @param core - The room service's shared state.
 * @param port - The posting door.
 * @param handoff - The hand-off whose room chat did not take it in time.
 * @param owner - Its target check and the notice it posts with.
 * @returns How it ended; a refusal leaves the record for the caller to decline.
 */
export function postForBusySeat(
  core: RoomCore,
  port: SeatStandInPort,
  handoff: RoomHandoff,
  owner: StandInOwner
): StandInResult {
  const scope = handoff.standIn;
  if (scope === undefined || 'refused' in scope) return { kept: true };
  const outbox = core.store.handoffOutbox;
  const dispatchId = newDispatchId();
  try {
    const room = core.store.getRoom(handoff.roomId);
    if (room === null || room.archived) return { posted: false, reason: 'the room is archived.' };
    // A pause holds every turn of the agent's, and this post speaks for one (M2).
    if (paused(handoff)) return { posted: false, reason: 'it is paused.' };
    if (!owner.targetCurrent()) return { posted: false, reason: GONE };
    // Somebody outside the team joined since acceptance: the room chat alone may post it now,
    // unless the same-room reply rule lets it through, which its post's record then says.
    const ownRoom = scope.marked === true && !roomIsTeamOnly(core, handoff.roomId);
    if (ownRoom && !ownRoomDraft(handoff)) {
      recordStandInRefused(handoff);
      return { kept: true, outsideMember: true };
    }
    if (roomMovedOn(core, handoff, scope.freshThroughSeq)) return { kept: true };
    const now = Date.now();
    const row = outbox.readOwned(handoff.id, handoff.authorId);
    if (row?.state === 'queued') {
      outbox.claimQueued(handoff.id, handoff.envelopeJson, now, () => {
        if (!owner.targetCurrent()) throw new Error('Handoff target changed before its claim.');
      });
    } else if (row?.state !== 'preparing' && row?.state !== 'running') {
      return { posted: false, reason: NOT_POSTED };
    }
    outbox.markRunning(handoff.id, dispatchId, now);
    const rendered = renderPostedHandoff(
      handoff,
      { text: handoff.draft },
      sharedFromIn(core, handoff)
    );
    // The agent the hand-off was for is the post's author and the viewer (G8a, a named author).
    const viewer = authorRoomViewer(
      roomAuthorFactsById(core.authors, handoff.authorId),
      roomWorkSpace()
    );
    const { callerSessionId, agentPath } = handoff.admission;
    const verdict = ownRoom
      ? { sessionId: callerSessionId, agentPath, roomId: handoff.roomId }
      : undefined;
    const entry = withOwnRoomReply(verdict, () =>
      port.post(
        handoff.roomId,
        viewer,
        {
          authorId: handoff.authorId,
          text: rendered.text,
          ...(rendered.replyTo !== undefined ? { replyTo: rendered.replyTo } : {}),
          sharedFrom: rendered.sharedFrom,
          vouching: [handoff.admission.callerSessionId, handoff.ownedSeatSessionId],
          carriedMarks: marksOfCarry(handoff.carried),
          dispatchId,
        },
        (entryId, tx, seq) => {
          if (!owner.targetCurrent()) throw new Error('Handoff no longer owns this post.');
          outbox.postedBinder(handoff.id, dispatchId, entryId, owner.postedNotice)(tx, seq);
        }
      )
    );
    postedFor.set(entry.id, handoff.admission.callerSessionId);
    if (postedFor.size > POSTED_FOR_MAX) postedFor.delete(postedFor.keys().next().value!);
    return { posted: true, entryId: entry.id };
  } catch (error) {
    // Server diagnostics stay in the local log, never in the shared reason.
    logger.warn('[rooms] a hand-off for a busy room chat was not posted', {
      roomId: handoff.roomId,
      authorId: handoff.authorId,
      cause:
        error instanceof RoomError ? error.code : error instanceof Error ? error.name : 'unknown',
    });
    return refusalOf(error);
  }
}

/**
 * Whether an author is the owner or an agent the owner made, member of a room or not, as a
 * team-only room judges its members: for someone an agent is about to bring into a room.
 *
 * @param record - The author's row.
 * @param isOwnerMadeAgent - The owner-made record, by agent id.
 */
export function isTeamAuthor(
  record: AuthorRecord,
  isOwnerMadeAgent: (agentId: string) => boolean
): boolean {
  return isTeamMember({ isOwnerMadeAgent }, record);
}

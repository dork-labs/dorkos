/**
 * Gathering a burst of messages into one turn, and holding the ones that land
 * while an agent is already working (room-participation spec §10.4, RP8).
 *
 * Before this existed, every message that addressed an agent was its own turn.
 * Three people typing at once bought three model calls that each answered a
 * third of the conversation, and a message that landed while the agent was
 * mid-turn bought nothing at all — it got an "it did not pick this up" notice
 * and waited for somebody else to say something before the agent ever saw it.
 *
 * Both are the same missing idea: **a turn answers a moment, not a message.**
 *
 * Four things about this module are load-bearing:
 *
 * 1. **The window opens once, and slides only inside a hard cap.** The first
 *    message for a `(room, agent)` pair sets a deadline `collectDebounceMs` out;
 *    in a DM later ones join without pushing it back. A channel adds a quiet
 *    window (DOR-3398, {@link ROOM_BURST_QUIET_MS}): its turn starts once the
 *    burst has been quiet that long, so each agent answers a burst once rather
 *    than its first line. A plain resetting timer would starve the answer for as
 *    long as the chatter lasted, which is the opposite of "collect, do not drop",
 *    so the slide stops at {@link ROOM_BURST_MAX_WAIT_MS} after the first message.
 *
 * 2. **A held collection is not a queue, and the difference is the claim.** An
 *    agent already mid-turn — in this room, or in another one that shares its
 *    checkout — keeps its collection parked until that turn's claim releases;
 *    nothing schedules it, nothing orders it against another agent, and no
 *    second turn is ever started beside the first. This domain has declined a
 *    scheduler twice (ADR 260726-170125) and still does: what is stored is what
 *    the agent has not read yet, which is a fact about the room rather than a
 *    plan about the future. One agent's own waiting rooms ARE ordered against
 *    each other — oldest first, promotable by the person — and that is ordering
 *    somebody's own unanswered messages, not arbitration between agents.
 *
 * 3. **A collection is keyed `(room, agent)` and NOT by thread**, so a burst can
 *    mix a thread reply with a channel post. The turn takes the scope of the
 *    message it answers — the newest one — and the rest reach it as
 *    `room_context.gathered`, scoped the same way. In one direction that is
 *    free: a channel turn's window is the whole room, thread replies included.
 *    In the other it is the loss DOR-1207 already bounds and DECLARES rather
 *    than hides — a thread turn reads its thread, and the top-level messages it
 *    did not show ride `channelTail` with `channelTailOmitted` saying how many
 *    did not fit (`room-context.ts`). That is why a gathered message outside
 *    this turn's scope is left OUT of `gathered` rather than promoted into it:
 *    a message the reply cannot reach is not one the reply owes an answer to.
 *    Gathering makes that case likelier, not new. A thread
 *    dimension on this key would remove it and was left out deliberately: it
 *    would split one person's half-second of typing into two turns, and the
 *    disclosure DOR-1207 built is exactly what makes the cheaper answer honest.
 *
 * 4. **A message survives losing its collection; a PENDING TURN does not.** The
 *    two halves of that are worth separating, because only the first is a
 *    guarantee.
 *
 *    The MESSAGE is safe. A collection is a marker of what the next turn is FOR
 *    — the messages themselves are committed room entries, and they stay behind
 *    the agent's read cursor until a turn is actually shown them, so the ambient
 *    window (spec §8.3) delivers them whenever the next turn runs. That is why
 *    dropping the oldest entry when a parked collection overflows costs only its
 *    MARKS — `arrivedDuringPrevTurn`, and the `gathered` heading that says the
 *    turn owes it an answer — rather than the line itself, and why a halt can
 *    drop every collection outright. The dropped line arrives as ambient
 *    background instead of as a question, which is the honest cost of a cap
 *    somebody set: it is still read, and it is no longer counted.
 *
 *    The pending TURN is process memory, and a restart loses it. Nothing here is
 *    persisted: a server that goes down holding a parked collection comes back
 *    with an unread message and no turn owed for it, so it is answered when the
 *    next post triggers that agent rather than on its own. That is the same
 *    exposure the claim map has (`room-trigger.ts`) and it is recorded in
 *    `.claude/rules/room-conduct.md`'s known gaps rather than worked around
 *    here — durability for this would be the scheduler this domain has declined
 *    twice, and it should be argued as one.
 *
 *    The third way a collection ends is neither: a message the guard refuses
 *    when the batch runs is DISCARDED on purpose, and visibly — see
 *    {@link import('./room-trigger').RoomTriggerDispatcher.chooseTrigger}.
 *
 * **From T10b the collection is a saved run** (spec turns-survive-restarts
 * §3.10). The first message for a `(room, agent)` pair saves a waiting run at
 * once, and each later one joins it (`RoomLine.addTrigger`), so a restart inside
 * the window loses nothing. What this module keeps is the rule for when that
 * run's turn may be let go ({@link collectDueAt}), which is exactly the window
 * above; the sweep that used to run collections is the turn port's worker, and
 * a collection held behind a busy agent is a run waiting on a slot.
 *

 * @module server/services/rooms/room-collect
 */
import type { Room, RoomEntry } from '@dorkos/shared/room-schemas';
import type { TriggerReason } from './addressing.js';
import type { EngagementWindow } from './engagement.js';

/**
 * How long a channel must be quiet before a gathered burst becomes a turn
 * (DOR-3398). Each new message for the agent pushes its deadline to this long
 * after that message, up to {@link ROOM_BURST_MAX_WAIT_MS}.
 */
export const ROOM_BURST_QUIET_MS = 20_000;

/**
 * The longest a channel burst can hold its turn back, counted from its first
 * message, however long the chatter goes on.
 */
export const ROOM_BURST_MAX_WAIT_MS = 60_000;

/** One message held for a turn, with the marks it carries into that turn. */
export interface CollectedTrigger {
  entry: RoomEntry;
  /** The depth the guard gave the entry. */
  depth: number;
  /** The engagement window the agent was in when the entry arrived, if any. */
  engaged: EngagementWindow | null;
  /** Whether it arrived while this room and member's own turn was running. */
  arrivedDuringTurn: boolean;
  /** Why selection picked the agent. */
  reason: TriggerReason;
}

/** What one `(room, agent)` pair has been asked and not yet answered: a waiting run's entries. */
export interface RoomCollection {
  room: Room;
  authorId: string;
  agentPath: string;
  displayName: string;
  /** Oldest first. */
  entries: CollectedTrigger[];
}

/** The live collection settings, read per message. */
export interface CollectWindow {
  /** `rooms.collectDebounceMs`: how long the first message waits for others. */
  debounceMs: number;
  /** A channel's quiet window ({@link ROOM_BURST_QUIET_MS} by default); 0 turns the slide off. */
  quietMs?: number;
  /** `rooms.collectMaxEntries`: how many messages one turn answers. */
  maxEntries: number;
}

/**
 * When a waiting run's turn may be let go, by the window: a DM's opens once,
 * `debounceMs` after its first message; a channel's waits for `quietMs` of quiet
 * after its newest, never longer than {@link ROOM_BURST_MAX_WAIT_MS} after its
 * first; and one that holds `maxEntries` messages goes at once.
 *
 * @param room - The room, for its kind.
 * @param window - The live collection settings.
 * @param at - When the first message arrived, and when the newest did, epoch ms.
 * @param count - How many messages the run holds now.
 * @returns The epoch ms the turn may be let go at.
 */
export function collectDueAt(
  room: Pick<Room, 'kind'>,
  window: CollectWindow,
  at: { first: number; newest: number },
  count: number
): number {
  // A setting that is not a number waits not at all, as a timer given one did.
  const ms = (value: number | undefined): number =>
    Number.isFinite(value) ? Math.max(0, value!) : 0;
  if (count >= Math.max(1, Number.isFinite(window.maxEntries) ? window.maxEntries : 1)) {
    return at.newest;
  }
  const debounce = ms(window.debounceMs);
  const quiet = room.kind === 'channel' ? ms(window.quietMs) : 0;
  const opening = at.first + (quiet > 0 ? Math.max(quiet, debounce) : debounce);
  if (quiet === 0) return opening;
  return Math.max(opening, Math.min(at.newest + quiet, at.first + ROOM_BURST_MAX_WAIT_MS));
}

/**
 * What a waiting run's collected messages become when it is let go: ambient
 * routing (the response gate) and the one entry a turn answers. Each function
 * is the body of a {@link RoomTriggerDispatcher} method of the same name,
 * which delegates to it with itself as `self`.
 *
 * @module server/services/rooms/room-trigger/batch-routing
 */
import type { AuthorKind, RoomEntry } from '@dorkos/shared/room-schemas';
import {
  routeAmbient,
  type RoutedEntry,
  type RoutingVerdict,
} from '../response-gate/routing-rules.js';
import { evaluateCascade, type CascadeDecision } from '../cascade-guard.js';
import { addresseesOf } from '../mentions.js';
import { type CollectedTrigger, type RoomCollection } from '../room-collect.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';

/**
 * Tier 1's verdict on one collection, or `null` to let it through.
 *
 * Weighed once, when the waiting run is let go (`waiting-runs.ts`), so the loop reads as
 * "decide, then account for the decision" — the accounting is three calls that
 * must all happen together, and burying them under four early returns is how
 * one of them gets missed.
 *
 * @param collection - The burst being weighed.
 * @param agentsIn - Per-room agent rosters memoised for this sweep.
 */
export function routeCollection(
  self: RoomTriggerDispatcher,
  collection: RoomCollection,
  agentsIn: Map<string, ReadonlySet<string>>
): NonNullable<RoutingVerdict> | null {
  const { room, authorId } = collection;
  if (!collection.entries.every((held) => held.reason === 'window')) return null;
  if (room.archived || self.deps.store.getMember(room.id, authorId) === null) return null;

  let agentMembers = agentsIn.get(room.id);
  if (!agentMembers) {
    const members = self.deps.store.listMembers(room.id);
    const records = self.deps.authors.getMany(members.map((member) => member.authorId));
    agentMembers = new Set(
      members
        .map((member) => member.authorId)
        .filter((memberId) => records.get(memberId)?.kind === 'agent')
    );
    agentsIn.set(room.id, agentMembers);
  }

  // ONE registry read for the whole burst. Every message's author, not the
  // roster's: a burst can carry a post by somebody who has since left, and a
  // kind that resolved to `system` because the row was not asked for would
  // read as "not an agent" and quietly stop two of the three rules firing.
  const kinds = self.deps.authors.getMany(collection.entries.map((held) => held.entry.authorId));
  return routeAmbient({
    agentAuthorId: authorId,
    agentMembers,
    entries: collection.entries.map((held) =>
      self.routedEntry(room.id, authorId, held.entry, kinds.get(held.entry.authorId)?.kind)
    ),
  });
}

/**
 * One collected message in the flat shape the routing rules take.
 *
 * The `answersThisAgent` lookup is the only store read here, it is one indexed
 * primary-key hit, and it is skipped entirely for the common case of a message
 * that answers nothing. An entry that cannot be found reads as `false`, which
 * is the conservative side: it can only stop a rule firing.
 *
 * @param roomId - The room.
 * @param agentAuthorId - The agent being judged.
 * @param entry - The committed message.
 * @param authorKind - Its author's kind, already resolved by the caller;
 *   `undefined` for a row that has vanished, which reads as `system` — the
 *   conservative side, since only an `agent` author can reach R2 or R3.
 */
export function routedEntry(
  self: RoomTriggerDispatcher,
  roomId: string,
  agentAuthorId: string,
  entry: RoomEntry,
  authorKind: AuthorKind | undefined
): RoutedEntry {
  const answersEntryId = entry.body.answersEntryId ?? null;
  const answered =
    answersEntryId === null ? null : self.deps.store.getEntryById(roomId, answersEntryId);
  return {
    entryId: entry.id,
    authorId: entry.authorId,
    authorKind: authorKind ?? 'system',
    // Who the message ASKS, not everyone it names: a cc delegates nothing and
    // obliges nobody (DOR-3401).
    mentions: addresseesOf(entry),
    answersEntryId,
    answersThisAgent: answered !== null && answered.authorId === agentAuthorId,
    answeredEntryMentionsThisAgent:
      answered !== null && addresseesOf(answered).includes(agentAuthorId),
  };
}

/**
 * Pick the newest message in a batch that the guard still allows, announcing
 * every newer one it refuses on the way past.
 *
 * **The guard is asked PER MESSAGE, and asking it once for the batch was a
 * real defect.** Its repeat rule counts a durable query, so a message collected
 * while a turn was in flight could not be judged against that turn's own post;
 * re-asking when the batch runs is what still terminates a two-agent
 * ping-pong. But a batch is not one message, and a verdict taken from the
 * newest entry alone is a verdict about the wrong thing: a person's direct
 * question, parked while the agent worked, was DISCARDED because an agent's
 * reply happened to join the batch behind it and the guard vetoed on that.
 * The person's question — a fresh cascade root at depth 0, which every rule
 * here allows — never ran, and nothing said so.
 *
 * So each message carries its own verdict, newest first, and the first one
 * that survives is what the turn answers. Three consequences are load-bearing:
 *
 * - **An agent-authored message can never veto a human-authored one.** That is
 *   the whole point of `deriveCascade`'s human carve-out: a person's message
 *   mints its own root at depth 0, so it is judged on its own terms and keeps
 *   them. The bug above was exactly this carve-out being lost by aggregation.
 * - **A refused message is left UNREAD.** The cursor advances only to the
 *   trigger, so anything above it is still in the next turn's ambient window
 *   rather than silently consumed by a turn that never saw it.
 * - **The refusal is visible**, damped per `(room, cascade, agent)` like every
 *   other guard refusal — including the one deliberate silence
 *   {@link RoomTriggerDispatcher.announceCascade} keeps, so a batch cannot
 *   become a way to spray the line §5.1.1 removed.
 *
 * @param collection - The batch being judged.
 * @returns The chosen message, its verdict and its index, or `null` when every
 *   message was refused — in which case the notices are already written.
 */
export function chooseTrigger(
  self: RoomTriggerDispatcher,
  collection: RoomCollection
): { held: CollectedTrigger; decision: CascadeDecision; index: number } | null {
  const { room, authorId, displayName } = collection;
  // Limits off in THIS room: nothing to re-ask. The newest message is the
  // trigger, and no notice is written because nothing was refused (see
  // {@link RoomTriggerDispatcher.selectCandidates} for the whole of it).
  const limits = self.cascadeLimitsFor(room.id);
  if (!limits) {
    const held = collection.entries.at(-1);
    if (!held) return null;
    return {
      held,
      decision: { allowed: true, depth: held.entry.cascadeDepth + 1 },
      index: collection.entries.length - 1,
    };
  }
  // One read per distinct cascade, not per message. A batch is usually one or
  // two exchanges, so this is a couple of indexed queries however long it is.
  const inCascade = new Map<string, ReadonlyMap<string, number>>();
  const turnsByAuthor = (root: string): ReadonlyMap<string, number> => {
    const known = inCascade.get(root);
    if (known) return known;
    const found = self.deps.store.turnsByAuthorInCascade(room.id, root);
    inCascade.set(root, found);
    return found;
  };
  for (let index = collection.entries.length - 1; index >= 0; index -= 1) {
    const held = collection.entries[index];
    const decision = evaluateCascade(
      authorId,
      {
        root: held.entry.cascadeRoot,
        depth: held.entry.cascadeDepth,
        turnsByAuthor: turnsByAuthor(held.entry.cascadeRoot),
      },
      limits
    );
    if (decision.allowed) return { held, decision, index };
    // Nothing here can double-announce: a message only reaches a collection
    // after the guard ALLOWED it, so this is the first refusal it can earn.
    self.announceCascade(room, held.entry, authorId, displayName, decision.reason);
  }
  return null;
}

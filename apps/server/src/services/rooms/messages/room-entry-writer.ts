/**
 * Everything a post does once the room and the writer's standing in it are
 * settled: the mentions, the cascade stamp, the row, the publish, and the
 * dispatch that follows it.
 *
 * Two very different callers agree on nothing else and share all of this — a
 * person or an agent posting into a room they belong to, and the inbound
 * bridge writing a message from somebody who is not on this machine at all.
 *
 * @module server/services/rooms/messages/room-entry-writer
 */
import type { TurnPermissionBound, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import {
  chainOriginOf,
  liveChainOriginOf,
  noteEntryHeldToDefault,
  noteEntryLevel,
  noteEntryMarks,
} from '../../core/turn-power/turn-levels.js';
import { carryRoomPostWords } from '../../core/turn-power/outside-words.js';
import { parseWriterSources } from '../../../lib/mark-sources/stored-mark-sources.js';
import { carryWriterChats } from '../limits/chain-origin.js';
import { postOriginOf } from '../limits/post-origins.js';
import { writerEverOutsideOf, writerSourcesOf } from '../limits/writer-sources.js';
import { landedPostOf } from '../limits/own-room-reply.js';
import {
  chatCarriesOutsideWords,
  chatReadSources,
  recordToPassOn,
} from '../../core/turn-power/chat-outside-words.js';
import { NO_MARKS, marksOfLevel, type TurnMarks } from '../../core/turn-power/turn-marks.js';
import { ulid } from 'ulidx';
import { roomEntries, type DbTransaction } from '@dorkos/db';
import { and, eq } from 'drizzle-orm';
import type {
  Room,
  RoomAttachment,
  RoomEntry,
  RoomMoment,
  RoomSharedFrom,
} from '@dorkos/shared/room-schemas';
import type { ForwardVia } from '@dorkos/shared/chat-messages';
import { markCc } from '@dorkos/shared/mention-addressing';
import { logger } from '../../../lib/logger.js';
import { reportMessageSent } from '../../../lib/telemetry-events/product-events.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import type { BridgeStore } from '../../relay/chat-bridge/bridge-store.js';
import {
  isExternalNaturalKey,
  type AuthorRecord,
  type AuthorRegistry,
  type ExternalAuthorIdentity,
} from '../author-registry.js';
import { deriveCascade } from '../cascade-guard.js';
import type { RoomLimitsResolver } from '../limits/room-limits.js';
import { resolveAddressing } from '../mentions.js';
import type { RoomCore } from '../service/room-core.js';
import { RoomError } from '../room-errors.js';
import type { RoomMessageNotifier } from './room-message-notifier.js';
import type { RoomPublisher } from '../service/room-publisher.js';
import type { RoomRoster } from '../room-roster.js';
import type { PostTrigger, PostedEntry } from '../service/room-service-deps.js';
import type { RoomMirrorWritePolicy } from '../service/room-service-deps.js';
import type { RoomStore } from '../room-store.js';
import type { RoomDispatchSummary } from '../service/room-trigger-deps.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';

/**
 * Resolve the two thread pointers an entry is written with.
 *
 * **This is where the one-level rule lives, and it is the whole of it**
 * (ADR 260728-022013). The schema permits `parent_entry_id` to name a reply;
 * the service refuses to write one, on the same reasoning 260726-170125 gave
 * and every surveyed product shares. So the depth ceiling is a policy a later
 * ADR can revisit by changing the `if` below — not a shape a migration would
 * have to undo. Opening a second level means deriving
 * `threadRootEntryId = parent.threadRootEntryId ?? parent.id` here instead of
 * throwing; nothing else in the schema has an opinion.
 *
 * Refusing beats flattening: a reader who thought they had branched twice and
 * got one branch has been lied to.
 *
 * @param store - The room table, for resolving the entry being replied to.
 * @param roomId - The room the entry is being written into.
 * @param replyTo - The entry it answers, or undefined for a top-level entry.
 * @returns The `parentEntryId` / `threadRootEntryId` pair to persist.
 */
export function threadPointers(
  store: RoomStore,
  roomId: string,
  replyTo: string | undefined
): { parentEntryId: string | null; threadRootEntryId: string | null } {
  if (replyTo === undefined) return { parentEntryId: null, threadRootEntryId: null };
  // Scoped to this room, so an entry id from a room the caller can see cannot
  // pull a reply into a conversation it does not belong to.
  const root = store.getEntryById(roomId, replyTo);
  if (!root) throw new RoomError('ENTRY_NOT_FOUND', 'No such entry in this room');
  if (root.threadRootEntryId !== null) {
    throw new RoomError('NESTED_THREAD', 'A thread reply cannot hang off another reply');
  }
  return { parentEntryId: root.id, threadRootEntryId: root.id };
}

/** A message that arrived from somebody outside this machine. */
export interface RoomExternalPostInput {
  /**
   * Who wrote it, on which platform, through which bot. Never `null`: a
   * message with no resolvable platform user id gets no author at all and is
   * dropped by the caller before it reaches here (§4.1).
   */
  identity: ExternalAuthorIdentity;
  /** What they wrote, exactly as they wrote it. */
  text: string;
  /** The entry this answers, when the platform said so. */
  replyTo?: string;
  /**
   * One extra `@`-name for the bound agent, from the platform's own bot handle
   * (`getMe().username`, §5.4). Threaded to
   * {@link RoomRoster.addressingCandidates} so `@botusername` resolves to the
   * agent; `ingest` rewrites nothing, and this never touches the stored text.
   */
  mentionAugment?: { agentPath: string; names: readonly string[] };
  /**
   * Runs inside the entry's OWN transaction, handed the committed entry's id.
   * This is what makes §5.2 step 6 — the inbound external ref — atomic with the
   * entry write (A5.6: both rows or neither), since `better-sqlite3` is
   * synchronous and the ref shares this transaction.
   */
  recordRef?: (entryId: string, tx: DbTransaction) => void;
}

/**
 * What a post's author hands on to the turns it starts: the level its turn ran
 * at; `'runtime-default'`, a hold to the runtime's default (a post from the network,
 * DOR-3037); or only marks when the level is unknown (DOR-3107), which may
 * carry that hold too (an unverified agent's post from the network). A hold only
 * ever lowers: a held post is never read as the owner's own circle.
 */
export type PostAuthorBound = TurnPermissionBound | { marks: TurnMarks; heldToDefault?: true };

/**
 * What a person's post hands on to the turns it starts, as `RoomService.post`
 * takes it: `'runtime-default'` from the network (DOR-3037), or marks kept on its row
 * in the insert's own transaction, with that hold beside them from the network. A
 * mini app's reply carries the outsider mark (DOR-3017).
 */
export type PersonPostBound = 'runtime-default' | { marks: TurnMarks; heldToDefault?: true };

/**
 * The bound `RoomService.post` hands its post. A post from an agent named by a
 * header nothing verifies is kept as an outsider's (DOR-3107; trust first
 * covers only a verified own agent's unknown marks), with any marks and network
 * hold it came with, so neither reading can loosen the other.
 *
 * @param unverifiedAgent - The post is from an agent nothing verified.
 * @param bound - What the post came with.
 */
export function postAuthorBound(
  unverifiedAgent: boolean,
  bound?: PersonPostBound
): PostAuthorBound | undefined {
  if (!unverifiedAgent) return bound;
  const kept =
    bound === 'runtime-default' ? { marks: NO_MARKS, heldToDefault: true as const } : bound;
  return { ...kept, marks: { ...kept?.marks, outsider: true } };
}

/** The shared write half of every post that reaches a room's log. */
export class RoomEntryWriter {
  private readonly roomAudience: RoomCore['roomAudience'];
  private readonly store: RoomStore;
  private readonly authors: AuthorRegistry;
  private readonly roster: RoomRoster;
  private readonly bridges: BridgeStore;
  private readonly triggers: RoomTriggerDispatcher;
  /** What bounds automatic replies in one room. Read per write. */
  private readonly limitsFor: RoomLimitsResolver;
  private readonly mirrorWrites: RoomMirrorWritePolicy | undefined;
  /** Who is the team, for the origin a post is saved with. */
  private readonly team: Pick<RoomCore, 'isOwnerAuthor' | 'isOwnerMadeAgent'>;

  constructor(
    core: RoomCore,
    private readonly publisher: RoomPublisher,
    private readonly notifier: RoomMessageNotifier
  ) {
    this.roomAudience = core.roomAudience;
    this.store = core.store;
    this.authors = core.authors;
    this.roster = core.roster;
    this.bridges = core.bridges;
    this.triggers = core.triggers;
    this.limitsFor = core.limitsFor;
    this.mirrorWrites = core.mirrorWrites;
    this.team = core;
  }

  /**
   * Write a message that arrived from somebody outside this machine, minting
   * their author on their first message and joining them to the roster in the
   * SAME transaction as that message (chats-as-channels spec §4.1–§4.2).
   *
   * The seam the inbound bridge calls. It exists rather than the bridge calling
   * {@link RoomService.post} because three of this path's properties have no
   * expression in that one:
   *
   * - **The author is minted from a platform identity, not supplied.** Nothing
   *   outside this machine may name an author id, and the identity it IS keyed
   *   on is address-free (`external-authors.ts`).
   * - **Membership is lazy.** A bridged group of two hundred projects a roster
   *   row per person who has SPOKEN, never one per person who exists (§4.2).
   *   `post` would refuse the first message of every one of them.
   * - **The join is atomic with the message.** A log holding a post from
   *   somebody its roster says was never in the room is a record that
   *   contradicts itself, and the room log is the audit trail this whole
   *   feature offers in exchange for letting strangers reach a model (§9.4).
   *
   * **Bridged rooms only.** An external author in an ordinary room would be a
   * stranger in the operator's private conversation, so the bridge row is
   * checked here rather than trusted from the caller — the same
   * refuse-before-doing shape the create path takes.
   *
   * They join by the room's own seed, which for a person is
   * `seedResponseMode`'s inert default: nothing ever auto-triggers a human, so
   * the column is a stored enum value rather than a claim about behaviour.
   *
   * @param roomId - The bridged room the chat projects into.
   * @param input - The message and its platform identity; see
   *   {@link RoomExternalPostInput}, which documents each field.
   * @returns The committed entry, the author it was written as, and whether
   *   this message is what put them on the roster.
   */
  postExternal(
    roomId: string,
    input: RoomExternalPostInput
  ): { entry: RoomEntry; author: AuthorRecord; joined: boolean } {
    const room = this.store.getRoom(roomId);
    if (!room) throw new RoomError('ROOM_NOT_FOUND', 'No such room');
    if (room.archived) throw new RoomError('ROOM_ARCHIVED', 'This room is archived');
    const bridge = this.bridges.findBridgeByRoom(roomId);
    if (!bridge || bridge.archivedAt !== null) {
      throw new RoomError(
        'NOT_A_BRIDGED_ROOM',
        'Only a room bridged to an external chat can hold a message from outside this machine'
      );
    }

    const author = this.authors.resolveExternal(input.identity);
    const joining = this.store.getMember(roomId, author.id) === null;
    const entry = this.writePost(
      room,
      { authorId: author.id, text: input.text, replyTo: input.replyTo },
      joining
        ? (tx) => void this.store.addMember(this.roster.externalJoin(room, author), tx)
        : undefined,
      { mentionAugment: input.mentionAugment, recordRef: input.recordRef }
    );
    // After the commit, never inside it: a broadcast is not rolled back, and a
    // roster event for a join that failed would leave every open cockpit
    // showing a member the database does not have.
    if (joining)
      eventFanOut.broadcast(
        'room_member_added',
        { roomId, authorId: author.id },
        this.roomAudience(roomId)
      );
    return { entry, author, joined: joining };
  }

  /**
   * Everything a post does once the room and the writer's standing in it have
   * been settled — shared by {@link RoomService.post} and
   * {@link RoomService.postExternal}, which settle those two things very
   * differently and agree on nothing else.
   *
   * @param room - The room, already resolved and known un-archived.
   * @param input - The post itself.
   * @param within - Extra writes to run inside the entry's own transaction,
   *   strictly BEFORE the entry is inserted, so the membership exists for the
   *   whole life of the entry and a crash can never leave a log holding a post
   *   from somebody its roster says was never in the room (chats-as-channels
   *   §4.2). Passed straight through to {@link RoomStore.appendEntry}.
   * @param opts.mentionAugment - Extra `@`-names for the bound agent, threaded to
   *   {@link RoomRoster.addressingCandidates} (chats-as-channels §5.4). Only a
   *   bridged inbound message carries one.
   * @param opts.recordRef - Runs inside the SAME transaction as the entry write,
   *   handed the entry's id once it is known — the inbound external ref (§5.2
   *   step 6), made atomic with the entry it names (A5.6). Composed with
   *   `within` rather than replacing it, so a first message both joins its author
   *   and records its ref in one transaction.
   * @param opts.bind - Runs inside the same transaction too, but on the far side
   *   of the insert — {@link RoomStore.appendEntry}'s `bind` hook, handed the
   *   entry's id. It is separate from `recordRef` rather than folded into it
   *   because the two want opposite orderings: a bridge ref has no foreign key
   *   and may be written first, while binding a `room_attachments` row points a
   *   foreign key AT the entry and fails with `FOREIGN KEY constraint failed`
   *   unless the entry is already there.
   */
  writePost(
    room: Room,
    input: {
      authorId: string;
      text: string;
      sessionId?: string;
      trigger?: PostTrigger;
      replyTo?: string;
      moment?: RoomMoment;
      answersEntryId?: string;
      mentions?: readonly string[];
      via?: ForwardVia;
      standInDispatchId?: string;
      sharedFrom?: RoomSharedFrom;
      recordOf?: readonly (string | undefined)[];
    },
    within?: (tx: DbTransaction) => void,
    opts?: {
      mentionAugment?: { agentPath: string; names: readonly string[] };
      recordRef?: (entryId: string, tx: DbTransaction) => void;
      bind?: (entryId: string, tx: DbTransaction, seq: number) => void;
      attachments?: RoomAttachment[];
      /**
       * The level the author's turn ran at, from `postLevelFor`, kept with the
       * post so the turns it starts are held to it. Only a tool post a verified
       * session made carries one; never derived from `input.sessionId`, which a
       * request body can name. `'runtime-default'` holds the turns to the
       * runtime's default: a person's post from the network (DOR-3037).
       */
      authorLevel?: PostAuthorBound;
      /**
       * The verified chats that wrote a tool post: when one had read outside words, the post
       * carries them to the turn it wakes (DOR-4023). Never `input.sessionId`, for the reason
       * above.
       */
      carryWordsFrom?: readonly (string | null | undefined)[];
    }
  ): PostedEntry {
    const roomId = room.id;

    // Provenance follows the TURN, not the call — and where there is no turn,
    // who is writing decides, never the shape of the call. An agent can post
    // here directly (`POST /api/rooms/:id/entries` carries no trigger), both
    // while its turn runs and from a shell with nothing in flight at all;
    // `deriveCascade` refuses a fresh cascade to either. Only a human resets the
    // count, which is what spec §6 says and what the setting's own docs promise.
    const author = this.authors.getById(input.authorId);
    // A hand-off posted for a busy room chat is its own turn (DOR-4252): rooted at itself at the
    // ceiling, under its own dispatch, never inside the live turn it does not belong to.
    const standIn = input.standInDispatchId;
    const trigger =
      input.trigger ?? (standIn ? undefined : this.triggers.activeTurnFor(input.authorId));

    // WHICH TURN wrote this, which is a different question from which cascade it belongs to
    // (DOR-1434). The dispatcher hands its own id down with the trigger it delivers under; every
    // other write inside a turn (the progress notes an agent posts through the rooms tool, an
    // aside turn's `post_to_room` writes included) is found by asking the claim held on THIS
    // room. Anything with no turn behind it stamps `null` and costs one turn on its own.
    //
    // Two writes that look like they belong to a turn and honestly do not. The welcome-back
    // greeter's own posts (the status line, and the offer it posts once the aside turn's claim is
    // released) are the greeter speaking for an agent, with no claim held. And a cross-room
    // `post_to_room`: the lookup is keyed on the room the entry lands in, so a note from a turn in
    // room A holds no claim in B and counts as one message there. Both are accepted rather than
    // overlooked: see the DOR-1434 amendment on ADR 260823-000217.
    const dispatchId =
      standIn ?? input.trigger?.dispatchId ?? this.triggers.dispatchFor(roomId, input.authorId);

    // Resolved ONCE, here, and both halves of the answer are kept: who this message reached, and
    // who it named but could not reach because that member's agent is gone. The second half is
    // what stops a released name becoming a silent one (ADR 260801-003051) — the dispatcher writes
    // the room's answer to it below.
    const candidates = this.roster.addressingCandidates(roomId, opts?.mentionAugment);
    const addressed = resolveAddressing(input.text, candidates);
    // Who the WRITER addressed, when the writer resolved it themselves rather
    // than typing an `@`. Only the `CommunityAdapter` port supplies this — its
    // `post` carries `mentions` and its entry carries them back, because
    // `responseMode: 'mention-only'` is unusable otherwise — and it is unioned
    // with what the text resolved to rather than replacing it.
    const mentions = withCallerMentions(addressed.mentions, input.mentions, candidates.live);
    const id = ulid();
    // Derived solely from persisted mirror/enrollment state. A local agent's
    // mirrored output is durable pending delivery, never a new inbound prompt.
    const mirrorWrite =
      this.mirrorWrites?.prepare(room, input.authorId, {
        parentEntryId: input.replyTo ?? null,
        attachmentIds: (opts?.attachments ?? []).map((attachment) => attachment.id),
      }) ?? null;
    // The ref write shares the entry's transaction, so both land or neither does
    // (§5.2, A5.6). Composed with `within` — a bridged first message both joins
    // its author (`within`) and records its inbound ref (`recordRef`) in the one
    // transaction — and built only when there is something extra to run, so an
    // ordinary post pays nothing.
    const recordRef = opts?.recordRef;
    const transactional =
      within || recordRef
        ? (tx: DbTransaction) => {
            within?.(tx);
            recordRef?.(id, tx);
          }
        : undefined;
    // The far side of the insert, and deliberately not folded into
    // `transactional` above — see `opts.bind`. Built only when there is one, so
    // an ordinary post pays nothing here either.
    const bindAfterInsert = opts?.bind;
    // Marks kept without a level (an unverified caller's, or an unknown
    // sender's) are written in the insert's own transaction (DOR-3107): a post
    // whose marks could not be written must not land and read as trusted later.
    // A post held to the default (a person's or an agent's from the network,
    // DOR-3037) says so on its row the same way, so the hold outlives a restart.
    const kept = opts?.authorLevel;
    const keptMarks = typeof kept === 'object' && 'marks' in kept ? kept.marks : undefined;
    const held =
      kept === 'runtime-default' ||
      (typeof kept === 'object' && 'marks' in kept && kept.heldToDefault === true);
    // A post written from a chat that had read outside words is kept with the outsider mark
    // itself (DOR-4587): an agent relaying a mini app's or a stranger's ask hands it on as their
    // words, on its row, so the turn it wakes is marked even after a restart. A chat a stranger
    // started (a Telegram chat) counts too, not only its room turns (DOR-4029). Written in the
    // insert's own transaction (DOR-4593), so a crash can never leave the row unmarked.
    const carries =
      opts?.carryWordsFrom?.some(
        (id) => typeof id === 'string' && id !== '' && chatCarriesOutsideWords(id)
      ) === true;
    const level = typeof kept === 'object' && !('marks' in kept) ? kept : undefined;
    const rowMarks: TurnMarks | undefined = !carries
      ? (keptMarks ?? (level?.outsider === true ? marksOfLevel(level) : undefined))
      : keptMarks
        ? { ...keptMarks, outsider: true }
        : level !== undefined
          ? marksOfLevel({ ...level, outsider: true })
          : { outsider: true };
    // Where the writer chats' words came from (spec `fewer-asks` §8.2.1), kept on the row in the
    // same transaction, so a reader after a restart still gets them; `null` reads as unknown.
    const writerSources = writerSourcesOf(
      {
        ...(opts?.carryWordsFrom ? { carryWordsFrom: opts.carryWordsFrom } : {}),
        standIn: standIn !== undefined,
        fromOutside:
          input.via !== undefined || (author != null && isExternalNaturalKey(author.naturalKey)),
      },
      chatReadSources
    );
    // And what those chats' saved records named, for its readers' own: it marks nobody.
    const writers = { carryWordsFrom: opts?.carryWordsFrom, recordOf: input.recordOf };
    const writerEverOutside = writerEverOutsideOf(writers, recordToPassOn);
    // Who started the chain it belongs to (DOR-5645), kept the same way.
    const chainOrigin = postOriginOf(
      {
        author,
        owner: author != null && this.team.isOwnerAuthor(author.id),
        fromOutside: input.via !== undefined || keptMarks?.outsider === true,
        held,
        standIn: standIn !== undefined,
        ...(opts?.carryWordsFrom ? { writers: opts.carryWordsFrom } : {}),
      },
      chainOriginOf,
      this.team.isOwnerMadeAgent
    );
    const bindTransactional = (tx: DbTransaction, seq: number) => {
      bindAfterInsert?.(id, tx, seq);
      mirrorWrite?.enqueue(id, tx);
      tx.update(roomEntries)
        .set({
          chainOrigin,
          ...(rowMarks ? { turnMarks: JSON.stringify(rowMarks) } : {}),
          ...(held ? { heldToDefault: true } : {}),
          ...(writerSources !== null ? { writerSources } : {}),
          ...(writerEverOutside !== null ? { writerEverOutside } : {}),
        })
        .where(and(eq(roomEntries.roomId, roomId), eq(roomEntries.id, id)))
        .run();
    };
    const entry = this.store.appendEntry(
      {
        roomId,
        id,
        authorId: input.authorId,
        kind: 'post',
        // The milestone rides beside the words, never instead of them: a moment
        // a client cannot read is a blank line in the feed.
        body: {
          text: input.text,
          ...(input.moment && { moment: input.moment }),
          ...(input.answersEntryId !== undefined && { answersEntryId: input.answersEntryId }),
          ...(input.via && { via: input.via }),
          ...(input.sharedFrom && { sharedFrom: input.sharedFrom }),
        },
        mentions,
        // The per-occurrence positions of the mentions THE TEXT names, resolved
        // in the SAME pass and stored beside them so the client draws pills
        // without ever re-parsing the body (`.claude/rules/room-conduct.md`). A
        // caller-resolved mention has no occurrence to point at, so it has no
        // span — which is the honest encoding of "addressed, but not written".
        // In a channel, a mention that follows `cc` on its line is marked `cc`:
        // it copies its author in and wakes nobody (DOR-3453). A DM keeps its
        // own rule, where a person's message is for everyone in it.
        mentionSpans:
          room.kind === 'channel' ? markCc(input.text, addressed.spans) : addressed.spans,
        sessionId: input.sessionId ?? null,
        dispatchId: dispatchId ?? null,
        ...threadPointers(this.store, roomId, input.replyTo),
        ...deriveCascade(id, {
          trigger,
          // An author row that has vanished is treated as an agent — the
          // conservative read, since the only thing this decides is whether the
          // writer may reset a spend limit.
          authorKind: author?.kind ?? 'agent',
          maxAgentDepth: this.limitsFor(roomId).maxAgentDepth,
        }),
        createdAt: new Date().toISOString(),
      },
      transactional,
      bindTransactional
    );

    // The author's turn's level, kept with the post BEFORE anything it triggers is dispatched: a
    // turn it starts runs no looser than the one that wrote it (`trusted-by-default-flip` §4). A
    // level, or only marks when it is unknown (DOR-3107); a hold to the default (DOR-3037) sits
    // beside the marks, never instead. The carried outsider mark is kept in memory the same way.
    if (held) noteEntryHeldToDefault(entry.id);
    if (keptMarks) {
      noteEntryMarks(entry.id, carries ? { ...keptMarks, outsider: true } : keptMarks, roomId);
    } else if (carries) {
      if (level !== undefined && !held)
        noteEntryLevel(entry.id, { ...level, outsider: true }, roomId);
      else noteEntryMarks(entry.id, { outsider: true }, roomId);
    } else if (!held) noteEntryLevel(entry.id, kept as TurnPermissionLevel | undefined, roomId);
    // Record only's reads carry too (`chatCarriesOutsideWords`), as a marked turn's would.
    if (opts?.carryWordsFrom)
      carryRoomPostWords(
        entry.id,
        opts.carryWordsFrom,
        (id) => chatCarriesOutsideWords(id),
        landedPostOf(entry)
      );
    carryWriterChats(
      entry.id,
      opts?.carryWordsFrom,
      standIn !== undefined,
      liveChainOriginOf,
      parseWriterSources(writerSources)
    );
    this.publisher.publishEntry(entry, opts?.attachments ?? []);
    // Anonymous usage (DOR-5002): a person's or an agent's post, never a system line or moment.
    if (author && author.kind !== 'system' && !input.moment) {
      const external = isExternalNaturalKey(author.naturalKey);
      const surface = author.kind === 'agent' ? 'agent' : external ? 'chat-app' : 'app';
      reportMessageSent(surface, (opts?.attachments?.length ?? 0) > 0);
    }
    // Never on the transaction, never before the entry is durable: a notification must never delay
    // or fail the post that produced it (as the dispatch try/catch below).
    this.notifier.notifyRoomMessage(room, entry, author, mentions);
    // Trigger-only, both ways: the post reaches its readers now, and whoever it addresses answers
    // on their own schedule. Deliberately not awaited — the HTTP 202 must not wait on a model
    // call, and the reply arrives on the same SSE stream as everything else when it comes.
    //
    // **A committed post must never fail because dispatching from it did.** The entry above is
    // written, published and gone; `dispatch` runs its target selection SYNCHRONOUSLY, so anything
    // it throws — a SQLite write under contention, most plausibly — surfaced at the route as a 500
    // for a message that is sitting in the log. Losing the replies to it is bad and visible in
    // the room; losing the message is worse and looks like a broken product.
    //
    // What it hands back is the same synchronous decision it has always made, now said out loud:
    // who the message reached, and who it reached and will not be answered by. A throw leaves
    // that unanswerable, so the caller is told nothing rather than "nobody"; the post stands.
    let dispatch: RoomDispatchSummary | null = null;
    try {
      if (!mirrorWrite) dispatch = this.triggers.dispatch(room, entry, addressed.unreachable);
    } catch (err) {
      logger.error('[rooms] a committed post could not be dispatched from', {
        roomId,
        entryId: entry.id,
        authorId: input.authorId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return { ...entry, dispatch };
  }
}

/**
 * Union the mentions a caller resolved for itself with the ones the message
 * text names.
 *
 * Only the `CommunityAdapter` port supplies the first kind: its `post` carries
 * `mentions` and its entry carries them back, and the port says why — a
 * `responseMode: 'mention-only'` member cannot be reached without it. A caller
 * that has already resolved who it addressed is exactly the case a text scan
 * cannot cover, because there may be no `@` in the message at all.
 *
 * **The bound is MEMBERSHIP of this room, and the parameter name is the honest
 * one.** `candidates.live` is every member whose author row still exists — not
 * every member an `@` can reach. The two differ by exactly one population: a
 * member whose agent is gone stays in `live` carrying an EMPTY name list, so it
 * claims no name and no typed `@` resolves to it (ADR `260801-003051`, and
 * `rosterMentionCandidates` is where the release happens). Supplying that
 * member's id here DOES address them, where typing their old handle no longer
 * does. That is a superset of the text path and it is the right one: the
 * question a supplied id asks is "is this somebody in this room", and the
 * released-name machinery exists to stop a NAME silently changing hands, not to
 * make a member unaddressable by the id a caller already holds.
 *
 * What the filter is actually for is the other thing entirely: without it a
 * caller could name a member of a room it cannot see and have this room deliver
 * to them. An id outside the room is dropped rather than refused, exactly as an
 * unresolvable `@name` is — it is not an error, it is a name this room has
 * nobody for.
 *
 * @param resolved - What the text named, in the order it named them.
 * @param supplied - What the caller resolved, if anything.
 * @param live - This room's members, as `rosterMentionCandidates` reports them.
 */
function withCallerMentions(
  resolved: readonly string[],
  supplied: readonly string[] | undefined,
  live: readonly { authorId: string }[]
): string[] {
  if (!supplied?.length) return [...resolved];
  const addressable = new Set(live.map((candidate) => candidate.authorId));
  const merged = [...resolved];
  for (const authorId of supplied) {
    if (!addressable.has(authorId) || merged.includes(authorId)) continue;
    merged.push(authorId);
  }
  return merged;
}

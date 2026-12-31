import type { DbTransaction } from '@dorkos/db';
/**
 * Posting into a room: the guarded write a person or an agent reaches, the
 * agent's own `post_to_room`, and the files a post may carry.
 *
 * Both public paths land in the same {@link RoomEntryWriter.writePost}, which
 * is the design: `post_to_room` is `post` with three refusals added and
 * nothing removed, so it can only ever be narrower.
 *
 * @module server/services/rooms/messages/room-posting
 */
import { postLevelFor, unknownLevelMarks } from '../../core/turn-power/turn-levels.js';
import { marksOfLevel, mergeMarks, type TurnMarks } from '../../core/turn-power/turn-marks.js';
import { directChatHoldApplies } from '../limits/direct-chat-hold.js';
import type { RoomAttachment, RoomMoment, RoomSharedFrom } from '@dorkos/shared/room-schemas';
import type { ForwardVia } from '@dorkos/shared/chat-messages';
import { logger } from '../../../lib/logger.js';
import type { AttachmentRowStore } from '../attachments/attachment-row-store.js';
import type { RoomCore } from '../service/room-core.js';
import type { AuthorRegistry } from '../author-registry.js';
import type { PostAuthorBound, RoomEntryWriter } from './room-entry-writer.js';
import { RoomError } from '../room-errors.js';
import type { PostTrigger, PostedEntry } from '../service/room-service-deps.js';
import type { RoomStore } from '../room-store.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import { isRoomStartAnchor } from '../room-trigger/room-start-anchor.js';
import type { RoomVisibility } from '../service/room-visibility.js';
import type { RoomViewer } from '../../core/member-checks/member-gate.js';

/** Everything one post carries. */
export interface RoomPostInput {
  /** Who is posting. */
  authorId: string;
  /** What they wrote. */
  text: string;
  /** The session that produced it, if any. */
  sessionId?: string;
  /** Cascade provenance, when a trigger produced this. */
  trigger?: PostTrigger;
  /** The entry this answers, when it is a thread reply. */
  replyTo?: string;
  /**
   * Files already uploaded into this room, in the order they should render.
   * Resolved and refused BEFORE anything is written, then bound inside the
   * entry's own transaction.
   */
  attachmentIds?: readonly string[];
  /**
   * The milestone this post marks, for an agent-minted moment (spec D5.1). Set
   * by `postMoment` and by nothing else: no request body carries one, which is
   * what keeps a moment something this install observed rather than something a
   * caller claimed. Minting one buys no extra permission — the post is written
   * by the same path, with the same membership check, cascade stamp and turn
   * budget behind it.
   */
  moment?: RoomMoment;
  /**
   * The message this post answers, set by the dispatcher on every
   * agent-authored reply. Distinct from `replyTo`, which picks a THREAD: a
   * channel post has no thread and still answers something, and a room posts in
   * arrival order whatever a message responds to.
   */
  answersEntryId?: string;
  /**
   * Author ids the writer addressed and resolved for itself, unioned with
   * whatever the text names.
   *
   * The `CommunityAdapter` port is the caller this exists for: its `post`
   * carries mentions across the seam, and a member addressed with no `@` in the
   * message is unreachable without them. Filtered to this room's own members —
   * see `withCallerMentions` in {@link RoomEntryWriter}'s module — so supplying
   * an id is never a way to reach somebody outside it.
   */
  mentions?: readonly string[];
  /**
   * The mini app and item a person's forwarded comment came from (DOR-3325).
   * Set only by the forward route, which wrote `text` from the person's own
   * POST body; no other door carries one.
   */
  via?: ForwardVia;
  /**
   * Set only by {@link RoomPosting.postStandIn}: the dispatch of a hand-off posted for a busy
   * room chat (DOR-4252). The post is then its own turn, rooted at itself at the ceiling, and no
   * live turn's provenance is read. No request body or tool argument carries one.
   */
  standInDispatchId?: string;
  /** Set only for a hand-off's post: the agent's own chat that wrote it (DOR-4065). */
  sharedFrom?: RoomSharedFrom;
  /**
   * The chats that wrote a post no tool call made, for its readers' records alone: it marks
   * nobody. `undefined` stands for one the server lost. Set by the server; no request body or tool
   * argument carries one.
   */
  recordOf?: readonly (string | undefined)[];
}

/** The two doors a message comes through, and the files it may bring. */
export class RoomPosting {
  private readonly store: RoomStore;
  private readonly attachments: AttachmentRowStore;
  private readonly triggers: RoomTriggerDispatcher;
  /** The live `uploads.maxFiles`. Read per post, so a change takes effect. */
  private readonly maxAttachmentsPerEntry: () => number;
  private readonly authors: AuthorRegistry;

  constructor(
    core: RoomCore,
    private readonly visibility: RoomVisibility,
    private readonly writer: RoomEntryWriter
  ) {
    this.store = core.store;
    this.attachments = core.attachments;
    this.triggers = core.triggers;
    this.maxAttachmentsPerEntry = core.maxAttachmentsPerEntry;
    this.authors = core.authors;
  }

  /**
   * Write a post: resolve its mentions against the roster, allocate its `seq`,
   * stamp its cascade provenance, and publish it to the room's readers.
   *
   * A post with no trigger starts a fresh cascade at depth 0 — which is what
   * makes a human able to re-engage a room the guard has stopped.
   *
   * **`replyTo` is what makes this a thread reply**, and it is the only way to
   * write one (ADR 260728-022013). It names an entry in THIS room; the reply
   * lands in the same log, under the same roster, spending the same budget, and
   * — the point of the change — inside the same `(room_id, cascade_root)`
   * ancestry set, so a cascade that goes through a thread is bounded by the same
   * rule as one that does not.
   *
   * @param roomId - The room.
   * @param viewer - Whose sight of the room decides whether it is visible (G8a: today the
   *   viewer of `input.authorId`, the post's author, at every caller).
   * @param input - The post itself; see {@link RoomPostInput}, which documents each field.
   * @param authorLevel - The level the turns this post starts are held to, for
   *   a tool post a verified session made (see {@link RoomPosting.postFromTool}),
   *   or `'runtime-default'` for a person's post from the network (DOR-3037).
   * @returns The committed entry, carrying what writing it asked of the room —
   *   see {@link PostedEntry}.
   */
  post(
    roomId: string,
    viewer: RoomViewer,
    input: RoomPostInput,
    authorLevel?: PostAuthorBound,
    carryWordsFrom?: readonly (string | null | undefined)[],
    postBind?: (entryId: string, tx: DbTransaction, seq: number) => void
  ): PostedEntry {
    const room = this.visibility.requireVisibleRoom(roomId, viewer);
    if (room.archived) throw new RoomError('ROOM_ARCHIVED', 'This room is archived');
    // Seeing a room is not being in it. The owner can see every room but still
    // has to join one before speaking in it; for everybody else the visibility
    // check above already required membership, so this is a no-op.
    if (!this.store.getMember(roomId, input.authorId)) {
      throw new RoomError('MEMBER_NOT_FOUND', 'Not a member of this room');
    }
    // Resolved before the write, so a refusal leaves the room exactly as it was.
    const attachments = this.resolveAttachments(roomId, input.authorId, input.attachmentIds);
    const attachmentIds = attachments.map((file) => file.id);
    return this.writer.writePost(room, input, undefined, {
      ...(authorLevel !== undefined ? { authorLevel } : {}),
      ...(carryWordsFrom ? { carryWordsFrom } : {}),
      bind: (entryId, tx, seq) => {
        postBind?.(entryId, tx, seq);
        const bound = this.attachments.bind(roomId, attachmentIds, entryId, tx);
        // **Asserted, not assumed.** `bind` re-checks `entry_id IS NULL`, so a
        // file that another post claimed between resolution and here simply
        // does not update — and without this check the entry would commit
        // carrying a reference to a file it does not own, which is the one
        // state the foreign key cannot catch. Throwing rolls the whole
        // transaction back, entry included, which is exactly the outcome:
        // either the message and all its files land, or none of it does.
        if (bound !== attachmentIds.length) {
          throw new RoomError(
            'ATTACHMENT_ALREADY_POSTED',
            'That file was attached to another message first'
          );
        }
      },
      attachments,
    });
  }

  /**
   * Post because the agent decided to — `post_to_room` (room-participation spec
   * §10.2), and the only caller is the rooms capability domain.
   *
   * **It is `post` with four things added and nothing removed**, which is the
   * whole design: the tool must not become a second write path. Membership, the
   * archive check, mention resolution, the cascade stamp, the SSE publish and the
   * dispatch all come from {@link RoomService.post} unchanged, so a bound that
   * holds for a person's message holds for this. Two of the four are refusals,
   * so the additions can only ever make this narrower than `post`, never wider.
   *
   * What it adds:
   *
   * - **Channels and threads only WHILE THE TURN'S TEXT STILL POSTS** (§2.6, as
   *   reversed by spec `tool-only-room-replies` §D3). In text mode the reply IS
   *   the message in a DM: the agent was unambiguously addressed, answering is
   *   obligatory, and the turn's own text already lands — so a second way to say
   *   the same thing there would be a second way for it to fail, and would buy
   *   nothing. Under a tool-only turn none of that is true any more: nothing the
   *   turn writes is posted, so refusing here would leave the agent unable to
   *   answer a direct message at all. The refusal is therefore conditioned on the
   *   resolved reply mode rather than removed, and it is still spelled
   *   `!== 'channel'` — `rooms.kind` is a text column narrowed by an unchecked
   *   cast, and an unknown kind never gets more reach than a DM.
   * - **A turn somebody STOPPED is refused** — `TURN_WAS_STOPPED`, DOR-1313. An
   *   interrupt is delivered rather than obeyed, so a stopped turn may still be
   *   running and reach for this; the room already throws away its narration and
   *   this is the same refusal on the half the turn speaks for itself. It stands
   *   until the room gives that agent another turn there
   *   (`RoomTriggerDispatcher.stoppedHere`, where both its limits are written
   *   down).
   * - **The turn is marked as having spoken**, so the narration that turn writes
   *   back to its session is not ALSO posted (see {@link ActiveClaim.spokeViaTool}).
   * - **It answers in the thread the turn was asked in** (FB-63), when the
   *   agent names no thread or names a reply (see `threadForToolPost`).
   *
   * What it deliberately does not add is a fresh cascade. Provenance follows the
   * turn: a post made mid-turn inherits that turn's stamp through `activeTurnFor`,
   * and a post made with nothing in flight is stamped at the ceiling under its own
   * root — silent, triggering nobody. Speaking on purpose is not a way to reset a
   * bound.
   *
   * What it also does not add is a turn. A post made mid-turn carries that turn's
   * `dispatch_id`, so an agent that says what it is doing three times before it
   * answers has taken one turn against `maxTurnsPerAgentPerCascade`, not four
   * (DOR-1434). Being legible is not a thing this room charges for.
   *
   * @param roomId - The room to post into.
   * @param viewer - Whose sight of the room decides whether it is visible (the poster's, today).
   * @param input.authorId - The agent posting, resolved from its identity by the capability.
   * @param input.text - What to say.
   * @param input.replyTo - The entry this answers, to land it in that thread.
   * @returns The committed entry, carrying what writing it asked of the room —
   *   see {@link PostedEntry}.
   */
  postFromTool(
    roomId: string,
    viewer: RoomViewer,
    input: {
      authorId: string;
      text: string;
      replyTo?: string;
      /**
       * Files this agent already staged into the room, unbound, in render
       * order (spec `canvas-agent-seat` §4). Bound inside the entry's own
       * transaction by {@link RoomPosting.post}, so the message and its files
       * land together or neither does.
       */
      attachmentIds?: readonly string[];
      /**
       * The session that made the tool call, as the in-session server verified
       * it (`CapabilityHandlerContext.sessionId`), never as a caller claimed it.
       * With the author's turn in THIS room, it decides the level the post is
       * kept with (spec `trusted-by-default-flip` §4): the stricter of the two,
       * and nothing at all when the caller is unknown.
       */
      callerSessionId?: string;
      /**
       * A verified agent made the call. An external call can carry this
       * identity even when it has no verified chat (DOR-3107).
       */
      callerAgentVerified?: boolean;
      /** A hand-off's source, set only by the rooms capability for the seat's own post. */
      sharedFrom?: RoomSharedFrom;
      /** Set by the server alone: a heartbeat's held raise from a beat that read outside words. */
      carriesOutsider?: true;
      /** See {@link RoomPostInput.recordOf}: a held raise's beat chats. Set by the server alone. */
      recordOf?: RoomPostInput['recordOf'];
    },
    postBind?: (entryId: string, tx: DbTransaction, seq: number) => void
  ): PostedEntry {
    const room = this.visibility.requireVisibleRoom(roomId, viewer);
    // The turn this post is being made from inside, when there is one. Read
    // once, before every refusal below, because two separate things need it: the
    // ceiling, and the answer/session pointers a tool post has never carried.
    //
    // **A direct message is an ordinary room here** (spec
    // `tool-only-room-replies` §D3, completed by DOR-2099). This used to refuse
    // a post outside a channel, on the argument that in a DM the turn's own
    // reply already IS the message. A turn's reply is nobody's message any more,
    // so the refusal would leave an agent structurally unable to answer somebody
    // who wrote to it directly — and a reply into a human's DM triggers nobody
    // (`selectTriggerTargets`), so nothing about it can loop.
    const turn = this.triggers.activeTurnHere(roomId, input.authorId);
    // **A stopped turn says nothing here either** (DOR-1313). The room already
    // throws away the narration of a turn somebody stopped; this is the same
    // refusal on the other half of that turn's voice, and it is the half that
    // measurably got through — an interrupt that reached a process still
    // spawning left the turn running, and it posted its whole answer by hand
    // twenty-three seconds after the room said everything had been stopped.
    // Refused rather than silently dropped: the agent is the one holding the
    // pen, and telling it beats letting it believe it spoke.
    if (this.triggers.stoppedIn(roomId, input.authorId)) {
      logger.info('[rooms] refused a stopped turn a post of its own', {
        roomId,
        authorId: input.authorId,
      });
      throw new RoomError(
        'TURN_WAS_STOPPED',
        'This conversation was stopped, so nothing more from this turn is posted. Wait for the next message before answering here.'
      );
    }
    // The marks a post carries on. Both sessions vouch: the one that made the call, and the
    // author's turn in this room, which differ when an agent posts from one room's turn into
    // another. Only a teammate's chain still means anything to a turn it starts.
    const vouching = [input.callerSessionId, turn?.sessionId];
    const known = input.callerSessionId !== undefined ? postLevelFor(vouching) : undefined;
    const author = this.authors.getMany([input.authorId]).get(input.authorId);
    const carried: TurnMarks = input.carriesOutsider ? { outsider: true } : {};
    // G2 (DOR-3088): a tool call never proves the person, so a post into a Direct chat from
    // anyone but an agent is held to the stranger's bound wherever the hold applies.
    const authorLevel: PostAuthorBound =
      room.kind === 'dm' && directChatHoldApplies(author?.kind ?? 'unknown')
        ? 'runtime-default'
        : known
          ? // A marked beat's post keeps the writer's cap and adds the mark; the writer puts the
            // mark on the row in the insert's own transaction, as it does a relayed post's.
            { ...known, ...mergeMarks(marksOfLevel(known), carried) }
          : { marks: mergeMarks(unknownLevelMarks(vouching, author?.naturalKey), carried) };
    const { callerSessionId, callerAgentVerified, carriesOutsider: _held, ...rest } = input;
    // A tool reply can beat the first stream frame and onSessionBound. Use
    // the verified chat only if it already occupies this exact seat. This
    // supplies the entry's backlink without binding the claim early.
    let replySession = turn?.sessionId;
    if (
      turn &&
      replySession === undefined &&
      callerAgentVerified &&
      callerSessionId &&
      this.store.getRoomSession(roomId, input.authorId) === callerSessionId
    ) {
      replySession = callerSessionId;
    }
    const replyTo = this.threadForToolPost(roomId, input.replyTo, turn?.entryId);
    const postInput = { ...rest, ...(replyTo !== undefined ? { replyTo } : {}) };
    const entry: PostedEntry = this.post(
      roomId,
      viewer,
      {
        ...postInput,
        // Only an in-turn post gets answer and chat links (tool-only-room-replies §D8).
        ...(turn !== undefined
          ? {
              // A turn about a room's start answers no entry, so it names none (DOR-4619).
              ...(isRoomStartAnchor(turn.entryId) ? {} : { answersEntryId: turn.entryId }),
              ...(replySession !== undefined ? { sessionId: replySession } : {}),
            }
          : {}),
      },
      authorLevel,
      // Outside words this agent's chats had read go on with the post (DOR-4023).
      vouching,
      (entryId, tx, seq) => {
        postBind?.(entryId, tx, seq);
        // The turn answered: saved under its run chain in the post's own write (T10b-2).
        if (turn?.chainId === undefined) return;
        const answer = { chainId: turn.chainId, roomId, authorId: input.authorId };
        this.store.turnAnswers.stamp({ ...answer, how: 'post', refId: entryId }, tx);
      }
    );
    this.triggers.noteDeliberatePost(roomId, input.authorId);
    return entry;
  }

  /**
   * Post a hand-off's draft for an agent whose room chat stayed busy (DOR-4252), held to what
   * {@link RoomPosting.postFromTool} holds the room chat's own post to, minus the live turn.
   *
   * The same refusals: a room the agent cannot see or is not in, an archived room, and a turn
   * somebody stopped there (`TURN_WAS_STOPPED`). The same level: the stricter of the chat that
   * wrote the draft and the room chat, and outside words either had read ride on with the post.
   * The hand-off's own saved marks join that, so a restart that forgot the chats forgets nothing.
   *
   * What it does not take from a live turn here: its thread, its answer pointer, its dispatch,
   * its cascade, or its "spoke" mark. Nothing in that turn wrote these words, so the post is its
   * own turn, rooted at itself at the ceiling: it wakes nobody and is never read as a reply.
   *
   * @param roomId - The room the draft was for.
   * @param viewer - Whose sight of the room decides whether it is visible (the agent's, today).
   * @param input.authorId - The agent whose room chat it was handed to.
   * @param input.text - The draft, as written.
   * @param input.sharedFrom - Where the draft came from, kept on the post for agents (DOR-4065).
   * @param input.replyTo - The thread the sender named, if any.
   * @param input.vouching - The chat that wrote the draft, and the room chat.
   * @param input.carriedMarks - The marks the hand-off saved from the drafting chat.
   * @param input.dispatchId - The stand-in's own dispatch, which `postBind` checks.
   * @param postBind - Runs inside the append transaction; throwing rolls the post back.
   * @returns The committed entry.
   */
  postStandIn(
    roomId: string,
    viewer: RoomViewer,
    input: {
      authorId: string;
      text: string;
      replyTo?: string;
      vouching: readonly string[];
      carriedMarks: TurnMarks;
      dispatchId: string;
      sharedFrom: RoomSharedFrom;
    },
    postBind: (entryId: string, tx: DbTransaction, seq: number) => void
  ): PostedEntry {
    this.visibility.requireVisibleRoom(roomId, viewer);
    if (this.triggers.stoppedIn(roomId, input.authorId)) {
      throw new RoomError('TURN_WAS_STOPPED', 'This conversation was stopped.');
    }
    const known = postLevelFor(input.vouching);
    const agentPath = this.authors.getMany([input.authorId]).get(input.authorId)?.naturalKey;
    const authorLevel: PostAuthorBound = known
      ? { ...known, ...mergeMarks(known, input.carriedMarks) }
      : { marks: mergeMarks(unknownLevelMarks(input.vouching, agentPath), input.carriedMarks) };
    // A named reply is read as its thread, as the room chat's own post of it would be (FB-63).
    const replyTo = this.threadForToolPost(roomId, input.replyTo, undefined);
    return this.post(
      roomId,
      viewer,
      {
        authorId: input.authorId,
        text: input.text,
        ...(replyTo !== undefined ? { replyTo } : {}),
        standInDispatchId: input.dispatchId,
        sharedFrom: input.sharedFrom,
      },
      authorLevel,
      input.vouching,
      postBind
    );
  }

  /**
   * The thread a tool post lands in (FB-63).
   *
   * **A turn a thread reply started answers in that thread**, whether or not the
   * agent names it. The turn's own text path has always passed the thread root;
   * a tool post passed only what the agent remembered to, so an answer with no
   * `replyTo` landed at the channel's top level. And the id an agent is most
   * likely to name is the message it is answering — inside a thread, a reply —
   * which `threadPointers` refuses as a nested thread. Both are settled here:
   * a reply named is read as its thread, and nothing named inherits the thread
   * of the message the turn is answering, in this room only.
   *
   * @param roomId - The room being posted into.
   * @param named - The `replyTo` the agent passed, if any.
   * @param answering - The entry this agent's live turn here is answering.
   * @returns The thread root to post under, or undefined for the top level.
   */
  private threadForToolPost(
    roomId: string,
    named: string | undefined,
    answering: string | undefined
  ): string | undefined {
    const anchor = named ?? answering;
    if (anchor === undefined) return undefined;
    const entry = this.store.getEntryById(roomId, anchor);
    // An unknown id the agent named is left for `threadPointers` to refuse.
    if (!entry) return named;
    return entry.threadRootEntryId ?? named;
  }

  /**
   * Settle which files a post may carry, refusing before anything is written.
   *
   * Every refusal here is about the CALLER's relationship to the ids, which is
   * why it happens in the service and not in the row store: an id from another
   * room, an id somebody else uploaded, and an id already spoken for are three
   * different mistakes and get three different answers. Two of them collapse to
   * `ATTACHMENT_NOT_FOUND` on purpose — a 403 for "that is someone else's file"
   * would confirm the file exists.
   *
   * @param roomId - The room the post is being written in.
   * @param authorId - Who is posting. Only their own unbound files may be named.
   * @param attachmentIds - The ids the post named, in render order.
   * @returns The resolved attachments, in the order they were named.
   */
  resolveAttachments(
    roomId: string,
    authorId: string,
    attachmentIds: readonly string[] | undefined
  ): RoomAttachment[] {
    if (!attachmentIds || attachmentIds.length === 0) return [];

    // The CONFIGURED limit, read now — not `ROOM_ATTACHMENT_MAX_PER_ENTRY`,
    // which is only the ceiling that limit may be set to.
    const limit = this.maxAttachmentsPerEntry();
    if (attachmentIds.length > limit) {
      throw new RoomError(
        'TOO_MANY_ATTACHMENTS',
        `A message can carry at most ${limit} ${limit === 1 ? 'file' : 'files'}`
      );
    }
    if (new Set(attachmentIds).size !== attachmentIds.length) {
      throw new RoomError('TOO_MANY_ATTACHMENTS', 'The same file was attached twice');
    }

    const unbound = new Map(
      this.attachments.listUnboundFor(roomId, attachmentIds).map((row) => [row.id, row] as const)
    );
    return attachmentIds.map((id) => {
      const row = unbound.get(id);
      if (!row) {
        // Absent from the unbound set is either "not here" or "already posted",
        // and only the second is worth its own code — a person who attached the
        // same file to two messages can act on that answer.
        const existing = this.attachments.get(roomId, id);
        if (existing?.entryId) {
          throw new RoomError('ATTACHMENT_ALREADY_POSTED', 'That file is already on a message');
        }
        throw new RoomError('ATTACHMENT_NOT_FOUND', 'No such file in this room');
      }
      // Somebody else's staging area is not readable and not postable, and the
      // answer is the same one a missing id gets.
      if (row.authorId !== authorId) {
        throw new RoomError('ATTACHMENT_NOT_FOUND', 'No such file in this room');
      }
      return {
        id: row.id,
        name: row.name,
        mimeType: row.mimeType,
        size: row.size,
        preview: row.preview,
        url: row.url,
      };
    });
  }
}

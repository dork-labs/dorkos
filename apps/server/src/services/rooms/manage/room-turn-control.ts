/**
 * The control surface over turns a room is running right now: what is in
 * flight, what is waiting, and the three verbs a person uses to steer it.
 *
 * **A halt is a control action and is never inferred from anything anybody
 * typed** — no phase of this product pattern-matches a message for "stop",
 * because a person telling a looping agent to stop is exactly the message a
 * looping agent will treat as one more turn to answer. And only a PERSON may
 * use these: an agent stopping or reordering its room-mates is arbitration,
 * which this domain has declined twice (ADR 260726-170125).
 *
 * The reads are all delegated to the dispatcher's own claim map rather than
 * re-derived, because that map IS the answer — a second count computed from
 * the store would be a second truth that can disagree with the indicator
 * people are looking at.
 *
 * @module server/services/rooms/manage/room-turn-control
 */
import type { AuthorRegistry } from '../author-registry.js';
import type { ActiveClaimView, HeldView } from '../room-claims.js';
import type { RoomCore } from '../service/room-core.js';
import { RoomError } from '../room-errors.js';
import type { RoomStore } from '../room-store.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import type { AsideCarry } from '../room-trigger/aside.js';
import type { RoomVisibility } from '../service/room-visibility.js';
import { mayReseatByHand } from '../reseat/seat-mover.js';
import type { ReseatOptions } from '@dorkos/shared/room-schemas';
import type { MirrorOwnerRoomViewer, RoomViewer } from '../../core/member-checks/member-gate.js';

/** What a room is working on, and the three ways a person steers it. */
export class RoomTurnControl {
  private readonly store: RoomStore;
  private readonly authors: AuthorRegistry;
  private readonly triggers: RoomTriggerDispatcher;

  constructor(
    core: RoomCore,
    private readonly visibility: RoomVisibility
  ) {
    this.store = core.store;
    this.authors = core.authors;
    this.triggers = core.triggers;
  }

  /**
   * Every room turn in flight right now, for the diagnostic read surface.
   *
   * Delegated rather than re-derived: the dispatcher's claim map IS the answer,
   * and a second count computed from the store would be a second truth that can
   * disagree with the indicator people are looking at.
   *
   * @returns One row per live claim.
   */
  listActiveClaims(): ActiveClaimView[] {
    return this.triggers.listClaims();
  }

  /**
   * Every agent workspace with a room turn running in it right now.
   *
   * {@link RoomService.listActiveClaims}'s in-process sibling: same claim map,
   * but it answers with filesystem paths, so it is for callers inside this
   * process only. Its consumer is the room-worktree reap, which must never
   * remove the working copy a live turn is standing in.
   *
   * @returns Each distinct workspace path holding a claim.
   */
  listBusyAgentPaths(): string[] {
    return this.triggers.busyAgentPaths();
  }

  /**
   * The agent members of one room, with the workspace path each is identified
   * by.
   *
   * **In-process only, exactly like {@link RoomService.listBusyAgentPaths}, and
   * for the same reason**: `/Users/ikechi/…` is not something to hand every
   * member of a room. `RoomRoster.list` drops the natural key on purpose, so
   * this is the deliberate second door — narrow, unexported over any surface,
   * and used by one caller: the room-repo verbs, which need the path to work out
   * which standing worktree belongs to whom (`roomWorktreeSlug`).
   * Anything derived from it that a caller sees is the SLUG, never the path.
   *
   * A ghost — an agent whose directory no longer holds one — is included, and
   * has to be: its worktree may still hold work nobody merged, and a status
   * report that quietly dropped it would be the reason somebody lost it.
   *
   * @param roomId - The room.
   * @returns One row per agent on the roster, in roster order.
   */
  listAgentMembers(roomId: string): { authorId: string; agentPath: string; displayName: string }[] {
    const members = this.store.listMembers(roomId);
    const authors = this.authors.getMany(members.map((member) => member.authorId));
    const agents: { authorId: string; agentPath: string; displayName: string }[] = [];
    for (const member of members) {
      const author = authors.get(member.authorId);
      if (!author || author.kind !== 'agent') continue;
      agents.push({
        authorId: author.id,
        agentPath: author.naturalKey,
        displayName: author.displayName,
      });
    }
    return agents;
  }

  /**
   * Every message waiting on an agent that is busy in another room.
   *
   * {@link RoomService.listActiveClaims}'s sibling, and the question it cannot
   * answer during an incident: a room showing no claim and no answer looks
   * exactly like a room whose message went nowhere. Delegated for the same
   * reason — the dispatcher's hold map IS the answer.
   *
   * @returns One row per live hold.
   */
  listHolds(): HeldView[] {
    return this.triggers.listHolds();
  }

  /**
   * Stop everything running in one room.
   *
   * RP8's halt verb (room-participation spec §10.4), and the only entry point
   * to it. **It is a control action and is never inferred from anything anybody
   * typed** — no phase of this product pattern-matches a message for "stop",
   * because a person telling a looping agent to stop is exactly the message a
   * looping agent will treat as one more turn to answer.
   *
   * Refuses like every other room verb: a caller who cannot see the room gets
   * the same `ROOM_NOT_FOUND` they get for a room that does not exist, and only
   * a person may halt — an agent stopping its room-mates mid-sentence is
   * arbitration, which this domain has declined twice (ADR 260726-170125).
   *
   * An archived room is NOT refused, deliberately, and it is the one place this
   * differs from `post`. Archiving stops a room gaining messages; a turn that
   * was already running when the room was archived is still running, and
   * refusing to stop it would leave the only way to stop it behind a door that
   * has just been shut.
   *
   * @param roomId - The room to stop.
   * @param viewer - Who is stopping it.
   * @returns How many in-flight turns were interrupted; `0` when it was idle.
   */
  async haltRoom(roomId: string, viewer: RoomViewer): Promise<number> {
    const room = this.visibility.requireVisibleRoom(roomId, viewer);
    this.visibility.requirePersonAuthor(viewer.authorId, 'stop a room');
    return this.triggers.halt(room);
  }

  /**
   * Stop one agent in a room, leaving the others working.
   *
   * The same three refusals as {@link RoomService.haltRoom}, plus one it cannot
   * have: the target has to be an agent on this room's roster. Answering
   * `0` for a name that is not there would hide a client bug behind a success,
   * and nothing leaks by saying so — `requireVisibleRoom` has already
   * established that this caller can see the room and its roster.
   *
   * A person on the roster is refused by the same code, and the sentence is
   * literally true: there is no agent by that id here. A second code that no
   * client would treat differently is a second thing to keep true.
   *
   * Order is load-bearing and matches every other verb here: **room first, then
   * caller, then target.** A caller who cannot see the room gets
   * `ROOM_NOT_FOUND` whether or not the agent exists, so a room id is never a
   * way to enumerate a roster.
   *
   * Archived rooms are allowed, exactly as they are for the room-wide halt.
   *
   * @param roomId - The room.
   * @param authorId - The agent to stop.
   * @param viewer - Who is stopping it.
   * @returns `1` when a turn was interrupted, `0` when the agent was not running
   *   one here. `0` is a success.
   */
  async haltAgent(
    roomId: string,
    authorId: string,
    viewer: RoomViewer | MirrorOwnerRoomViewer
  ): Promise<number> {
    const room = this.visibility.requireVisibleRoom(roomId, viewer);
    this.visibility.requirePersonAuthor(viewer.authorId, 'stop an agent');
    if (
      this.store.getMember(roomId, authorId) === null ||
      this.authors.getById(authorId)?.kind === 'human'
    ) {
      throw new RoomError('MEMBER_NOT_FOUND', 'No such agent in this room.');
    }
    return this.triggers.haltAgent(room, authorId, viewer.authorId);
  }

  /**
   * The agent member a by-hand move is about, refusing anything else.
   *
   * @param roomId - The room.
   * @param authorId - The member.
   */
  private agentMember(roomId: string, authorId: string) {
    const record = this.authors.getById(authorId);
    if (this.store.getMember(roomId, authorId) === null || record?.kind !== 'agent') {
      throw new RoomError('MEMBER_NOT_FOUND', 'No such agent in this room.');
    }
    return { authorId, agentPath: record.naturalKey, displayName: record.displayName };
  }

  /**
   * Move an agent's seat here to another account by hand (`rooms.reseat`).
   * A person may move any seat; an agent only its own, never from a marked turn,
   * and within the owner's limits (DOR-3145, `RoomSeatMover.byHand`). The one check
   * is {@link mayReseatByHand}, and the caller says whether its turn is marked,
   * since only the capability knows the calling session.
   *
   * @param roomId - The room, which the caller must be able to see.
   * @param authorId - The agent whose seat moves.
   * @param viewer - Who asks.
   * @param opts.accountId - The account to move to; the best when absent.
   * @param opts.markedTurn - The calling turn carries a mark.
   * @returns The seat's new session.
   */
  async reseatAgent(
    roomId: string,
    authorId: string,
    viewer: RoomViewer,
    opts: { accountId?: string; markedTurn?: boolean } = {}
  ): Promise<{ sessionId: string }> {
    // Who may ask is decided before anything about the room or its accounts is read: a marked
    // turn, or another agent's seat, is refused with nothing looked up (Security, DOR-3145).
    const callerIsPerson = this.authors.getById(viewer.authorId)?.kind === 'human';
    const allowed = mayReseatByHand({
      callerIsPerson,
      callerId: viewer.authorId,
      seatAuthorId: authorId,
      // Unknown counts as marked: only the capability can read the calling turn, so an agent
      // that reaches this any other way (the HTTP route) cannot move a seat (DOR-3145).
      markedTurn: opts.markedTurn !== false,
    });
    if (!allowed) {
      throw new RoomError(
        'PEOPLE_ONLY',
        'Only a person can move another agent, or move one from a turn that read outside words.'
      );
    }
    const room = this.visibility.requireVisibleRoom(roomId, viewer);
    return this.triggers.reseatByHand(
      room,
      this.agentMember(roomId, authorId),
      viewer.authorId,
      opts.accountId,
      // Anyone but a person is the seat's own agent here, so its limits apply (DOR-3145).
      !callerIsPerson
    );
  }

  /**
   * The accounts an agent's seat here may move to, for the picker. Gated like
   * the move itself.
   *
   * @param roomId - The room.
   * @param authorId - The agent.
   * @param viewer - Who asks.
   * @param opts.markedTurn - The calling turn carries a mark; unknown counts as marked.
   */
  async reseatOptions(
    roomId: string,
    authorId: string,
    viewer: RoomViewer,
    opts: { markedTurn?: boolean } = {}
  ): Promise<ReseatOptions> {
    // Who may move a seat is who may see where it could go: the accounts and
    // their usage are the owner's business, not every caller's. Decided before
    // anything about the room is read, like the move itself.
    const callerIsPerson = this.authors.getById(viewer.authorId)?.kind === 'human';
    const allowed = mayReseatByHand({
      callerIsPerson,
      callerId: viewer.authorId,
      seatAuthorId: authorId,
      markedTurn: opts.markedTurn !== false,
    });
    if (!allowed) {
      throw new RoomError('PEOPLE_ONLY', 'Only a person can see where another agent could move.');
    }
    const room = this.visibility.requireVisibleRoom(roomId, viewer);
    return this.triggers.reseatOptions(room, this.agentMember(roomId, authorId), !callerIsPerson);
  }

  /**
   * Stop one agent in a mirrored Community room whose access was just revoked,
   * for the revocation's own cleanup (DOR-2339).
   *
   * {@link RoomService.haltAgent} cannot do this: a revoked mirror is unreadable
   * to everyone, its owner included, so its visibility check answers
   * `ROOM_NOT_FOUND` and the turns running there would keep going. This skips
   * that check, and only that check, and replaces it with a narrower one: **the
   * room must be a revoked mirror of `ownerAuthorId`'s own connection.** Any
   * other room — an ordinary local room, a mirror that is still readable, or
   * somebody else's revoked mirror — gets the same `ROOM_NOT_FOUND`, so it
   * widens nothing: a caller who cannot see a room still cannot stop a turn in
   * it by coming through here.
   *
   * An agent that is not on the room's roster answers `0` instead of
   * `MEMBER_NOT_FOUND`: the revocation stops every enrolled agent in every
   * revoked room, and an agent that never joined one has nothing running there.
   *
   * @param roomId - The revoked mirror.
   * @param authorId - The agent to stop.
   * @param ownerAuthorId - The person whose connection the mirror belonged to.
   * @returns `1` when a turn was interrupted, `0` otherwise.
   */
  async haltAgentInRevokedMirror(
    roomId: string,
    authorId: string,
    ownerAuthorId: string
  ): Promise<number> {
    if (!this.visibility.isRevokedMirrorOf(roomId, ownerAuthorId)) {
      throw new RoomError('ROOM_NOT_FOUND', 'No such room');
    }
    const room = this.visibility.requireRoom(roomId);
    this.visibility.requirePersonAuthor(ownerAuthorId, 'stop an agent');
    if (
      this.store.getMember(roomId, authorId) === null ||
      this.authors.getById(authorId)?.kind === 'human'
    ) {
      return 0;
    }
    // This writes the usual "stopped" notice into the room; harmless, since the revocation
    // purges the room right after (`RemoteMirrorStore.purgeRevoked`).
    return this.triggers.haltAgent(room, authorId, ownerAuthorId);
  }

  /**
   * Ask for this room's waiting message to be answered before the other rooms
   * waiting on the same agent.
   *
   * **It reorders and never preempts**, which is what keeps it out of the
   * arbitration this domain has declined twice (ADR 260726-170125): the blocking
   * turn is untouched, no second turn is started, and a promoted message still
   * waits for the agent to be free. What it orders is one agent's own unanswered
   * messages, which is what a person means by "answer me first".
   *
   * Gated exactly as {@link RoomService.haltRoom} is — a caller who cannot see
   * the room gets the same `ROOM_NOT_FOUND` a room that does not exist gets, and
   * only a person may ask, because an agent reordering its own queue would be
   * the agent deciding whose question matters.
   *
   * @param roomId - The room asking to be answered first.
   * @param authorId - The agent it is waiting on.
   * @param viewer - Who is asking.
   * @returns `false` when there was nothing waiting — a stale button, not an
   *   error.
   */
  promoteHold(roomId: string, authorId: string, viewer: RoomViewer): boolean {
    this.visibility.requireVisibleRoom(roomId, viewer);
    this.visibility.requirePersonAuthor(viewer.authorId, 'ask to be answered first');
    return this.triggers.promoteHold(roomId, authorId);
  }

  /**
   * Ask one agent something the room never posted, on the room's own session
   * for it.
   *
   * The one caller is the welcome-back offer (DOR-1046): a person came back,
   * their agents have already posted what they did, and this is how one of them
   * is asked whether it has a next step worth a decision. It is deliberately
   * NARROW — it takes no viewer and refuses nobody by name, so it cannot become
   * a second way to make an agent speak. Every bound a normal trigger has still
   * applies, and the turn says whatever it decides to say by calling the posting
   * tool, exactly as any room turn does; see
   * {@link RoomTriggerDispatcher.askAside}.
   *
   * **Never throws.** A missing room, an archived one, a deleted entry and a
   * failed turn all resolve with nothing said, because the greeting this belongs
   * to must not fail the read-state write that revealed it.
   *
   * @param input.roomId - The room the offer belongs to.
   * @param input.authorId - The agent being asked.
   * @param input.aboutEntryId - The status line it just posted.
   * @param input.prompt - The question, as the model will see it.
   * @param input.carried - The marks and the level ceiling the turn runs under, when the
   *   caller bounds it (an agent introduction, DOR-2106). Absent, the welcome-back default.
   */
  async askAside(input: {
    roomId: string;
    authorId: string;
    aboutEntryId: string;
    prompt: string;
    carried?: AsideCarry;
  }): Promise<void> {
    const room = this.store.getRoom(input.roomId);
    // An archived room takes no new posts, so an offer for it could never be
    // written down — spending a turn to find that out would be the speculative
    // cost this whole feature is gated on avoiding.
    if (room === null || room.archived) return;
    const entry = this.store.getEntryById(input.roomId, input.aboutEntryId);
    if (entry === null) return;
    await this.triggers.askAside({
      room,
      entry,
      authorId: input.authorId,
      prompt: input.prompt,
      ...(input.carried ? { carried: input.carried } : {}),
    });
  }
}

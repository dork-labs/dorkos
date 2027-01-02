/**
 * A private aside: one agent answers one person without posting to the room.
 *
 * Split out of `room-trigger.ts` without changing a line of logic. Each function
 * here is the body of a {@link RoomTriggerDispatcher} method of the same name,
 * which delegates to it with itself as `self`.
 *
 * @module server/services/rooms/room-trigger/aside
 */
import type { HandoffTrace } from '../handoff/failure-trace.js';
import { prepareFailedHandoffSeat, endFailedHandoffAttempt } from './failed-seat-recovery.js';
import { randomUUID } from 'node:crypto';
import type { Room, RoomEntry } from '@dorkos/shared/room-schemas';
import { newDispatchId } from '../../../lib/identity/dispatch-id.js';
import { logger } from '../../../lib/logger.js';
import { marksOf, recordToPassOn } from '../../core/turn-power/turn-levels.js';
import { marksHold } from '../../core/turn-power/turn-marks.js';
import { runInDispatch } from '../../../lib/dispatch-context.js';
import { recordDispatchStart } from '../../telemetry/dispatch-buffers.js';
import { agentKey, type ClaimOutcome } from '../room-claims.js';
import { isLiveAuthor } from '../handles/author-handles.js';
import { buildRoomContext } from '../room-context.js';
import {
  marksForShown,
  savedOriginForAside,
  savedSourcesShown,
} from '../limits/context-entries.js';
import { env } from '../../../env.js';
import { roomLaunchStepFor } from '../repo/room-launch-step.js';
import type { ChainOrigin, ProtectedHandoffCarry } from '@dorkos/shared/turn-start-carries';
import { seatForAside } from './aside-after-move.js';
import { pendingSeatLaunch, settleSeatLaunch } from './reseat.js';
import { followTurnChat, noteTurnChat, type SeatedTurn } from './turn-seat.js';
import type { TurnFailure } from '../turn-guards/turn-waits.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import type { RoomTurnRequest } from '../room-turn-port.js';
import { refusePausedRoomTurn, pausedRefusalOf } from '../turn-guards/paused-turn.js';

/**
 * What a room hand-off's turn carries from the chat that wrote the draft (DOR-3397): the marks
 * that chat's turn held, so words a stranger reached are held the same way in the seat.
 */
export type AsideCarry = ProtectedHandoffCarry & {
  /**
   * Who started the chain of the chat the turn came from, when its message or report recorded one
   * (DOR-5645). A hand-off records none.
   */
  chainOrigin?: ChainOrigin;
};

/** One aside: the agent, the room, the entry it is about, and what it is asked. */
export interface AsideInput {
  /** Server-owned handoff admission, never a runtime/tool supplied recovery flag. */
  handoffRecovery?: true;
  /** Internal receipt/claim correlation created by RoomHandoffs, not tool input. */
  handoffTrace?: HandoffTrace;
  /** DOR3778 original admission deadline; scheduler author owns its checks/reservation. */
  admissionDeadlineAt?: number;
  /** The room the turn runs in. */
  room: Room;
  /** The entry the turn is about; it frames the context and the working indicator. */
  entry: RoomEntry;
  /** The agent being asked. */
  authorId: string;
  /** The question, as the model will see it. */
  prompt: string;
  /** Set on a room hand-off: what the drafting chat's turn carried. */
  carried?: AsideCarry;
  /** The chats whose words the prompt holds: their saved records go to the seat's. */
  fromChats?: readonly string[];
  /** Peer message text is untrusted independently of its permission level. */
  untrustedText?: true;
  /** Recheck the admitted immutable seat identity before claim and after placement. */
  validateTarget?: () => boolean;
  /** Join current room/sender restrictions immediately before the runtime sees this turn. */
  prepareCarry?: () => AsideCarry;
  /** Told the turn's dispatch id once its claim is held, so its posts can be told apart. */
  onClaimed?: (dispatchId: string) => void;
  /** Server-owned final hand-off barrier; false cancels before calling the runner. */
  onStarted?: () => boolean;
  /** Durable public attempt admission, synchronous before the sole reservation. */
  beforeRun?: () => boolean;
  /** Only the seat-recovery leg that owns the move (DOR-4328) may publish this fresh seat. */
  onSeatRecovered?: (oldSessionId: string, freshSessionId: string) => void;
}

/** An aside, once its claim is held. */
export interface AsideRun extends AsideInput {
  /** The agent's home. */
  agentPath: string;
  /** The room's session for this agent. */
  sessionId: string;
  /** The claim key. */
  key: string;
  /** The turn's dispatch id. */
  dispatchId: string;
}

/**
 * How an aside ended: the claim outcome and what the turn wrote back to its own session.
 * `busy` and `refused` ran no turn at all; `refused` says which bound stopped it.
 */
export interface AsideResult {
  /** A reply produced under outsider provenance is never quoted into another room/chat. */
  replyOutsider?: true;
  /** How it ended. */
  outcome: ClaimOutcome | 'busy' | 'refused';
  /** Which bound refused it, on `refused`. */
  why?: 'gone' | 'budget' | 'session' | 'paused' | 'deadline';
  /** Internal failure facts; raw detail is never shared copy. */
  failure?: TurnFailure;
  /** What the turn wrote back to its own session, or `null`. */
  text: string | null;
}

/** An aside that ran no turn. */
function refusedAside(why: NonNullable<AsideResult['why']>): AsideResult {
  return { outcome: 'refused', why, text: null };
}

/**
 * The body of {@link RoomTriggerDispatcher.askAside}, which documents it.
 *
 * @param self - The dispatcher whose state this reads and writes.
 * @param input - The aside.
 */
export async function askAside(
  self: RoomTriggerDispatcher,
  input: AsideInput
): Promise<AsideResult> {
  const { room, entry, authorId } = input;
  if (input.admissionDeadlineAt !== undefined && Date.now() >= input.admissionDeadlineAt)
    return refusedAside('deadline');
  if (input.validateTarget?.() === false) return refusedAside('gone');
  const record = self.deps.authors.getMany([authorId]).get(authorId);
  // Only an agent takes a turn, and only a live one: a directory that no
  // longer holds this agent has nothing to offer and no session to offer it
  // on (ADR 260801-003051).
  if (!record || record.kind !== 'agent') return refusedAside('gone');
  if (!isLiveAuthor(record, self.deps.agents)) return refusedAside('gone');
  // It posted its status line a moment ago, so this is all but guaranteed —
  // and it costs one indexed read to not spend a model turn on the case where
  // it left the room in between.
  if (!self.deps.store.getMember(room.id, authorId)) return refusedAside('gone');
  const agentPath = record.naturalKey;

  // A claim with no slot is a frame still finishing a turn here, or a re-seat
  // after a usage limit moving the seat: either way the member is working here.
  const claimHeld = self.claimed.has(agentKey(room.id, authorId));
  const busyWith = claimHeld ? null : self.busyWith(room.id, authorId, agentPath);
  if (claimHeld || busyWith !== null) {
    logger.debug('[rooms] skipped a welcome-back offer: the agent is already working', {
      roomId: room.id,
      authorId,
      // The ceiling only — never the blocking claim, which carries an
      // `agentPath`, and a filesystem path does not belong in a log context.
      busyWith: busyWith?.where ?? 'here',
    });
    return { outcome: 'busy', text: null };
  }
  // Preflight only: placement or a current-target refusal must not spend a turn.
  const remaining = self.deps.budget.remaining(room.id);
  if (remaining.room === 0 || remaining.global === 0) return refusedAside('budget');

  let sessionId: string;
  try {
    // The room's own session for this agent, exactly as a trigger binds it —
    // an offer is part of the same conversation, not a thread of its own.
    const existing = self.deps.store.getRoomSession(room.id, authorId);
    sessionId = self.deps.store.bindRoomSession(
      room.id,
      authorId,
      existing ?? randomUUID(),
      new Date().toISOString(),
      existing === null ? 'minted' : undefined
    );
  } catch (err) {
    logger.warn('[rooms] could not bind a session for a welcome-back offer', {
      roomId: room.id,
      authorId,
      error: err instanceof Error ? err.message : String(err),
    });
    return refusedAside('session');
  }

  const dispatchId = newDispatchId();
  const key = agentKey(room.id, authorId);
  self.holdClaim({
    roomId: room.id,
    cascadeRoot: entry.cascadeRoot,
    authorId,
    agentPath,
    entryId: entry.id,
    dispatchId,
    // AT the ceiling. Kept as defence in depth rather than as the thing
    // standing between an aside and a cascade — `aside: true` below is that,
    // and it is why nothing this turn writes can inherit a root either. Both
    // fields are read: this one by the diagnostic claim view, that one by
    // `deepestClaimOf`.
    depth: self.deps.limitsFor(room.id).maxAgentDepth,
    // Nothing in the room asked for this turn, so it has no cascade to hand
    // to a post the agent makes while it runs. See {@link ActiveClaim.aside}.
    aside: true,
    spokeViaTool: false,
    reactedViaTool: false,
    claimedAt: new Date().toISOString(),
    pastDeadline: false,
    // Zero rather than `Date.now()`: the turn's FIRST tool call should reach
    // the room immediately, and a floor set at claim time would hold it back
    // for up to one throttle window.
    activityPublishedAt: 0,
  });
  input.onClaimed?.(dispatchId);
  return runInDispatch({ dispatchId, origin: 'room', entryId: entry.id }, () =>
    self.runAsideInDispatch({ ...input, agentPath, sessionId, key, dispatchId })
  );
}

/** The body of {@link RoomTriggerDispatcher.askAside}, already inside its scope. */
export async function runAsideInDispatch(
  self: RoomTriggerDispatcher,
  input: AsideRun
): Promise<AsideResult> {
  const { room, entry, authorId, key } = input;
  const displayName =
    self.deps.authors.getMany([authorId]).get(authorId)?.displayName ?? 'An agent';
  // Pre-run refusals did not complete a turn and must not announce quiet completion.
  let outcome: ClaimOutcome = 'unavailable';
  let text: string | null = null;
  let recovered = false;
  recordDispatchStart({
    dispatchId: input.dispatchId,
    origin: 'room',
    roomId: room.id,
    sessionId: input.sessionId,
  });
  try {
    // An aside turn is a real turn, so it is placed the same way an ordinary
    // one is — see `runOneInDispatch`.
    const place = await self.placeTurn(room.id, input.agentPath, displayName);
    if (input.validateTarget?.() === false) return refusedAside('gone');
    // Only an authoritative native retirement may refresh this already-held seat.
    // A replacement membership or dispatch never inherits the pending request.
    const binding = self.deps.store.sessionLedger.bindingForSession(input.sessionId);
    const claim = self.claimed.get(key);
    if (
      !binding ||
      binding.roomId !== room.id ||
      binding.authorId !== authorId ||
      binding.sessionId !== self.deps.store.getRoomSession(room.id, authorId) ||
      claim?.dispatchId !== input.dispatchId
    )
      return refusedAside('gone');
    if (binding.sessionId !== input.sessionId) {
      input.sessionId = binding.sessionId;
      self.noteSessionBound(room.id, authorId, binding.sessionId);
    }
    // An agent that moved to another computer takes this turn there, in a new chat (W20).
    const notRun = await seatForAside(self, input);
    if (notRun) {
      if (notRun.outcome === 'halted') outcome = 'halted';
      return notRun;
    }
    recovered = await prepareFailedHandoffSeat(self, input);
    const carried = input.prepareCarry?.() ?? input.carried;
    const { cwd } = place;
    const files = place.files ?? undefined;
    const turnContext = buildRoomContext(self.deps, {
      room,
      agentAuthorId: authorId,
      cwd,
      // An aside is granted the same copy an ordinary turn is, so it is told
      // the same thing about the room's files.
      files,
      entry,
      working: self.workingIn(room.id),
      // NO AMBIENT WINDOW, and no cursor moved. A trigger replays what the
      // agent missed because it is answering the room; this is a narrow
      // question about the agent's own work, and replaying the conversation
      // into it would both invite an answer to somebody else's message and
      // silently consume the window the next real trigger owes it
      // (room-participation spec §8.3).
      lastReadSeq: entry.seq,
      // The hourly headroom, and NO chain: an offer is one line and the end of
      // it, which is what `'ceiling'` says here and what the ceiling stamp
      // above says to the guard. Asked through the same helper so that an
      // install with limits off answers `null` here too, rather than telling
      // an agent it has zero of something nothing is counting.
      ...self.headroomFor(room.id, 'ceiling'),
      engaged: null,
      // The same word the claim above uses. Nothing asked for this turn, so
      // the block names no "message you are answering": `entry` here is the
      // greeter's own status post, and pointing the agent at it would point it
      // at a line written about itself (DOR-1263).
      aside: true,
    });
    const shown = marksForShown(
      env.DORKOS_MARK_STRANGER_TURNS,
      self.deps,
      room.id,
      [],
      turnContext.context,
      authorId
    );
    // It answers no message: `entry` is only the room's newest post, so a move is not counted
    // against it and its line goes at the room's top level.
    const seated: SeatedTurn = {
      room,
      entry: null,
      agent: { authorId, displayName },
      fromSessionId: input.sessionId,
    };
    const request: RoomTurnRequest = {
      room,
      authorId,
      agentPath: input.agentPath,
      agentId: self.deps.agents.byPath(input.agentPath)?.id,
      cwd,
      additionalDirectories: place.additionalDirectories,
      worktree: place.worktree,
      ...roomLaunchStepFor(self.deps, room.id, authorId, input.agentPath, place),
      sessionId: input.sessionId,
      // A moved seat's launch, when its first turn back is this aside.
      ...pendingSeatLaunch(self, room.id, authorId, input.sessionId),
      entry,
      // Never external for an offer: `entry` here is the greeter's own status post, written
      // by this machine. A hand-off carries the drafting chat's marks instead.
      externalAuthor: carried?.externalAuthor ?? false,
      ...(carried?.permissionCeiling !== undefined
        ? { permissionCeiling: carried.permissionCeiling }
        : {}),
      ...(carried?.teammate ? { teammate: true as const } : {}),
      // Or what its context showed: a thread opener or the channel glance, when the post it is
      // about sits in a thread (DOR-4453 F1, DOR-4144). Only ever adds to what was carried.
      ...(carried?.outsider || shown.carriedOutsider ? { carriedOutsider: true as const } : {}),
      ...(carried?.outsideWords || shown.outsideWords ? { outsideWords: true as const } : {}),
      everOutside: [
        ...savedSourcesShown(room.id, [], turnContext.context),
        ...(input.fromChats ?? []).flatMap(recordToPassOn),
      ],
      ...(input.untrustedText ? { untrustedText: true as const } : {}),
      // Who started its chain: what it carried, and every post it is shown (DOR-5645).
      savedOrigin: savedOriginForAside(
        self.deps,
        room.id,
        carried?.chainOrigin,
        turnContext.context,
        authorId
      ),
      prompt: input.prompt,
      roomContext: turnContext.context,
      attachmentProjection: turnContext.projection,
      onWaiting: (waiting) =>
        self.notices.reportWaiting(room, entry, { authorId, displayName }, waiting),
      // An aside turn holds a real claim, so it reports what it is doing like
      // any other turn.
      onActivity: (activity) => self.noteActivity(key, activity),
      onSessionBound: (id, continued) => noteTurnChat(self, seated, id, continued),
    };
    // Read marks again after the runtime settles: tool-read provenance can arrive mid-turn.
    const replyProvenance = (): Pick<AsideResult, 'replyOutsider'> =>
      request.externalAuthor ||
      request.carriedOutsider ||
      request.outsideWords ||
      marksHold(marksOf(input.sessionId, input.agentPath))
        ? { replyOutsider: true }
        : {};
    if (input.validateTarget?.() === false) return refusedAside('gone');
    if (self.wasHalted(input.dispatchId)) {
      outcome = 'halted';
      return { outcome, text: null };
    }
    if (input.admissionDeadlineAt !== undefined && Date.now() >= input.admissionDeadlineAt)
      return refusedAside('deadline');
    // Reuse the runner's authoritative guard and held audit, not a second pause policy.
    refusePausedRoomTurn(request);
    // One synchronous reservation per admitted runner attempt. Later runtime/dispatch
    // refusals retain the existing attempt accounting; there is no refund policy here.
    if (input.beforeRun?.() === false) return refusedAside('gone');
    const afford = self.deps.budget.tryReserve(room.id);
    if (!afford.allowed) return refusedAside('budget');
    if (afford.counted) self.notices.budgetRecovered(room.id);
    if (input.onStarted?.() === false) return refusedAside('gone');
    const result = await self.deps.runner.run(request);
    if (result.unanswered !== 'busy') settleSeatLaunch(self, room.id, authorId, input.sessionId);
    // Before the halt check below, or reports to a chat the seat left find no seat.
    followTurnChat(self, seated, result);
    // **An offer somebody stopped is not made**, and this is asked BEFORE the
    // late wait for the same reason `runOne` asks before arming `deliverLate`:
    // an offer nobody will hear must not hold a claim, and an agent reading as
    // working, for the up-to-an-hour the ceiling allows. The aside path is
    // silent about every other refusal already, and this one has a durable
    // line of its own — the room's `halted` notice, written when Stop was
    // pressed.
    if (self.wasHalted(input.dispatchId)) {
      outcome = 'halted';
      // Resolve-or-reject is the runner's contract; the room has simply
      // stopped listening. Same treatment as `runOne`'s halted branch.
      result.late?.catch(() => undefined);
      return { outcome, text: result.text };
    }
    // **A slow turn is late, never lost** (`.claude/rules/room-conduct.md`).
    // The room's wait bounds the WAIT; the turn keeps running, and
    // `rooms.lateReplyCeilingMinutes` is what bounds how late "late" can be —
    // so the answer is waited out here and posted when it lands, rather than
    // dropped on the floor while the busy notice elsewhere promises the
    // opposite. The claim is held throughout, because the agent really is
    // still working in its own checkout, and released by the `finally` below
    // once this has an answer to hand back.
    const settled = result.late === undefined ? result : await self.awaitLate(result.late, key);
    text = settled.text;
    // Asked AGAIN, over the other window. The check above cannot see a Stop
    // pressed DURING the wait, which is the longest window this method has —
    // and the triggered path answers that same window from inside `deliver`,
    // which an aside does not use because its answer goes back to the greeter
    // rather than into the room.
    if (self.wasHalted(input.dispatchId)) {
      outcome = 'halted';
      return { outcome, text };
    }
    if (settled.unanswered) {
      outcome = recovered && settled.unanswered === 'busy' ? 'failed' : settled.unanswered;
      return {
        outcome,
        text,
        ...replyProvenance(),
        ...(settled.failure ? { failure: settled.failure } : {}),
      };
    }
    // **The same three terminals `deliver` reads, minus the notice.** An offer
    // that posted or reacted has put something in front of the person and
    // releases as `'answered'`; one that did neither is `'quiet'` and says so
    // to nobody, because nobody asked for this turn. Both marks are TAKEN, for
    // the reason `deliver` takes them: the claim is still held here — the
    // `finally` below is what releases it — and a mark left standing would
    // discharge the next turn's obligation.
    const spoke = self.takeSpokeViaTool(room.id, authorId);
    const reacted = self.takeReactedViaTool(room.id, authorId);
    outcome = spoke || reacted ? 'answered' : 'quiet';
    return {
      outcome,
      text,
      ...replyProvenance(),
    };
  } catch (err) {
    if (pausedRefusalOf(err)) return refusedAside('paused');
    outcome = 'failed';
    logger.warn('[rooms] a welcome-back offer turn failed', {
      roomId: room.id,
      authorId,
      typedCause: 'exception',
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      outcome,
      text,
      failure: { code: 'exception', detail: err instanceof Error ? err.message : String(err) },
    };
  } finally {
    // Always, and last. An aside turn releases into the offer the agent
    // posted while it ran, or into the named exception every turn has — an
    // agent that ran and chose to say nothing. Since the offer is now posted
    // from inside the turn, the release genuinely comes after the durable
    // write rather than a tick before it, which is what closes the one hole
    // this path used to carry.
    //
    // Guarded by dispatch like both triggered releases: an aside waits out its
    // own late answer, so a Stop and a fresh message can hand this key to a
    // real turn while it is still waiting.
    if (recovered)
      await endFailedHandoffAttempt(input.sessionId, outcome === 'answered' || outcome === 'quiet');
    self.releaseOwnClaim(key, input.dispatchId, outcome);
    // An aside waits out its own late answer inline, so this frame is always
    // the turn's last one and the halt mark always ends here.
    self.forgetHalt(input.dispatchId);
  }
}

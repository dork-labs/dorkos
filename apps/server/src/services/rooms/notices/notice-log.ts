/**
 * The room's memory of what it has already said about itself.
 *
 * Every durable `notice` a room writes goes through here, and so does every
 * decision NOT to write one. That pairing is the reason this is one object
 * rather than three sets and a helper: a damping key is only correct next to the
 * write it damps, and the two used to sit fifty lines apart in
 * `room-trigger.ts`, which is how one key came to serve two kinds of news and
 * swallow the second (see {@link RoomNoticeLog.noticedSilence}).
 *
 * The words themselves are not here — they are in `notice-copy.ts`, in the
 * room's own voice, and this module only decides whether they are said. The
 * split matters: copy that lives inside the mechanism that happens to write it
 * is copy that drifts.
 *
 * Three memories, three lifetimes, and they are deliberately not one FIFO:
 *
 * - **Per cascade** for the guard's refusal, because "this exchange went around
 *   enough times" is a fact about one exchange, and a later one may legitimately
 *   say so again.
 * - **Per `(room, agent, reason)`** for an agent that did not answer, because
 *   every message a person sends mints its own cascade root — so a
 *   cascade-keyed memory for this would never collide with anything.
 * - **Per room** for the budget, because the budget is a property of the room.
 *
 * All three re-arm on RECOVERY rather than on a clock: the moment the state they
 * describe is over, the next occurrence is news again. No timer, no staleness,
 * nothing to tune.
 *
 * @module server/services/rooms/notices/notice-log
 */
import type { TurnFailure } from '../turn-guards/turn-waits.js';
import type { Room, RoomEntry, RoomEntryBody } from '@dorkos/shared/room-schemas';
import { logger } from '../../../lib/logger.js';
import {
  logRefusal,
  type RefusalReason,
  type RefusalVisibility,
} from '../../telemetry/refusals.js';
import type { AuthorRegistry } from '../author-registry.js';
import { addresseesOf } from '../mentions.js';
import {
  buildAgentDeclinedNotice,
  buildAgentGoneNotice,
  buildAgentLeftNotice,
  buildAgentHaltedNotice,
  buildAgentPausedNotice,
  buildPausedMidTurnNotice,
  buildAgentUnavailableNotice,
  buildRuntimeGoneNotice,
  buildBudgetNotice,
  buildBusyNotice,
  buildHaltedNotice,
  buildTurnFailedNotice,
  type TurnCut,
  buildSlotWaitNotice,
  buildWaitingNotice,
  BUSY_CONTEXTS,
  type AgentHaltOutcome,
  type BusyContext,
  type WaitingKind,
  type HandedOffWork,
} from './notice-copy.js';
import type { BudgetRefusalScope } from '../limits/turn-budget.js';

/** The cascade a written entry belongs to. */
export interface CascadeStamp {
  root: string;
  depth: number;
  /**
   * The turn writing this entry, when the writer knows it — the repeat rule's
   * unit (DOR-1434), so a turn that posts progress notes and then answers spends
   * one turn rather than four.
   *
   * Optional because two of the three writers here genuinely have no turn to
   * name: a notice is the room's own voice, and a post inheriting a stamp
   * through `activeTurnFor` is stamped from the live claim instead. Set on the
   * dispatcher's delivery, which holds the id outright.
   */
  dispatchId?: string;
}

/**
 * Why a turn produced no answer, when a member has to be told.
 *
 * Absent means the turn ran normally — a `null` `text` alongside no reason is
 * an agent that chose to stay quiet, which is conduct, not a fault, and the
 * room says nothing about it.
 *
 * - `busy` — the agent was already working, so no turn ran.
 * - `failed` — a turn ran and ended in an error, or never finished at all.
 * - `gone` — the member's directory no longer holds the agent it was added as,
 *   so no turn was even attempted. Never produced by a runner: the dispatcher
 *   decides it before a turn exists (ADR 260801-003051).
 * - `unavailable` — the room could not bind a `(room, agent)` session for this
 *   target, so no turn was even attempted. Never produced by a runner, for the
 *   same reason `gone` is not: the dispatcher decides this in `claimTargets`,
 *   before anything is claimed (DOR-1206).
 * - `runtime-gone` — the `(room, agent)` session is bound to a runtime this
 *   server is not running, so the turn was refused before it started (DOR-1720).
 *   The one reason that needs {@link SilenceContext.runtime}: its words name the
 *   program, and a line that said only "something isn't running" would leave the
 *   reader exactly where the `failed` line it replaces left them.
 * - `paused` — somebody paused the agent everywhere (spec `audit-trail` PR5), so
 *   the runner started no turn. Damps like `busy`: once per pause in a room,
 *   because the block clears only when the agent next takes a turn here, which
 *   it cannot do until the pause is lifted.
 */
export type RoomTurnUnanswered =
  'busy' | 'failed' | 'gone' | 'left' | 'unavailable' | 'runtime-gone' | 'paused';

/** How a notice reaches the room's durable log. */
export interface RoomNoticeWriter {
  postNotice(
    roomId: string,
    body: RoomEntryBody,
    cascade: CascadeStamp,
    replyTo?: string,
    sourceKey?: string
  ): RoomEntry;
}

/** Everything {@link RoomNoticeLog} is constructed from. */
export interface RoomNoticeLogDeps {
  writer: RoomNoticeWriter;
  /** Read-only here: used to tell a person's message from an agent's. */
  authors: AuthorRegistry;
  /**
   * An author's name as an agent reads it (`nameForAgents`, at the start of a
   * sentence), for a notice that names a PERSON: the text is stored, and the next turn reads it back, so the
   * operator must never be written into it as the registry's 'You' (DOR-2458).
   */
  nameForAgents(authorId: string): string | null;
}

/** Who a notice is about, named the way the room names them. */
export interface NoticeSubject {
  authorId: string;
  displayName: string;
}

/** What the caller knows about one silence, beyond the reason for it. */
export interface SilenceContext {
  /**
   * What the room KNOWS the agent is doing, for a `busy` reason. Ignored for
   * every other reason, which has nothing to describe.
   */
  busyWith?: BusyContext;
  /**
   * The runtime type the refused session is bound to, for a `runtime-gone`
   * reason. Ignored for every other reason.
   *
   * Carried rather than looked up here because the caller already holds it: the
   * refusal reaches the dispatcher as a `RoomTurnRuntimeGoneError` naming the
   * runtime, and re-reading `session_metadata` from the notice log to learn a
   * fact that came in on the error would be two answers to one question.
   */
  runtime?: string;
  /**
   * When the agent's pause began, for a `paused` reason. A second pause is new
   * news, so the line is damped once per pause, not once per agent. Ignored for
   * every other reason.
   */
  pausedAt?: string;
  /**
   * For a `paused` reason: the pause landed while the turn was running and
   * stopped it (DOR-3178), with the person who paused it, or `null` when no
   * person did. Absent when the turn was refused before it started.
   */
  pausedMidTurn?: { by: string | null };
  /**
   * For a `failed` reason with a usage limit: the room tried to move the agent
   * to another account and none had usage left, so the line says so and
   * `outOfUsageUntil` is the soonest any account is back. Ignored otherwise.
   */
  noOtherAccount?: boolean;
  /**
   * This message named this agent, even though no stored mention says so.
   *
   * The third route into {@link RoomNoticeLog.directlyAsked}, and it exists
   * because of a state the other two cannot see: a ghost claims no names, so a
   * person typing `@ana are you there?` at one produces an entry whose
   * `mentions` is EMPTY. Read through the stored list alone, the most direct
   * question in the room looks like ordinary chatter and is damped after the
   * first — the "answered 'are you there?' with silence" failure, arrived at
   * from the other side.
   *
   * **It is a third ROUTE, not a third rule**, and the distinction is the whole
   * safety of it: it is weighed only after the depth-0 and human-author guards
   * have both passed. Set beside them instead, it reopened the other half of the
   * failure this damping exists for — five AGENT-authored posts three deep in a
   * cascade, each quoting `@ana`, wrote five apologies about an agent no person
   * had asked anything. The bound that makes an undamped path safe (per
   * addressed message, and the sender sets the count) only holds while a PERSON
   * is the one addressing.
   */
  namedDirectly?: boolean;
  /**
   * The agent's account ran out of usage during this turn (DOR-2823): when it
   * resets, ISO 8601, or `null` when that is not known. Absent for any other
   * failure.
   */
  outOfUsageUntil?: string | null;
  /**
   * Why a failed turn failed (DOR-3012): the line names a refusal a person can
   * understand, and the log records the detail on every failure.
   */
  failure?: TurnFailure;
  /** For a `failed` reason: the turn was cut before it finished, as its saved record says. */
  cut?: TurnCut;
  /** The one key the line is written under (`room-outcome:<chainId>`), so two writers write it once. */
  sourceKey?: string;
  /** Told when the line could not be written, so a turn's frame leaves the line to the outbox. */
  failed?: () => void;
}

/**
 * How many keys each notice memory holds before forgetting the oldest.
 *
 * Notices are deduped in memory rather than by querying the log, because "has
 * the room already said Ana is busy?" is a question about a JSON body, and one
 * bounded set beats a `LIKE` over every entry. Losing a set on restart costs at
 * most one repeated line.
 */
const NOTICE_MEMORY = 512;

/**
 * What a room has already said about itself, and what it says next.
 *
 * Construction is cheap and side-effect free: an install with no rooms in it
 * pays for four empty sets.
 */
export class RoomNoticeLog {
  private readonly deps: RoomNoticeLogDeps;

  /**
   * `(room, cascade, agent)` triples a CASCADE refusal notice has already
   * named. Bounded FIFO: a cascade is short-lived, so forgetting the oldest
   * costs at most one repeated line.
   *
   * Per CASCADE is the right lifetime for this one and the wrong one for
   * {@link RoomNoticeLog.noticedSilence} — see its doc. The rooms spec says so
   * directly: "one notice per agent per cascade, not per refusal… a later
   * cascade may legitimately notice again."
   */
  private readonly noticedCascades = new Set<string>();

  /**
   * `(room, cascade, agent)` triples the room has already said an agent read and
   * did not reply (spec `tool-only-room-replies` §D6).
   *
   * **Its own set rather than a fourth reason inside
   * {@link RoomNoticeLog.noticedSilence}**, and the reason is the KEY SHAPE. The
   * five refusal reasons damp per `(room, agent, reason)` with no cascade in
   * them, because a refusal is a state that persists; this damps per CASCADE,
   * because a question is an event and a later question deserves an answer.
   * Sharing one set would put two key shapes in one memory with nothing but a
   * ULID's unlikeness keeping them apart, and — worse — would invite the next
   * reader to clear this one from {@link RoomNoticeLog.recovered}, which fires
   * on the very turns that arm it.
   *
   * Nothing clears it: a fresh cascade root IS the re-arm, and every message a
   * person types starts one.
   */
  private readonly noticedDeclines = new Set<string>();

  /**
   * `(room, author, reason)` triples the room has already reported as not
   * answering — one memory per REASON, not one per agent.
   *
   * **Keyed on the agent, NOT the cascade, and that is the whole point.** Every
   * message a person sends starts its own cascade root, so a cascade-keyed
   * memory never collides for this case: four agent-driven re-triggers of a busy
   * agent produced four identical apologies while the doc beside them claimed
   * one.
   *
   * **A person asking again is never damped by it**, and that exception is the
   * other half of the rule rather than a hole in it — see
   * {@link RoomNoticeLog.reportSilence}. The set exists to stop AGENTS
   * generating apologies; a person who types "are you there?" into a silent room
   * is owed an answer, and swallowing it produced exactly the dead air this
   * whole memory was meant to prevent.
   *
   * **The reason is in the key because the two are different news.** They used
   * to share one key, which was harmless only while a busy refusal and a failure
   * could not both be true of one live turn. They can now: a trigger refused
   * because the agent is mid-turn writes a busy line, and then THAT turn crashes
   * — and a shared key swallowed the `turn_failed` line, so the room's last word
   * was an invitation to wait for an agent that had already fallen over.
   * `failed` no longer consults the set at all (each error is distinct news,
   * room-participation spec §5.2), but it still records into it, because a
   * recorded failure is what a later busy line reads.
   *
   * Re-armed on recovery rather than on a clock, the way
   * {@link RoomNoticeLog.noticedBudget} re-arms: the moment that agent takes a
   * turn in that room and the room actually gets its OUTCOME — an answer, a
   * refusal, or a decision to stay quiet — EVERY reason's block is over and the
   * next one is news again.
   */
  private readonly noticedSilence = new Set<string>();

  /**
   * Which pause (by when it began) each `(room, agent)` was told about. A
   * `paused` line damps only within one pause: when the agent is paused again,
   * the room is told again, even if it never took a turn in between.
   */
  private readonly noticedPauseAt = new Map<string, string>();

  /**
   * `(room, agent)` pairs the room has already said are parked on a person.
   *
   * The shortest-lived memory here, and the shortest on purpose: it is cleared
   * when the TURN ends ({@link RoomNoticeLog.turnEnded}), not when the room next
   * hears from the agent. A turn that stops twice for two approvals says so
   * once; the next turn that stops says so again, because a second wait a person
   * has not been told about is exactly the forty-one minutes of silence this
   * notice exists to prevent (DOR-784).
   */
  private readonly noticedWaiting = new Set<string>();

  /**
   * Rooms that have already been told they are out of budget.
   *
   * Separate from the sets above, with a different lifetime and a different key
   * shape, because it answers a different question. Sharing one FIFO meant
   * budget keys were evicted non-deterministically by ordinary refusal traffic,
   * AND — worse — a room that was told once was never told again, since nothing
   * ever cleared the entry. A room silently refusing to reply after its first
   * hour is exactly the state a notice exists to prevent.
   *
   * Cleared the moment the room can spend again
   * ({@link RoomNoticeLog.budgetRecovered}), so the next exhaustion speaks up.
   * No clock needed: recovery IS the re-arm.
   */
  private readonly noticedBudget = new Set<string>();

  /**
   * What has already been told that work here was stopped, re-armed by the next
   * claim — for the reason the budget memory is: a second Stop press where
   * nothing has happened since the first is the same question asked twice, and
   * two identical lines about it are the over-participation this whole module
   * damps.
   *
   * **Two key shapes in one set, because there are two scopes of the same
   * news.** A bare room id is the room-wide stop; a `(room, agent)` key
   * ({@link agentNoticeKey}) is one agent stopped inside it. They never damp
   * each other: a room-wide stop after a per-agent one is a bigger statement
   * everybody needs, and a per-agent one after a room-wide one answers a
   * question the person asked about one member. Collision is impossible — the
   * pair key carries a separator no room id contains. Unbounded on purpose,
   * unlike the traffic-driven sets: it is bounded by the install's rooms and
   * their rosters, which is not something a busy room can grow.
   */
  private readonly noticedHalt = new Set<string>();

  constructor(deps: RoomNoticeLogDeps) {
    this.deps = deps;
  }

  /**
   * Say that an agent did not answer here — damped against agents, never
   * against the person asking.
   *
   * Three rules, and each one is a defect that reached a real room:
   *
   * 1. **A repeat that nobody directed at this agent is damped**, on
   *    `(room, agent, reason)` and never the cascade. Two kinds of traffic land
   *    here: an agent's reply re-triggering a busy colleague, which mints a
   *    fresh cascade root per hop so a cascade-keyed memory never collides; and
   *    a person's ORDINARY chatter reaching an `engaged` agent, which is the
   *    channel default and triggers that agent on every message for the length
   *    of its window. Neither asked this agent anything, and a line apiece is
   *    the over-participation the whole domain damps.
   * 2. **A message that ASKED this agent is never damped** — see
   *    {@link RoomNoticeLog.directlyAsked}. Leaving this out turned "say it
   *    once" into "say it once, ever": a room was observed answering "@X are
   *    you there?" with total silence, twice, because a busy line minutes
   *    earlier had armed the key and nothing had cleared it.
   *
   *    A direct question deserves a direct answer, every time it is asked. This
   *    cannot become a flood, because the bound is per ADDRESSED message and the
   *    sender is the one addressing: one dispatch triggers each agent once, so
   *    somebody gets back exactly as many lines as they wrote messages naming
   *    that agent. Nothing an agent does can inflate that count.
   * 3. **A failure is never damped either**, whoever triggered it
   *    (room-participation spec §5.2: each error is distinct news). A busy line
   *    can be a repeat of a state that has not changed; a turn that crashed is
   *    an event that just happened, and swallowing the second one leaves the
   *    room's last word describing a fault that has since been superseded.
   *
   *    `gone` damps like `busy` rather than like `failed`, and for the reason
   *    rule 1 gives: an agent that is not installed any more is a STATE, and it
   *    is the most persistent one here — every ordinary message in a channel
   *    where an `engaged` ghost sits would otherwise write another line saying
   *    the same unchanged thing. A person who names it still gets an answer
   *    every time they ask.
   *
   *    `unavailable` damps the same way, for a narrower reason: the one
   *    reachable cause is database contention on the `(room, agent)` session
   *    row, which a retry (the next message) routinely clears — so a burst of
   *    triggers that all land on the same contention is one line, not one per
   *    trigger, and a person who names the agent directly still gets told every
   *    time (DOR-1206).
   *
   * Every block clears the moment that agent's turn there reaches an OUTCOME —
   * {@link RoomNoticeLog.recovered}.
   *
   * @param room - The room the trigger was refused in.
   * @param entry - The entry whose trigger produced no answer.
   * @param agent - Who did not answer, named as the room names it. Deliberately
   *   not a claimed target: a trigger refused before it was claimed never became
   *   one, and it owes the same line as a turn that ran and could not.
   * @param reason - Why it stayed quiet, which picks the words.
   * @param dispatchId - The dispatch this refusal belongs to, or `null` when
   *   there is none. Required rather than ambient, and required rather than
   *   optional: a refusal decided in `claimTargets` runs synchronously inside
   *   `RoomService.post`, which for an agent's reply is inside the REPLYING
   *   agent's dispatch scope — so the ambient id there names somebody else.
   *   Every call site has to say which it is.
   * @param context - What else is known: what a busy agent is doing, and
   *   whether this message named it by a string no stored mention records.
   */
  reportSilence(
    room: Room,
    entry: RoomEntry,
    agent: NoticeSubject,
    reason: RoomTurnUnanswered,
    dispatchId: string | null,
    context: SilenceContext = {}
  ): void {
    const busyWith = context.busyWith ?? 'unknown';
    const key = silenceKey(room.id, agent.authorId, dampReason(reason, busyWith));
    if (reason === 'paused') this.rearmForNewPause(key, context.pausedAt ?? '');
    const asked = directlyAsked(
      this.deps.authors,
      room,
      entry,
      agent.authorId,
      context.namedDirectly === true
    );
    const damped = reason !== 'failed' && !asked && this.noticedSilence.has(key);
    // Every refusal, damped ones included. A room that went forty-one minutes
    // saying nothing left three lines in the log to explain it, and the two
    // silences that mattered most — the ones a damping key swallowed — left
    // none at all.
    //
    // **The level follows the visibility, and that is the whole amendment.** A
    // damped refusal is one the person was never told about, so this line is the
    // only place it exists; filing it at `info` beside the ones they DID see
    // makes it invisible a second time.
    const record = (visibility: RefusalVisibility): void =>
      logRefusal('[rooms] an agent did not answer', {
        reason: REFUSAL_FOR_SILENCE[reason],
        visibility,
        dispatchId,
        roomId: room.id,
        authorId: agent.authorId,
        entryId: entry.id,
        detail: {
          cascadeRoot: entry.cascadeRoot,
          ...(reason === 'busy' ? { busyWith } : {}),
          // Named in the log as well as in the room, so `group_by(.reason)` over
          // a `runtime_gone` run can say WHICH program an install is missing
          // without reading the prose back out of the notice.
          ...(context.runtime !== undefined ? { runtime: context.runtime } : {}),
          // Why a failed turn failed, on every one (DOR-3012).
          ...(context.failure !== undefined ? { failedBecause: context.failure.detail } : {}),
          ...(context.failure?.refusal !== undefined ? { refusal: context.failure.refusal } : {}),
        },
      });
    if (damped) {
      record('damped');
      return;
    }
    const body = SILENCE_BODIES[reason](agent, { ...context, busyWith });
    // Reported AFTER the write, so `visibility` says what actually happened
    // rather than what was intended: a notice the room could not write (an
    // archive between the post and the notice) leaves the person as uninformed
    // as a damped one, and the line has to say so.
    const written = this.writeNotice(room, entry, agent.authorId, body, context.sourceKey);
    record(written ? 'shown' : 'silent');
    if (!written) context.failed?.();
    if (written) {
      // Recorded even when it was never consulted. A failure that writes
      // unconditionally still arms the key a LATER busy line reads, which is
      // what keeps "one busy line per state" true after an error.
      remember(this.noticedSilence, key);
    }
  }

  /**
   * Say, once per turn, that an agent has stopped and is waiting on a person.
   *
   * **This is the incident's own notice.** On 2026-07-31 agents in a room sat
   * silent for up to forty-one minutes because their turns had stopped on a
   * tool-approval prompt that only their own session showed. The room said
   * nothing, the log said nothing, and ten minutes later each prompt auto-denied
   * — so from inside the room a working agent and a broken one looked identical.
   * A turn parked on a person is a turn that will produce nothing until that
   * person acts, and the room is where they are.
   *
   * Damped on `(room, agent)` for the life of the TURN, not the life of the
   * conversation: a turn that stops twice says so once, and the next turn that
   * stops says so again. {@link RoomNoticeLog.turnEnded} is what clears it, so
   * the key cannot outlive the wait it describes.
   *
   * @param room - The room whose turn is parked.
   * @param entry - The entry that triggered the turn, for the cascade stamp.
   * @param agent - The agent that is waiting.
   * @param waiting.kind - What sort of answer it is waiting for; picks the words.
   * @param waiting.toolName - The tool an approval is about, for the log only.
   * @param waiting.cardRoomId - The room the approval card is shown in, if any.
   */
  reportWaiting(
    room: Room,
    entry: RoomEntry,
    agent: NoticeSubject,
    waiting: { kind: WaitingKind | 'slot'; toolName?: string; cardRoomId?: string }
  ): void {
    // A slot wait keeps its own memory: it is not a person-wait, and a turn
    // that waited for a slot and then stopped on an approval must still say so
    // (DOR-3012).
    const slot = waiting.kind === 'slot';
    const key = agentNoticeKey(room.id, agent.authorId) + (slot ? SLOT_WAIT_SUFFIX : '');
    const damped = this.noticedWaiting.has(key);
    // Not a refusal — nothing was declined, the turn is simply parked — so it
    // keeps `info` and stays outside `logRefusal`. It carries `damped` for the
    // same reason a refusal carries `visibility`: a wait nobody was told about
    // is the forty-one minutes this notice exists to prevent.
    logger.info(
      slot
        ? '[rooms] a turn is waiting for a free agent slot'
        : '[rooms] a turn stopped to wait for a person',
      {
        roomId: room.id,
        authorId: agent.authorId,
        kind: waiting.kind,
        ...(waiting.toolName !== undefined ? { toolName: waiting.toolName } : {}),
        damped,
        entryId: entry.id,
      }
    );
    if (damped) return;
    const body =
      waiting.kind === 'slot'
        ? buildSlotWaitNotice(agent.displayName, agent.authorId)
        : buildWaitingNotice(agent.displayName, agent.authorId, waiting.kind, {
            cardHere: waiting.cardRoomId === room.id,
          });
    if (this.writeNotice(room, entry, agent.authorId, body)) remember(this.noticedWaiting, key);
  }

  /**
   * Say once, per agent per cascade, that the guard stopped an exchange.
   *
   * Per cascade because that is what the rule is about: this conversation went
   * around enough times, and a later one may legitimately say so again (rooms
   * spec §6). Deliberately a different memory from
   * {@link RoomNoticeLog.noticedSilence}, which answers a different question
   * with a different lifetime.
   *
   * @param room - The room the refusal happened in.
   * @param entry - The entry whose trigger was refused.
   * @param authorId - The agent that was refused.
   * @param body - The notice copy, from `notice-copy.ts`.
   * @param cause - Which guard rule refused, for the log.
   * @param dispatchId - The dispatch this refusal belongs to, or `null` when
   *   there is none — which is every reachable case today, since a target the
   *   guard refuses is never claimed and so never mints one.
   */
  announce(
    room: Room,
    entry: RoomEntry,
    authorId: string,
    body: RoomEntryBody,
    cause: 'cascade_depth' | 'cascade_repeat',
    dispatchId: string | null
  ): void {
    const key = cascadeNoticeKey(room.id, entry.cascadeRoot, authorId);
    const record = (visibility: RefusalVisibility): void =>
      logRefusal('[rooms] the guard stopped an exchange', {
        reason: cause,
        visibility,
        dispatchId,
        roomId: room.id,
        authorId,
        entryId: entry.id,
        detail: { cascadeRoot: entry.cascadeRoot, cascadeDepth: entry.cascadeDepth },
      });
    if (this.noticedCascades.has(key)) {
      record('damped');
      return;
    }
    // Remembered only once it is actually in the log. Marking first meant a
    // cascade whose FIRST notice threw went silent for good — precisely the
    // state the notice exists to prevent.
    const written = this.writeNotice(room, entry, authorId, body);
    record(written ? 'shown' : 'silent');
    if (written) remember(this.noticedCascades, key);
  }

  /**
   * Say once, per exhaustion, that the room is out of automatic turns.
   *
   * Keyed on the ROOM rather than the cascade, because the budget is a property
   * of the room: a caller minting a fresh cascade per message would otherwise
   * get a fresh notice per message, turning the thing that reports a flood into
   * part of it. Re-armed as soon as the room can spend again, so "once" means
   * once per exhaustion and not once ever.
   *
   * @param room - The room that ran out.
   * @param entry - The entry whose trigger could not be afforded.
   * @param scope - Which cap refused, so the copy points at the right setting.
   * @param dispatchId - The dispatch this refusal belongs to. Unlike the guard's,
   *   a budget refusal DOES have one: the target has already survived the guard
   *   and been given an id by the time the room is asked to afford it.
   */
  reportBudget(
    room: Room,
    entry: RoomEntry,
    scope: BudgetRefusalScope,
    dispatchId: string | null
  ): void {
    const record = (visibility: RefusalVisibility): void =>
      logRefusal('[rooms] the room is out of automatic turns', {
        reason: 'room_budget',
        visibility,
        dispatchId,
        roomId: room.id,
        entryId: entry.id,
        detail: { scope },
      });
    if (this.noticedBudget.has(room.id)) {
      record('damped');
      return;
    }
    const written = this.writeNotice(room, entry, null, buildBudgetNotice(scope));
    record(written ? 'shown' : 'silent');
    if (written) this.noticedBudget.add(room.id);
  }

  /**
   * A person's name as a room line names them: never the registry's 'You',
   * because the next turn reads the line back (DOR-2458).
   *
   * @param authorId - The person.
   */
  nameOf(authorId: string): string {
    return this.deps.nameForAgents(authorId) ?? 'Somebody';
  }

  /**
   * Say in the room that an agent's seat moved to a fresh session (the
   * `agent_reseated` line). One line per move and never damped: each move is
   * its own news, and a seat moves at most once per message it answers.
   *
   * @param room - The room.
   * @param entry - The message the move was made to answer, for the cascade
   *   stamp and the thread; `null` for a move nobody's message caused (by hand).
   * @param body - The line, from `buildAgentReseatedNotice`.
   * @param keyed - The key a turn's line is written under, when the move is that turn's line.
   * @returns Whether it landed.
   */
  reportReseat(
    room: Room,
    entry: RoomEntry | null,
    body: RoomEntryBody,
    keyed: Pick<SilenceContext, 'sourceKey' | 'failed'> = {}
  ): boolean {
    const about = body.subjectAuthorId ?? null;
    if (entry !== null) {
      const written = this.writeNotice(room, entry, about, body, keyed.sourceKey);
      if (!written) keyed.failed?.();
      return written;
    }
    const written = this.write(room.id, body, about, {
      cascade: { root: room.id, depth: 0 },
      ...(keyed.sourceKey !== undefined ? { sourceKey: keyed.sourceKey } : {}),
    });
    if (!written) keyed.failed?.();
    return written;
  }

  /**
   * Write one notice into the room, reporting whether it landed.
   *
   * @param room - The room it belongs in.
   * @param entry - The entry it is about, for the cascade stamp and the thread.
   * @param authorId - Who the notice is about, for the failure log. `null` when
   *   it is about the room rather than a member.
   * @param body - The notice copy.
   * @param sourceKey - The one key it is written under, when it has one.
   * @returns `false` when the write failed, so no caller records a line the
   *   room never got.
   */
  private writeNotice(
    room: Room,
    entry: RoomEntry,
    authorId: string | null,
    body: RoomEntryBody,
    sourceKey?: string
  ): boolean {
    // Reported where the exchange happened. A refusal at the channel's top
    // level, about a back-and-forth three replies deep inside a thread, is a
    // notice the reader cannot connect to anything.
    return this.write(room.id, body, authorId, {
      cascade: { root: entry.cascadeRoot, depth: entry.cascadeDepth },
      ...(entry.threadRootEntryId !== null ? { replyTo: entry.threadRootEntryId } : {}),
      ...(sourceKey !== undefined ? { sourceKey } : {}),
    });
  }

  /**
   * Put one notice on the room's log, reporting whether it landed.
   *
   * **The single writer, and it is single on purpose.** Every notice in this
   * domain goes through here, so the failure handling below is written once and
   * cannot drift — a second call site that hand-rolled its own `try` was the
   * shape that let a halt in an archived room throw where every other notice
   * degraded (`.claude/rules/room-conduct.md`, "a refusal is visible").
   *
   * @param roomId - The room the notice belongs to.
   * @param body - The notice copy, from `notice-copy.ts`.
   * @param about - Who it is about, for the failure log. `null` when it is about
   *   the room rather than a member.
   * @param where.cascade - The cascade to stamp it with.
   * @param where.replyTo - The thread it belongs under, when it belongs in one.
   * @param where.sourceKey - The one key it is written under, when it has one.
   * @returns `false` when the write failed.
   */
  private write(
    roomId: string,
    body: RoomEntryBody,
    about: string | null,
    where: { cascade: CascadeStamp; replyTo?: string; sourceKey?: string }
  ): boolean {
    try {
      this.deps.writer.postNotice(roomId, body, where.cascade, where.replyTo, where.sourceKey);
      return true;
    } catch (err) {
      // Refusals are evaluated synchronously inside `post`, so a throw here
      // would surface as a failure of the message that was already committed —
      // the poster would see their own successful post 500. The room being
      // archived between the post and the notice is the reachable case.
      logger.warn('[rooms] could not write a room notice', {
        roomId,
        authorId: about,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /**
   * Say that somebody stopped everything running in this room.
   *
   * Damped on the ROOM, and re-armed by the next claim
   * ({@link RoomNoticeLog.workStarted}) rather than by a clock — the same shape
   * the budget memory uses, for the same reason. Pressing Stop twice in a room
   * that is already quiet is one question asked twice, and answering it twice
   * puts the thing that reports over-participation into it.
   *
   * The notice is stamped as its OWN cascade: a halt answers no message, so
   * inheriting the provenance of one would put it inside an exchange it had
   * nothing to do with.
   *
   * @param room - The room that was stopped.
   * @param stopped - How many in-flight turns were interrupted. `0` is a real
   *   answer and still speaks: it says the room was already idle.
   * @param handedOff - Work this room handed to an agent's own chat that is
   *   still going there, which this Stop did not reach (DOR-5563).
   */
  reportHalted(room: Room, stopped: number, handedOff: HandedOffWork[] = []): void {
    if (this.noticedHalt.has(room.id)) return;
    if (
      this.write(room.id, buildHaltedNotice(stopped, handedOff), null, {
        cascade: { root: room.id, depth: 0 },
      })
    ) {
      this.noticedHalt.add(room.id);
    }
  }

  /**
   * Say that somebody stopped one agent here.
   *
   * Damped on `(room, agent)` and re-armed by that agent's next claim, the same
   * shape and the same reason as the room-wide key beside it: what makes a
   * second line a repeat is that nothing happened in between. Two presses on Ana
   * in a quiet room are one line. Ana and then Bo are two, because they are two
   * different statements about two different members.
   *
   * The room key and the per-agent keys never damp each other. A room-wide stop
   * after a per-agent one is a bigger statement that everybody in the room
   * needs, and a per-agent one after a room-wide one answers a question the
   * person asked about one member.
   *
   * Stamped as its own cascade, like the room-wide halt: a stop answers no
   * message, so inheriting one's provenance would file it inside an exchange it
   * had nothing to do with.
   *
   * @param room - The room.
   * @param about - Who stopped whom, and what the stop found.
   * @param about.byAuthorId - The person who pressed Stop.
   * @param about.subjectAuthorId - The agent that was stopped.
   * @param about.outcome - What the stop found.
   */
  reportAgentHalted(
    room: Room,
    about: { byAuthorId: string; subjectAuthorId: string; outcome: AgentHaltOutcome }
  ): void {
    const key = agentNoticeKey(room.id, about.subjectAuthorId);
    if (this.noticedHalt.has(key)) return;
    // Both rows exist: the caller passed `requirePersonAuthor` a moment ago, and
    // the subject passed the roster check. The fallbacks cover a row deleted
    // between those checks and this line, and say something true either way.
    const personName = this.deps.nameForAgents(about.byAuthorId) ?? 'Somebody';
    const agentName = this.deps.authors.getById(about.subjectAuthorId)?.displayName ?? 'An agent';
    if (
      this.write(
        room.id,
        buildAgentHaltedNotice(personName, agentName, about.subjectAuthorId, about.outcome),
        about.subjectAuthorId,
        { cascade: { root: room.id, depth: 0 } }
      )
    ) {
      this.noticedHalt.add(key);
    }
  }

  /**
   * An agent started working in this room, so a stop is worth reporting again.
   *
   * Recovery IS the re-arm, exactly as it is for the budget: what makes a second
   * halt notice a repeat is that nothing has happened since the first one, and a
   * claim being taken is precisely something happening.
   *
   * Clears BOTH keys: the room's, because a claim being taken is something
   * happening in the room, and this agent's, because it is something happening
   * to this agent. Another agent's claim re-arms the room line and leaves this
   * agent's alone, which is the honest split — nothing has happened to Ana just
   * because Bo started working.
   *
   * @param roomId - The room a claim was just taken in.
   * @param authorId - The agent that took it.
   */
  workStarted(roomId: string, authorId: string): void {
    this.noticedHalt.delete(roomId);
    this.noticedHalt.delete(agentNoticeKey(roomId, authorId));
  }

  /**
   * An agent's turn in this room reached an outcome, so every block on saying it
   * went quiet is over.
   *
   * Recovery IS the re-arm: the next time it cannot answer, the room says so
   * again — for every reason, because an answer landing is evidence against all
   * of them at once.
   *
   * @param roomId - The room the turn ran in.
   * @param authorId - The agent that answered, refused, or chose to stay quiet.
   */
  recovered(roomId: string, authorId: string): void {
    this.noticedPauseAt.delete(silenceKey(roomId, authorId, 'paused'));
    for (const reason of SILENCE_REASONS) {
      if (reason !== 'busy') {
        this.noticedSilence.delete(silenceKey(roomId, authorId, reason));
        continue;
      }
      // `busy` damps per CONTEXT, so recovery has to clear per context too —
      // see {@link dampReason}. Enumerated rather than pattern-matched, so a new
      // context cannot be left armed past its own recovery.
      for (const busyWith of BUSY_CONTEXTS) {
        this.noticedSilence.delete(silenceKey(roomId, authorId, dampReason(reason, busyWith)));
      }
    }
  }

  /**
   * Forget a `paused` line told about an earlier pause, so this one is news.
   *
   * @param key - The `(room, agent, paused)` silence key.
   * @param pausedAt - When the pause being reported began.
   */
  private rearmForNewPause(key: string, pausedAt: string): void {
    if (this.noticedPauseAt.get(key) === pausedAt) return;
    this.noticedSilence.delete(key);
    this.noticedPauseAt.set(key, pausedAt);
  }

  /**
   * An agent's turn in this room ended, however it ended.
   *
   * Only the waiting memory clears here, and the narrowness is the point: a turn
   * that ended is a wait that is over, whether the person answered the prompt or
   * it timed out. Whether the agent went QUIET is a different question with a
   * different answer, settled by {@link RoomNoticeLog.recovered}.
   *
   * @param roomId - The room the turn ran in.
   * @param authorId - The agent whose turn ended.
   */
  turnEnded(roomId: string, authorId: string): void {
    this.noticedWaiting.delete(agentNoticeKey(roomId, authorId));
    this.noticedWaiting.delete(agentNoticeKey(roomId, authorId) + SLOT_WAIT_SUFFIX);
  }

  /**
   * The room can spend on automatic turns again, so the next exhaustion is news.
   *
   * @param roomId - The room that just reserved a turn.
   */
  budgetRecovered(roomId: string): void {
    this.noticedBudget.delete(roomId);
  }

  /**
   * Say that an agent somebody ASKED ran its turn and chose not to reply (spec
   * `tool-only-room-replies` §D6).
   *
   * **The gate is {@link directlyAsked} and nothing else**, which is the split
   * room-participation spec §10.2.2 settled and this does not re-derive: the
   * obligation attaches to being ASKED, never to running a turn. A person named
   * this agent, or wrote to it in a DM, so E1 says the question is answered
   * visibly or declined visibly. An AMBIENT trigger — an `engaged` seat, the
   * fallback seat, ordinary chatter — writes nothing durable, ever, because E7
   * says silence must be free and that is the common case this whole feature
   * exists to make cheap.
   *
   * **Damped per CASCADE, and that scope is the whole correctness of it.** The
   * key is `(room, agent, cascadeRoot)` — the same shape `cascadeNoticeKey`
   * uses, and for the same reason: a later exchange may legitimately say this
   * again. A `(room, agent)` key with no cascade in it was tried first and is a
   * bug: it never expires, so a person who asked on Tuesday, got one line, and
   * asked something else entirely on Wednesday would get SILENCE — the exact
   * dead air E1 and this notice exist to prevent, and the inverse of
   * {@link RoomNoticeLog.reportSilence}'s own rule that a direct question is
   * never damped.
   *
   * **It cannot become a flood, because the bound is the SENDER's own typing.**
   * `directlyAsked` requires depth 0 and a human author, so every message that
   * reaches here starts its own cascade: somebody gets back exactly as many
   * lines as they wrote questions, and nothing an agent does can inflate that
   * count. Messages typed in one breath gather into ONE turn (RP8) and earn one
   * line between them, which is the collect window doing the work rather than
   * damping.
   *
   * **So the key damps nothing reachable today, and it is here anyway**, which
   * is worth stating rather than leaving as a puzzle. One entry produces one
   * dispatch per agent and `deliver` runs once per turn, so a second declined
   * turn under one root cannot happen now. The guard is what stops a future
   * re-dispatch under one root from spraying — `cascadeNoticeKey` above carries
   * its scope on the same terms.
   *
   * @param room - The room the message landed in.
   * @param entry - The entry that asked, for the cascade stamp and the thread.
   * @param agent - The agent that declined, named as the room names it.
   * @param dispatchId - The turn this belongs to, for the refusal log.
   * @param namedDirectly - This message named the agent by a string no stored
   *   mention records — see {@link SilenceContext.namedDirectly}.
   * @param keyed - The one key the line is written under, and who to tell when it could not be
   *   written, as {@link SilenceContext}.
   * @returns Whether a line was written, so a caller can count near-misses.
   */
  reportDeclined(
    room: Room,
    entry: RoomEntry,
    agent: NoticeSubject,
    dispatchId: string | null,
    namedDirectly = false,
    keyed: Pick<SilenceContext, 'sourceKey' | 'failed'> = {}
  ): boolean {
    if (!directlyAsked(this.deps.authors, room, entry, agent.authorId, namedDirectly)) return false;
    const key = cascadeNoticeKey(room.id, entry.cascadeRoot, agent.authorId);
    const record = (visibility: RefusalVisibility): void =>
      logRefusal('[rooms] an agent read a question and did not reply', {
        reason: 'agent_declined',
        visibility,
        dispatchId,
        roomId: room.id,
        authorId: agent.authorId,
        entryId: entry.id,
        detail: { cascadeRoot: entry.cascadeRoot },
      });
    if (this.noticedDeclines.has(key)) {
      record('damped');
      return false;
    }
    const written = this.writeNotice(
      room,
      entry,
      agent.authorId,
      buildAgentDeclinedNotice(agent.displayName, agent.authorId),
      keyed.sourceKey
    );
    record(written ? 'shown' : 'silent');
    if (!written) keyed.failed?.();
    if (written) remember(this.noticedDeclines, key);
    return written;
  }
}

/**
 * Whether a person put THIS agent's name on this message.
 *
 * The narrow reading, and the narrowness is the point. An earlier revision
 * asked only "did a human write this, at depth 0", which is every message
 * anybody types — and `engaged` is the channel default, so an agent addressed
 * once stays triggerable by ordinary chatter for the length of its window.
 * Four unrelated messages while one agent ran late produced four apologies
 * about an agent nobody had asked anything. That is the flood this damping
 * exists to prevent, arrived at from the other side.
 *
 * Three conditions:
 *
 * - **Depth 0**, so an agent cannot buy itself an exemption. An agent's own
 *   post inherits the turn it was made inside, and an un-provenanced one is
 *   stamped at the ceiling by `deriveCascade` — but that rule lives in another
 *   module, and this costs one comparison to not depend on it.
 * - **Written by a human.** Not the same question as depth 0: a community's
 *   cached remote members will fill this table with other people
 *   (ADR 260727-184933 D6), and the rule should still read correctly then.
 * - **Addressed to this agent** — named in `entry.mentions`, or in a direct
 *   message, where every message a person sends is addressed to whoever is on
 *   the other side and no `@` is needed to mean it. A third route exists for
 *   the one case a stored mention cannot record — see
 *   {@link SilenceContext.namedDirectly}.
 *
 * `mentions` is the resolved list stored at write time, never a re-parse of
 * the text (`.claude/rules/room-conduct.md`), so this asks exactly the question
 * addressing asked and cannot drift from it.
 *
 * **Exported because it now decides two things, and one copy is what keeps them
 * honest** (spec `tool-only-room-replies` §D6). It has always decided DAMPING —
 * whether a refusal the room was going to write anyway is a repeat. It now also
 * decides whether {@link RoomNoticeLog.reportDeclined} writes AT ALL. Two copies
 * of this predicate is how both measured incidents above come back, one at a
 * time.
 *
 * @param authors - Read-only author lookup, used only to tell a person's message
 *   from an agent's.
 * @param room - The room the message landed in; its kind decides the DM case.
 * @param entry - The entry whose trigger produced no answer.
 * @param agentAuthorId - The agent that did not answer.
 * @param namedDirectly - The caller saw this message name this agent by a
 *   string no stored mention records. **Weighed AFTER the two guards above,
 *   never instead of them** — see {@link SilenceContext.namedDirectly}.
 * @returns Whether a person addressed this agent with this message.
 */
export function directlyAsked(
  authors: Pick<AuthorRegistry, 'getById'>,
  room: Room,
  entry: RoomEntry,
  agentAuthorId: string,
  namedDirectly = false
): boolean {
  if (entry.cascadeDepth !== 0) return false;
  if (authors.getById(entry.authorId)?.kind !== 'human') return false;
  // A cc asked nothing, so a cc'd agent's quiet is not a silence (DOR-3401).
  return room.kind === 'dm' || addresseesOf(entry).includes(agentAuthorId) || namedDirectly;
}

/**
 * Separator for a notice-memory key. Named, rather than a literal in a template,
 * because it used to be an invisible NUL that a doc comment described as a space
 * — and the next reader wrote a lookup against the space.
 */
const NOTICE_KEY_SEPARATOR = '\u0000';

/** Marks a slot wait's key in the waiting memory, apart from a person-wait's. */
const SLOT_WAIT_SUFFIX = `${NOTICE_KEY_SEPARATOR}slot`;

/**
 * The `(room, agent)` identity, for map keys only. Nothing parses it back apart.
 *
 * The grain of what the room has already said about ONE agent in ONE room. The
 * absence of a cascade is the design: every message a person sends starts its
 * own, so a cascade in this key would never collide with anything.
 */
function agentNoticeKey(roomId: string, authorId: string): string {
  return [roomId, authorId].join(NOTICE_KEY_SEPARATOR);
}

/**
 * A `(room, agent, reason)` key: whether the room has already said THIS about
 * why that agent did not answer. One memory per reason, so a busy line and a
 * failure line each get their own "once".
 */
function silenceKey(roomId: string, authorId: string, reason: string): string {
  return [roomId, authorId, reason].join(NOTICE_KEY_SEPARATOR);
}

/**
 * What a silence damps AGAINST — the reason, and for `busy` the context too.
 *
 * **`busy` alone is not one state, and treating it as one hid a line.** Two very
 * different things reach it: a stranger holding the agent's own session
 * (`unknown`), and this room giving up on a message that had been waiting on the
 * agent for the best part of an hour (`held-too-long`). Under one key an
 * un-recovered `unknown` swallowed the expiry line — and for an UNDIRECTED
 * message (an engaged seat, no `@mention`, not a DM) nothing re-armed it, so the
 * lane promised an answer, cleared, and the room said nothing at all. That is
 * the invisible refusal `.claude/rules/room-conduct.md` forbids.
 *
 * Splitting the key keeps the anti-spray property inside each context — a second
 * expiry before the agent answers again is still one line — while stopping one
 * state from speaking for the other.
 *
 * @param reason - Why the turn produced nothing.
 * @param busyWith - What the room knows it was doing. Read only for `busy`.
 */
function dampReason(reason: RoomTurnUnanswered, busyWith: BusyContext): string {
  return reason === 'busy' ? `${reason}:${busyWith}` : reason;
}

/**
 * A `(room, cascade, agent)` key: whether this exchange has already been told
 * that the guard stopped it here. Cascade-scoped because the guard's rule is —
 * a later exchange may legitimately say so again.
 */
function cascadeNoticeKey(roomId: string, cascadeRoot: string, authorId: string): string {
  return [roomId, cascadeRoot, authorId].join(NOTICE_KEY_SEPARATOR);
}

/**
 * Every reason a silence can be reported for, so recovery can clear them all
 * without a caller remembering to list them.
 *
 * **Written as a keyed object because that is the only shape the compiler
 * checks for completeness.** The obvious version — a `readonly RoomTurnUnanswered[]`
 * array, however it is asserted — only ever proves that each element BELONGS to
 * the union, which `['busy']` satisfies just as happily as this does. A missing
 * reason there compiles clean and costs a person the notice it was meant to
 * re-arm: that agent's block would outlive its recovery and stay silent for
 * good. `Record<RoomTurnUnanswered, true>` is the assertion that runs the other
 * way — every member must appear — so adding a reason to the union without
 * adding it here is a type error at this line rather than a bug in a room.
 */
const SILENCE_REASONS = Object.keys({
  busy: true,
  failed: true,
  gone: true,
  left: true,
  unavailable: true,
  'runtime-gone': true,
  paused: true,
} satisfies Record<RoomTurnUnanswered, true>) as RoomTurnUnanswered[];

/**
 * The words each reason writes into the room, as a total map for the reason
 * {@link SILENCE_REASONS} is a keyed object: a reason added to the union without
 * words here is a type error at this line, not an agent that goes quiet with no
 * notice at all.
 */
const SILENCE_BODIES: Record<
  RoomTurnUnanswered,
  (agent: NoticeSubject, context: SilenceContext & { busyWith: BusyContext }) => RoomEntryBody
> = {
  busy: (agent, { busyWith }) => buildBusyNotice(agent.displayName, agent.authorId, busyWith),
  failed: (agent, { outOfUsageUntil, failure, noOtherAccount, cut }) =>
    buildTurnFailedNotice(
      agent.displayName,
      agent.authorId,
      outOfUsageUntil,
      failure?.refusal,
      noOtherAccount,
      cut
    ),
  gone: (agent) => buildAgentGoneNotice(agent.displayName, agent.authorId),
  left: (agent) => buildAgentLeftNotice(agent.displayName, agent.authorId),
  unavailable: (agent) => buildAgentUnavailableNotice(agent.displayName, agent.authorId),
  'runtime-gone': (agent, { runtime }) =>
    buildRuntimeGoneNotice(agent.displayName, agent.authorId, runtime),
  paused: (agent, { pausedMidTurn }) =>
    pausedMidTurn
      ? buildPausedMidTurnNotice(agent.displayName, agent.authorId, pausedMidTurn.by)
      : buildAgentPausedNotice(agent.displayName, agent.authorId),
};

/**
 * Which closed-union refusal reason each silence is filed under, total for the
 * same reason: `jq 'group_by(.reason)'` has to be able to tell a busy agent from
 * a crashed one from one that is not installed any more.
 */
const REFUSAL_FOR_SILENCE: Record<RoomTurnUnanswered, RefusalReason> = {
  busy: 'agent_busy',
  failed: 'turn_failed',
  gone: 'agent_gone',
  left: 'agent_left',
  unavailable: 'session_bind_failed',
  'runtime-gone': 'runtime_gone',
  paused: 'agent_paused',
};

/**
 * Record a key, evicting the oldest when the set is full.
 *
 * Bounded because these sets are only ever added to by traffic: a room nobody
 * is watching should not be able to grow one without limit.
 *
 * @param seen - The FIFO set to record into.
 * @param key - The key that just earned its place.
 */
function remember(seen: Set<string>, key: string): void {
  if (seen.size >= NOTICE_MEMORY) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  seen.add(key);
}

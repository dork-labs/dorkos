/**
 * Re-seating: moving an agent's room seat to a fresh session so it keeps
 * answering (Re-seat P0). A seat is the `(room, agent)` session binding.
 *
 * Three things move a seat, and every one goes through {@link RoomSeatMover.reseat},
 * the one shared function:
 *
 * - **Its transcript expired** (Claude Code removes old ones): start a fresh
 *   session in the same seat, with no account change.
 * - **A person moved it** (`rooms.reseat`), or its own agent (DOR-3145).
 * - **Its earlier chat stopped on a server error** (failed-seat recovery).
 *
 * **An account that cannot take a turn is not the mover's** (DOR-5190): the
 * turn port's admission carries the turn on in a new chat on another account,
 * by the one rule every kind of turn uses, and the room hears it from the
 * hand-over and says it once. After a turn ran into a limit the mover only
 * asks that rule whether another account can take it
 * ({@link SeatMoverDeps.accountOutlook}), so the room answers the message again
 * or says when the soonest account is back.
 *
 * What a move carries, in order, and why each is not optional:
 *
 * 1. The old seat's settings row, through `reseatSettings` (Security Must 1),
 *    written BEFORE the first turn so the room's new-session seed never applies.
 *    A seat that stored no mode moves at the mode it ran at
 *    ({@link SeatMoverDeps.effectiveModeOf}), never the runtime's bare default.
 * 2. The old seat's marks (`carrySessionMarks`, Must 2), so a stranger's words in
 *    the summary stay marked. They are read once the summary is written. A move
 *    that carries the summary also saves the old chat's records on the new
 *    chat's row, with the binding: if they cannot be saved, the seat stays.
 * 3. A one-shot pending launch for the seat: the account to start on (a launch
 *    hint, honoured only for a session with no transcript, so "Runs on" is
 *    never changed) and the summary. The dispatcher takes it on the seat's next
 *    turn and it is gone.
 * 4. One Activity entry (Must 6).
 *
 * The room's line is the dispatcher's to write: only it knows whether the room
 * has outsiders, which decides whether accounts are named (Must 7).
 *
 * @module services/rooms/reseat/seat-mover
 */
import {
  replaceRoomSeat,
  type FailedSeatCandidate,
  type SeatReplacementPlan,
} from './seat-replacement.js';
import type { SeatMoveWrite } from '../session-bindings/room-session-ledger.js';
import type { RequiredRoomLaunchStore } from './required-launch-store.js';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import type { DeclaredPermissionModes } from '@dorkos/shared/permission-semantics';
import type { SessionSettings } from '@dorkos/shared/schemas';
import { logger } from '../../../lib/logger.js';
import { mayAutoPick, type RankedAccount } from '../../core/usage/account-ranking.js';
import type { ReseatNoticeReason } from '../notices/notice-copy.js';
import type { AccountPreview } from '../../runs/index.js';
import {
  canTakeWork,
  highestUsedPct,
  isMainAccount,
  pickReseatAccount,
  reseatCandidates,
} from './reseat-accounts.js';

/** The runtime whose accounts can run out and be moved between. */
export const RESEAT_RUNTIME = 'claude-code';

/**
 * Whether an AGENT may move its own seat with the `reseat` tool (Security
 * Must 5). A tool that lets an agent spend another account widens what agents
 * can do, so it is on only with the owner's own yes (DOR-3145), and only within their
 * four limits:
 *
 * 1. only when its account is at {@link AGENT_RESEAT_MIN_PCT}% usage or more;
 * 2. a line in the room every time it moves;
 * 3. never onto Main or `claude-ab1` (the main account, and any account a person
 *    kept out of automatic moves, which is how `claude-ab1` is kept out);
 * 4. a turn that read outside content can't trigger a move, and an agent can
 *    never move another agent's seat ({@link mayReseatByHand}).
 *
 * 1 and 3 are {@link RoomSeatMover.byHand}'s; 2 is the room's line, which every
 * by-hand move writes. The automatic move does not read the switch.
 */
export const AGENT_MAY_RESEAT_OWN_SEAT = true;

/**
 * How far through its 5-hour or weekly window the seat's account must be before
 * its agent may move it (DOR-3145, the owner's first limit). Below it, the agent's
 * own account still has room and a move would only spend another.
 */
export const AGENT_RESEAT_MIN_PCT = 80;

/** Why an agent may not move its own seat right now. */
export type AgentReseatRefusal =
  /** Its account's usage has no reading: unknown is a reason not to move, never to move. */
  | 'usage-unknown'
  /** Its account is below {@link AGENT_RESEAT_MIN_PCT}. */
  | 'not-low-enough'
  /** The account it named was last seen signed out: only a person may move a seat there. */
  | 'signed-out';

/**
 * Whether this caller may move this seat by hand (Security Must 5): always a
 * person; an agent only when {@link AGENT_MAY_RESEAT_OWN_SEAT} is on, only its
 * OWN seat, and never from a marked turn. The one check every by-hand surface
 * asks, so turning agents on is the one-line flip above.
 *
 * @param who.callerIsPerson - The caller is a person, not an agent.
 * @param who.callerId - The caller's author id.
 * @param who.seatAuthorId - The agent whose seat would move.
 * @param who.markedTurn - The calling turn carries a mark (read outside words).
 * @param agentsAllowed - The switch; the constant unless a test passes its own.
 */
export function mayReseatByHand(
  who: { callerIsPerson: boolean; callerId: string; seatAuthorId: string; markedTurn: boolean },
  agentsAllowed: boolean = AGENT_MAY_RESEAT_OWN_SEAT
): boolean {
  if (who.callerIsPerson) return true;
  return agentsAllowed && who.callerId === who.seatAuthorId && !who.markedTurn;
}

/** A room seat, as the mover needs it. */
export interface Seat {
  roomId: string;
  authorId: string;
  /** The agent's home: its folder, and so its project. */
  agentPath: string;
  /** The session bound to the seat, or `null` before its first answer. */
  sessionId: string | null;
  /** Whether its agent left the computer its chat is on, asked each time: then it changes no account. */
  agentMoved?: () => boolean;
}

/** What a seat's next turn starts with after a move, until a turn on it launches. */
export interface PendingLaunch {
  sessionId: string;
  /** The account the new session launches on, when the move picked one. */
  accountHint?: string;
  /** What the new session is told about the old one. */
  seedContext?: string;
}

/** A move that happened. */
export interface SeatMove {
  newSessionId: string;
  /** For the room's line. */
  reason: ReseatNoticeReason;
}

/** Why the seat moved, for the Activity entry. */
export type ReseatTrigger = 'stranded' | 'person' | 'failed';

/** One Activity entry per move (Security Must 6). */
export interface ReseatActivity {
  /** Why it moved: a move the mover made, or `account` for one admission made (DOR-5190). */
  trigger: ReseatTrigger | 'account';
  /** Who asked, for a move by hand. */
  by?: string;
  roomId: string;
  authorId: string;
  /** The message the move was made to answer, when one caused it. */
  entryId: string | null;
  fromSessionId: string | null;
  toSessionId: string;
  fromAccountId: string | null;
  toAccountId: string | null;
  /** What the owner calls each account, for the entry's sentence. */
  fromAccountLabel: string | null;
  toAccountLabel: string | null;
}

/** The account a seat runs on now, as the usage store knows it. */
export interface SeatAccount {
  id: string | null;
  label: string | null;
  usage: AccountUsage | null;
}

/** Everything the mover reads from or writes to the app. Injected so a test supplies all of it. */
export interface SeatMoverDeps {
  /**
   * What the turn account rule says about a seat's open chat (DOR-5190): stay,
   * move to another account (and why), or none can take it. Production asks
   * the space face (`SpaceTurnPort.previewAccount` with `carriesOn`). Absent:
   * no seat moves for its account on its own.
   *
   * @param seat - The seat, with its chat.
   * @param opts.afterLimit - The seat's last turn just ran into a usage limit.
   */
  accountOutlook?: (
    seat: Seat & { sessionId: string },
    opts: { afterLimit: boolean }
  ) => Promise<AccountPreview>;
  /** Strict prior-turn and current runtime authority, unknown refuses. */
  recoveryCandidate?: (seat: Seat) => Promise<FailedSeatCandidate | null>;
  /** Same app database requirement store; no preference-hint authority. */
  requiredLaunches?: RequiredRoomLaunchStore;
  /** Health read port: production identity policy, fake account world in tests. */
  signinHealthy?: (root: string) => boolean;
  /**
   * Whether an agent's own move may land on the main sign-in
   * (`runtimes.agentsUseMainSignIn`, DOR-5190). Absent reads as no. An
   * automatic move reads the setting through the turn account rule
   * ({@link SeatMoverDeps.accountOutlook}).
   */
  mainForAgents?: () => boolean;
  /**
   * Move the seat's binding; `false` when the store refused or there was no seat. `within` is
   * written in the same transaction, and a throw from it leaves the seat where it was.
   */
  rebind(roomId: string, authorId: string, sessionId: string, within?: SeatMoveWrite): boolean;
  /** The runtime a session is bound to, or the agent's for an unbound seat. */
  runtimeOf(seat: Seat): Promise<string>;
  /**
   * The runtime a brand-new session for this agent would start on (its
   * manifest's today). A move never crosses runtimes, so a seat whose agent
   * has since moved to another program stays where it is.
   */
  newSeatRuntime(agentPath: string): Promise<string>;
  /** A session's stored settings row, or `null` for none. */
  settingsOf(sessionId: string): Promise<SessionSettings | null>;
  /** Write a moved seat's settings row, as the one that continues `from`'s. */
  saveSettings(sessionId: string, settings: SessionSettings, from: string | null): Promise<void>;
  /** A runtime's declared permission modes. */
  declaredModes(runtime: string): DeclaredPermissionModes | undefined;
  /**
   * The settings a moved seat's new session starts with (Must 1): the old
   * seat's, with its mode pinned to the one it ran at when it stored none. The
   * computer side's rule (`reseatSettings`), handed in by the factory.
   */
  reseatSettings(
    source: SessionSettings | null,
    declared: DeclaredPermissionModes | undefined,
    ranAt?: string
  ): SessionSettings;
  /**
   * The mode a seat that stored none ran at: what the room's unattended
   * resolver gives its agent on this runtime (the agent's own Files & commands
   * stop, else the operator's level). `undefined` when nothing is configured,
   * and the runtime's own default stands.
   */
  effectiveModeOf(seat: Seat, runtime: string): Promise<string | undefined>;
  /** The account a session bills now. */
  accountOf(runtime: string, sessionId: string, cwd: string): Promise<SeatAccount>;
  /** Core's ranking of a runtime's accounts allowed in the folder's project. */
  ranking(runtime: string, cwd: string): Promise<RankedAccount[]>;
  /**
   * Whether the seat's transcript is on disk: `missing` only when it is known
   * gone; `unknown` for a session no runtime has run yet, a runtime that keeps
   * no transcript, or a probe that failed.
   */
  transcriptState(seat: Seat): Promise<'present' | 'missing' | 'unknown'>;
  /** The summary of the old session a moved seat starts from. */
  summaryOf(input: {
    sessionId: string;
    cwd: string;
    accountLabel: string;
    /** The account's folder, for the transcript's path; `null` when unknown or not to be named. */
    accountPath: string | null;
    /** The window that stopped or nearly stopped it. */
    window: string;
    resetsAt: string | null;
    /** Always `moved`: a person or its agent moved it (an account that ran out is admission's). */
    stoppedBecause: 'moved';
  }): Promise<string>;
  /** Record the move in the Activity feed. Never throws. */
  recordActivity(entry: ReseatActivity): void;
  /** A fresh session id; injected so a test can name it. */
  newSessionId?(): string;
  /**
   * Remember which seat a session held, so a spin-off it started reports to that
   * seat where it sits now (DOR-3720). A failure here costs that report and must
   * not stop the move.
   */
  recordSeatMove?(fromSessionId: string, roomId: string, authorId: string): void;
}

/** What the new session is told when it continues a message the old one had started on. */
const CONTINUE_LINE =
  'Your previous session stopped while answering the latest message here, because its account ran out of usage. ';
const ALREADY_POSTED_LINE =
  'It already posted in the room for that message. Do not answer it again; only finish what is left, if anything.';
const NOT_POSTED_LINE =
  'If the summary shows it already did part of the work, finish that work rather than starting over.';
const STRANDED_SEED =
  'Your earlier session in this room expired, so this is a fresh one. The room history above is the conversation so far.';

/** How many `(room, agent, message)` moves are remembered, so one message moves a seat once. */
const MOVED_MEMORY = 5_000;

/** What a move after a limit came to. */
export type AfterLimit =
  /** Another account can take it: answer the message again; admission moves the turn. */
  | { kind: 'carry-on' }
  | { kind: 'none'; earliestResetAt: string | null }
  | { kind: 'already-moved' }
  | { kind: 'cannot-move' };

/** The room seat mover. One per server. */
export class RoomSeatMover {
  private readonly pending = new Map<string, PendingLaunch>();
  private readonly movedFor = new Set<string>();

  constructor(private readonly deps: SeatMoverDeps) {}

  /**
   * The pending launch for a seat's next turn, read but kept: it is dropped
   * only by {@link settleLaunch}, once a turn on that session has launched, so
   * a turn refused before launch leaves it for the next one. Only when the seat
   * is still bound to the session the move made.
   *
   * Kept in memory. A restart before the moved seat's first turn loses it, and
   * that turn then starts on the agent's usual account; if that one is out,
   * the turn fails and the seat moves again.
   *
   * @param roomId - The room.
   * @param authorId - The agent member.
   * @param sessionId - The session the seat is bound to now.
   */
  pendingLaunch(roomId: string, authorId: string, sessionId: string): PendingLaunch | undefined {
    const launch = this.pending.get(seatKey(roomId, authorId));
    return launch?.sessionId === sessionId ? launch : undefined;
  }

  /**
   * A turn on the moved session launched, so its launch is spent: from now on
   * the session's transcript says which account it is on.
   *
   * @param roomId - The room.
   * @param authorId - The agent member.
   * @param sessionId - The session the turn ran on.
   */
  settleLaunch(roomId: string, authorId: string, sessionId: string): void {
    const key = seatKey(roomId, authorId);
    if (this.pending.get(key)?.sessionId === sessionId) this.pending.delete(key);
  }

  /**
   * Before a turn: start a fresh session for a seat whose transcript expired,
   * or move a seat whose account is out or signed out when the turn account
   * rule names another. Nothing for an unbound seat or a runtime without accounts.
   *
   * @param seat - The seat about to run a turn.
   * @param entryId - The message the turn answers.
   * @param opts.hideAccounts - The room has outsiders: name no account in the summary.
   * @returns The move, or `null` when the seat stays.
   */
  async beforeTurn(
    seat: Seat,
    entryId: string,
    opts: { hideAccounts: boolean }
  ): Promise<SeatMove | null> {
    if (seat.sessionId === null) return null;
    const runtime = await this.deps.runtimeOf(seat);
    if (!(await this.mayMoveOn(runtime, seat))) return null;
    const transcript = await this.deps.transcriptState(seat);
    if (transcript === 'missing') {
      this.noteMoved(seat, entryId);
      return this.reseat(seat, { trigger: 'stranded', entryId, runtime, ...opts });
    }
    // An account that cannot take the turn is admission's to answer (DOR-5190).
    return null;
  }

  /**
   * After a turn failed because the seat's account ran out: whether the message
   * is answered again, once (`carry-on`: another account can take it, and
   * admission carries the re-run on in a new chat there), or when the soonest
   * account is back (`none`). `already-moved` for a second time on the same
   * message, so nothing loops. `cannot-move` when this seat is not one a move
   * applies to (no session, another runtime, an agent that changed program,
   * an account nobody can name, nothing known): the room says what it always said.
   *
   * @param seat - The seat whose turn failed.
   * @param entryId - The message it was answering.
   * @param opts.alreadyPosted - The failed turn had already posted in the room:
   *   the re-run is told to finish, not answer again.
   */
  async afterLimit(
    seat: Seat,
    entryId: string,
    opts: { alreadyPosted: boolean }
  ): Promise<AfterLimit> {
    if (!this.mayMoveFor(seat, entryId)) return { kind: 'already-moved' };
    if (seat.sessionId === null) return { kind: 'cannot-move' };
    const runtime = await this.deps.runtimeOf(seat);
    if (!(await this.mayMoveOn(runtime, seat))) return { kind: 'cannot-move' };
    const current = await this.deps.accountOf(runtime, seat.sessionId, seat.agentPath);
    // An account nobody can name cannot be left out of the pick, and moving the
    // seat back onto the account that just ran out helps nobody.
    if (current.id === null) return { kind: 'cannot-move' };
    this.noteMoved(seat, entryId);
    const outlook = await this.outlook({ ...seat, sessionId: seat.sessionId }, true);
    // Nothing known about its accounts: the room says what it always said.
    if (outlook.kind === 'stay') return { kind: 'cannot-move' };
    if (outlook.kind === 'none') return { kind: 'none', earliestResetAt: outlook.until };
    // Another account can take it: the message is answered again, and admission
    // carries the seat's work on in a new chat there. The re-run starts from what
    // the failed turn left (the summary comes with the new chat).
    this.pending.set(seatKey(seat.roomId, seat.authorId), {
      sessionId: seat.sessionId,
      seedContext: CONTINUE_LINE + (opts.alreadyPosted ? ALREADY_POSTED_LINE : NOT_POSTED_LINE),
    });
    return { kind: 'carry-on' };
  }

  /** The rule's outlook for a seat's open chat; nothing known, or a failed read, stays. */
  private async outlook(
    seat: Seat & { sessionId: string },
    afterLimit: boolean
  ): Promise<AccountPreview> {
    try {
      return (await this.deps.accountOutlook?.(seat, { afterLimit })) ?? { kind: 'stay' };
    } catch (err) {
      logger.warn('[rooms] could not read the account rule for a seat; it stays', {
        roomId: seat.roomId,
        authorId: seat.authorId,
        error: err instanceof Error ? err.message : String(err),
      });
      return { kind: 'stay' };
    }
  }

  /** Whether the person lets an agent's own move land on the main sign-in. */
  private mainForAgents(): boolean {
    return this.deps.mainForAgents?.() === true;
  }

  /**
   * Admission carried a seat's turn on in a new chat on another account
   * (DOR-5190): the move counts against the message, so a limit later in the
   * same turn does not move it again, and it gets its one Activity entry
   * (Security Must 6) and the seat it held (DOR-3720).
   *
   * @param seat - The seat, as it was before the move.
   * @param entryId - The message the turn answers, or `null` for a side turn, which answers none.
   * @param move - The chats and accounts.
   */
  noteContinued(
    seat: Pick<Seat, 'roomId' | 'authorId'>,
    entryId: string | null,
    move: {
      fromChat: string;
      toChat: string;
      from: { id: string; label: string | null };
      to: { id: string; label: string | null };
    }
  ): void {
    if (entryId !== null) this.noteMoved(seat, entryId);
    this.recordSeatMove(move.fromChat, seat);
    this.deps.recordActivity({
      trigger: 'account',
      roomId: seat.roomId,
      authorId: seat.authorId,
      entryId,
      fromSessionId: move.fromChat,
      toSessionId: move.toChat,
      fromAccountId: move.from.id,
      toAccountId: move.to.id,
      fromAccountLabel: move.from.label ?? move.from.id,
      toAccountLabel: move.to.label ?? move.to.id,
    });
  }

  /**
   * Whether this seat may still move for this message.
   *
   * @param seat - The seat.
   * @param entryId - The message.
   */
  mayMoveFor(seat: Pick<Seat, 'roomId' | 'authorId'>, entryId: string): boolean {
    return !this.movedFor.has(`${seatKey(seat.roomId, seat.authorId)}\u0000${entryId}`);
  }

  /**
   * The accounts a person may move a seat to, best first, with the seat's own
   * account excluded and each marked whether it can take work now.
   *
   * @param seat - The seat.
   * @param opts.byAgent - The seat's own agent asks (DOR-3145): only accounts it may move to,
   *   never the main account or one kept out of automatic moves.
   */
  async options(
    seat: Seat,
    opts: { byAgent?: true } = {}
  ): Promise<{ current: SeatAccount; accounts: RankedAccount[] }> {
    const runtime = await this.deps.runtimeOf(seat);
    const none = { current: { id: null, label: null, usage: null }, accounts: [] };
    if (seat.sessionId === null || !(await this.mayMoveOn(runtime, seat))) return none;
    const current = await this.deps.accountOf(runtime, seat.sessionId, seat.agentPath);
    const ranking = await this.deps.ranking(runtime, seat.agentPath);
    return {
      current,
      // A person may name an account kept out of automatic moves, so it is offered; an agent
      // may not, and never the main account either.
      accounts: reseatCandidates(
        // An agent is not offered the main sign-in unless the person allows agents there.
        opts.byAgent && !this.mainForAgents()
          ? ranking.filter((row) => !isMainAccount(row))
          : ranking,
        runtime,
        { keptOut: !opts.byAgent, signinHealthy: this.deps.signinHealthy }
      )
        .filter((row) => row.id !== current.id)
        .map((row) => {
          // A person may pick a signed-out account (it says so); its own agent may not.
          // The rule's own filter: an agent never picks the main sign-in unless the person allows it.
          const takes = canTakeWork(row, !opts.byAgent || this.mainForAgents());
          const eligible = takes && (!opts.byAgent || mayAutoPick(row));
          // Unlike core's ranking, a move also skips one that is nearly out, and says so.
          const reason = !takes && row.eligible ? 'Almost out of usage' : row.reason;
          return { ...row, eligible, reason };
        }),
    };
  }

  /**
   * Move a seat by hand. The account must be one {@link options} offers and
   * can take work now; with none named, the best one DorkOS would pick itself,
   * so an account kept out of automatic moves is used only when named.
   *
   * @param seat - The seat.
   * @param opts.accountId - The account to move to; the best when absent.
   * @param opts.by - Who asked, as the room names them.
   * @param opts.hideAccounts - The room has outsiders: name no account in the summary.
   * @param opts.byAgent - The seat's own agent is moving it (DOR-3145): its account must be at
   *   {@link AGENT_RESEAT_MIN_PCT} or more, and it never goes to the main account or one kept
   *   out of automatic moves, even when named.
   * @returns The move; `nothing-to-move` for a seat with no session yet (its
   *   first turn starts wherever the agent's usual account is); `null` when no
   *   account can take it; a refusal when its agent may not move it now.
   */
  async byHand(
    seat: Seat,
    opts: { accountId?: string; by: string; hideAccounts: boolean; byAgent?: true }
  ): Promise<SeatMove | 'nothing-to-move' | null | { refused: AgentReseatRefusal }> {
    if (seat.sessionId === null) return 'nothing-to-move';
    const runtime = await this.deps.runtimeOf(seat);
    if (!(await this.mayMoveOn(runtime, seat))) return null;
    const current = await this.deps.accountOf(runtime, seat.sessionId, seat.agentPath);
    if (opts.byAgent) {
      const used = current.id === null ? null : highestUsedPct(current.usage);
      if (used === null) return { refused: 'usage-unknown' };
      if (used < AGENT_RESEAT_MIN_PCT) return { refused: 'not-low-enough' };
    }
    const ranking = await this.deps.ranking(runtime, seat.agentPath);
    const named = opts.accountId !== undefined;
    // An agent never moves itself onto the main account, whatever its id, unless the person
    // allows agents there (DOR-3145, DOR-5190); a person may name it.
    const offered = named ? ranking.filter((row) => row.id === opts.accountId) : ranking;
    const mainForAgents = !opts.byAgent || this.mainForAgents();
    const pick = pickReseatAccount(
      offered,
      { runtime, currentAccountId: current.id },
      // Only a person naming one may use an account kept out of automatic moves.
      { keptOut: named && !opts.byAgent, signinHealthy: this.deps.signinHealthy, mainForAgents }
    );
    if (pick.kind === 'none') {
      // Say why, rather than "no account left", when an agent named a signed-out
      // one that its sign-in alone keeps it from (not nearly out, not kept out).
      if (named && opts.byAgent && offered.some((row) => row.signedOut)) {
        const signedIn = offered.map(({ signedOut: _signedOut, ...row }) => row);
        const blockedBySignin =
          pickReseatAccount(
            signedIn,
            { runtime, currentAccountId: current.id },
            { keptOut: false, signinHealthy: this.deps.signinHealthy, mainForAgents }
          ).kind === 'move';
        if (blockedBySignin) return { refused: 'signed-out' };
      }
      return null;
    }
    return this.reseat(seat, {
      trigger: 'person',
      by: opts.by,
      entryId: null,
      runtime,
      current,
      target: pick.account,
      hideAccounts: opts.hideAccounts,
    });
  }

  /** Whether a seat can move: accounts that run out, no change of program, its agent still there. */
  private async mayMoveOn(runtime: string, seat: Seat): Promise<boolean> {
    if (runtime !== RESEAT_RUNTIME || seat.agentMoved?.()) return false;
    return (await this.deps.newSeatRuntime(seat.agentPath)) === runtime && !seat.agentMoved?.();
  }

  private noteMoved(seat: Pick<Seat, 'roomId' | 'authorId'>, entryId: string): void {
    remember(this.movedFor, `${seatKey(seat.roomId, seat.authorId)}\u0000${entryId}`);
  }

  /**
   * The one shared function: give the seat a fresh session carrying the old
   * one's power and marks, and leave its next turn a launch.
   */
  private async reseat(seat: Seat, plan: SeatReplacementPlan): Promise<SeatMove> {
    return replaceRoomSeat(this.deps, seat, plan, {
      seedFor: () => this.seedFor(seat, plan),
      recordSeatMove: (old) => this.recordSeatMove(old, seat),
      pending: (launch) => this.pending.set(seatKey(seat.roomId, seat.authorId), launch),
    });
  }

  /** One new-work recovery through the common mover; never usage/account failover. */
  async recoverFailedSeat(
    seat: Seat,
    entryId: string,
    currentAdmission: () => boolean
  ): Promise<SeatMove | null> {
    if (!seat.sessionId || !currentAdmission() || !this.deps.requiredLaunches) return null;
    const candidate = await this.deps.recoveryCandidate?.(seat);
    if (!candidate || !currentAdmission() || !candidate.currentAllowed()) return null;
    if (
      (await this.deps.runtimeOf(seat)) !== RESEAT_RUNTIME ||
      (await this.deps.newSeatRuntime(seat.agentPath)) !== RESEAT_RUNTIME ||
      (await this.deps.transcriptState(seat)) !== 'present'
    )
      return null;
    if (!currentAdmission() || !candidate.currentAllowed()) return null;
    return this.reseat(seat, {
      trigger: 'failed',
      entryId,
      runtime: RESEAT_RUNTIME,
      hideAccounts: true,
      recovery: {
        candidate,
        currentAllowed: () => currentAdmission() && candidate.currentAllowed(),
      },
    });
  }

  /** Remember the seat a session held; a failure is logged, and the move stands. */
  private recordSeatMove(fromSessionId: string, seat: Pick<Seat, 'roomId' | 'authorId'>): void {
    try {
      this.deps.recordSeatMove?.(fromSessionId, seat.roomId, seat.authorId);
    } catch (err) {
      logger.warn('[rooms] could not remember the seat a session held', {
        fromSessionId,
        roomId: seat.roomId,
        authorId: seat.authorId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** The summary the new session starts from; none for an expired seat's lost chat. */
  private async seedFor(
    seat: Seat,
    plan: {
      trigger: ReseatTrigger;
      current?: SeatAccount;
      hideAccounts: boolean;
    }
  ): Promise<string | undefined> {
    if (plan.trigger === 'stranded' || seat.sessionId === null) return STRANDED_SEED;
    // Where outsiders can read the room, the summary names no account and no
    // account folder: the agent could repeat either (Security Must 7).
    const named = !plan.hideAccounts;
    let summary = '';
    try {
      summary = await this.deps.summaryOf({
        sessionId: seat.sessionId,
        cwd: seat.agentPath,
        accountLabel:
          (named ? (plan.current?.label ?? plan.current?.id) : undefined) ?? 'its previous account',
        accountPath: named ? (plan.current?.usage?.path ?? null) : null,
        window: plan.current?.usage?.limit?.window ?? 'five_hour',
        resetsAt: plan.current?.usage?.limit?.resetsAt ?? null,
        stoppedBecause: 'moved',
      });
    } catch (err) {
      logger.warn('[rooms] could not summarise a seat’s old session; moving it without one', {
        roomId: seat.roomId,
        authorId: seat.authorId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return summary || undefined;
  }
}

function seatKey(roomId: string, authorId: string): string {
  return `${roomId}\u0000${authorId}`;
}

function remember(seen: Set<string>, key: string): void {
  if (seen.size >= MOVED_MEMORY) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  seen.add(key);
}

/**
 * The run record's own shapes (spec `turns-survive-restarts` §4.1): a run as
 * the store answers it, what `ending_detail` holds, what the store's writes
 * take, and the one error they throw. Kept apart from the store so the store
 * stays about the record's rules; `run-store.ts` re-exports them.
 *
 * @module services/runs/run-types
 */
import type {
  AttemptReason,
  RunEnding,
  RunStatus,
  TurnOrigin,
  WaitReason,
} from '@dorkos/shared/turn-port';
import type { TurnRunRow } from '@dorkos/db';
import type { ExtensionStartIntents } from './extension-start/intents.js';
import type { FrozenTurnLevel } from './turn-levels/run-turn-levels.js';
import type { InterruptReceipt, SessionLaunchWarning } from '@dorkos/shared/schemas';

/** One stop asked of a run, written when it is asked (§4.4). */
export interface RunStopRequest {
  /** When it was asked, ISO 8601. */
  at: string;
  /** Who asked, when known: a `dork:` reference, or a peer's caller key (`peer:<credential>`). */
  by?: string;
  /** Which door asked: the Stop button or a pause. */
  via: 'stop' | 'pause';
  /** What its receipt said, once it came. */
  outcome?: InterruptReceipt['outcome'];
}

/**
 * What `ending_detail` holds (§4.1): never transcript text, only what DorkOS
 * observed about how the run ended or why it never started.
 */
export interface RunEndingDetail {
  /** Every stop asked of the run, in order. */
  stopRequests?: RunStopRequest[];
  /**
   * Every stop or pause asked after the run ended, while its background work
   * could still call DorkOS tools (C11-3). Apart from {@link stopRequests} on
   * purpose: only the run rule's background branch reads these, so a stop
   * pressed after a turn ended never changes how that turn reads (its room
   * line, `halted`) or its ending, and no receipt is attached to one.
   */
  afterEndStops?: RunStopRequest[];
  /** The runtime's own words when it refused the turn (DOR-2994). */
  refusal?: string;
  /**
   * A failed run's one line of what the runtime said went wrong (§3.4.1, at
   * most `RUN_FAILURE_MAX_CHARS`). Words from outside DorkOS, so marked: a
   * reader shows them as the runtime's, never as DorkOS's own.
   */
  failure?: { text: string; fromOutside: true };
  /** The run ended before the runtime read its words, so nobody knows if it did. */
  delivery?: 'unknown';
  /** Why a run that never started was cancelled. */
  cancelledBecause?: string;
  /**
   * How often the computer it was sent to let the run go without a word, in
   * contact, and when it may be sent there again (`remote-runs/unsaved-starts.ts`, W20).
   */
  unsavedStarts?: { hostId: string; count: number; nextAt: number };
  /**
   * The account a run is held to, when it could not start there (DOR-5190):
   * its name, why, and when it is usable again, for the line its caller shows.
   */
  account?: { name: string; why: 'out' | 'nearly-out' | 'signed-out'; until: string | null };
  /**
   * The run waited for an account because only the main sign-in had room,
   * and it is kept for the person's own work (DOR-5190).
   */
  mainSignInKept?: true;
  /**
   * The account a run waiting as `account_out` would use, by its id, so the
   * app can say how many agents wait on an account (DOR-3115).
   */
  waitsOn?: string;
  /**
   * The run's work went on in this new chat because its own chat's account
   * could not take the turn (DOR-5190, admission's `continue`): the chat it
   * left, the accounts and why. Written with the move, so a room says it once.
   */
  continuedFrom?: {
    chat: string;
    from: { id: string; label: string | null };
    to: { id: string; label: string | null };
    why: 'out' | 'nearly-out' | 'signed-out';
  };
  /**
   * The chat the run was sent to, when that chat's work had already gone on in
   * a new chat because its account was out and the run followed it there
   * (DOR-5190, `followChat`).
   */
  sentTo?: string;
  /** A private message's attempt whose outcome nobody can know (§4.7). */
  outcomeUnknown?: true;
  /**
   * A run on another computer ended `lost_contact` from `starting`: it passed
   * through `started` in the same write, a start the home never saw
   * (`space-computer-contract` §5.2 item 7).
   */
  assumedHandedOver?: true;
  /**
   * A stop, or its chat's end, ended the run while its computer may still owe
   * facts about it (`recovery/decide-leftover.ts`): what it read may not be
   * known here, so a turn a runtime opens after it cannot start unmarked.
   */
  factsOwed?: true;
  /**
   * Facts its computer sent after the run had ended (`lost_contact`, a
   * decision after a restart): each one's kind and, for `ended`, its ending;
   * at most eight and the first ending, never any words (`remote-runs/remote-facts.ts`).
   */
  late?: readonly { kind: 'started' | 'delivered' | 'ended'; ending?: RunEnding }[];
  /** How many such facts came after {@link late} was full and were not kept. */
  lateDropped?: number;
  /**
   * What a teammate's turn on another computer was counted at against the
   * month of the spaces it came from, and when: it is counted once, and a cost
   * told later replaces this (`startup/computers/remote-turn-cost.ts`). No
   * `costUsd` is the estimate.
   */
  counted?: { rooms: readonly string[]; at: string; costUsd?: number };
  /** What recovery decided follows the run after a restart (§7.3), with its line. */
  restart?: RestartDecision;
}

/**
 * {@link RunEndingDetail.cancelledBecause} for a run whose sender's key or token
 * was revoked, disabled or expired before its turn started (spec
 * `send-to-an-agent` §8.6): cancelled at admission, or as its launch begins.
 */
export const CALLER_REVOKED = 'caller_revoked';

/**
 * {@link RunEndingDetail.cancelledBecause} for a run whose chat stays on the
 * computer its agent left (`remote-runs/left-behind.ts`, W20).
 */
export const LEFT_BEHIND = 'chat_left_behind';

/**
 * What recovery decided follows a run a restart ended (§7.3, step 4), which
 * is also the line a person sees about it (§7.4):
 *
 * - `continued`: a new turn in the same chat picks it back up;
 * - `not_resumable`: its runtime cannot pick a turn back up, or its last sign
 *   of life is past the age bound, so it stopped;
 * - `waited_on_you`: it was waiting on the person's answer;
 * - `chain_cap`: its turn was already picked back up as often as it may be;
 * - `quiet`: nothing continues and no line is owed (a stop someone asked
 *   for, a turn nobody asked for, words the runtime may not have read, a
 *   run of this very boot).
 */
export type RestartDecision =
  'continued' | 'not_resumable' | 'waited_on_you' | 'chain_cap' | 'quiet';

/** One piece of background work that died with a run (§7.4), as `lost_background_json` holds it. */
export interface LostBackgroundWork {
  /** What it was: a background shell, a helper, a monitor, or work of no known kind. */
  kind: string;
  /** Its label, DorkOS's own words or the runtime's label for it, never transcript text. */
  label: string;
}

/** A run as the store answers it: the record's fields, in the port's types. */
export interface TurnRun {
  id: string;
  /** The chat, by the id its queue rows are kept under. */
  sessionId: string;
  chatSeq: number;
  chainId: string;
  agentId: string | null;
  /**
   * The agent whose home the turn's folder belongs to, as the computer
   * resolved it at the start (§3.4.1). Labels and grouping only, read through
   * `runAgentForDisplay`; nothing that decides what a turn may do reads it.
   */
  folderAgentId: string | null;
  /** Who asked, as a `dork:` reference (§4.1), when the caller named one. */
  askedByRef: string | null;
  /** What started it; `null` for a runtime's own turn or an unrecorded caller. */
  origin: TurnOrigin | null;
  openedBy: 'caller' | 'runtime' | 'recovery';
  status: RunStatus;
  waitReason: WaitReason | null;
  attempt: number;
  attemptReason: AttemptReason;
  /** The dead run this one continues after a restart (§7.3), if any. */
  continuesRunId: string | null;
  queueMessageId: string | null;
  /** Where the words wait when they are not in the queue (`<kind>:<id>`, §4.1). */
  sourceRef: string | null;
  /** A waiting room run's place among its agent's waiting room runs (T10b, §3.10). */
  agentPlace: number | null;
  /** Epoch ms: a run still waiting past this is cancelled as `expired`. */
  notAfter: number | null;
  /** What the launch owed a person to know, from its `started` fact (T3 shows them). */
  warnings: SessionLaunchWarning[];
  runtime: string | null;
  /** The account admission let the run go on (DOR-5190), written once; `null` until then. */
  accountRef: string | null;
  runtimeTurnRef: number | null;
  ownerEpoch: string | null;
  leaseUntil: number | null;
  waitingOnPerson: boolean;
  ending: RunEnding | null;
  endingDetail: RunEndingDetail;
  createdAt: string;
  startedAt: string | null;
  deliveredAt: string | null;
  endedAt: string | null;
  /** When recovery decided what follows this run; empty until it has. */
  recoveryDecidedAt: string | null;
  /** The key its source made it under (§6.4), when it has one. */
  startKey: string | null;
  /** The background work that died with it (§7.4). */
  lostBackground: LostBackgroundWork[];
  /** The room seat its chat held when it was created, written once (C11-3, `seat/run-seat.ts`). */
  seat: RunSeat;
  settledAt: string | null;
}

/**
 * Whether a run's ending waits on recovery before anything may follow it: a
 * `process_died` or `shutdown` ending recovery has not decided yet (§7.1). Such
 * a run stays `ended`, so the boot that decides it can still add the effects
 * of its decision (§7.3, step 4).
 *
 * @param run - An `ended` run.
 */
export function isUndecided(run: Pick<TurnRun, 'ending' | 'recoveryDecidedAt'>): boolean {
  return (
    (run.ending === 'process_died' || run.ending === 'shutdown') && run.recoveryDecidedAt === null
  );
}

/** Thrown for a status change the transition table does not hold. */
export class IllegalRunTransitionError extends Error {
  /**
   * Name the run and the pair refused.
   *
   * @param runId - The run.
   * @param from - Its status, or `null` for a run being created.
   * @param to - The status asked for.
   */
  constructor(
    readonly runId: string,
    readonly from: RunStatus | null,
    readonly to: RunStatus
  ) {
    super(`Run ${runId} may not move from ${from ?? '(none)'} to ${to}`);
    this.name = 'IllegalRunTransitionError';
  }
}

/** What {@link RunStore.create} needs. */
export interface NewRun {
  /** The id, when the computer side minted it (a runtime's own turn); else minted here. */
  id?: string;
  chatKey: string;
  /** `queued` (transition 1) or `running` (transition 2, a runtime's own turn). */
  status: 'queued' | 'running';
  openedBy: TurnRun['openedBy'];
  origin: TurnOrigin | null;
  queueMessageId?: string;
  /** A caller on the turn port: where its words wait, and its deadline. */
  sourceRef?: string;
  notAfter?: number;
  /** A room trigger's place in its agent's line (T10b): set by `RoomLine` only. */
  agentPlace?: number;
  /** Who asked, as a `dork:` reference (§4.1 `asked_by_ref`), when the caller named one. */
  askedByRef?: string;
  agentId?: string;
  folderAgentId?: string;
  runtime?: string;
  runtimeTurnRef?: number;
  /** The key its source made it under (§6.4): a second create with it fails on the unique index. */
  startKey?: string;
  /** A continuation after a restart (§7.3, step 8): the dead run it picks back up. */
  continues?: Pick<TurnRun, 'id' | 'chainId' | 'attempt'>;
}

/** The columns a status change may also set. */
export type RunPatch = Partial<
  Pick<
    TurnRunRow,
    | 'waitReason'
    | 'runtime'
    | 'accountRef'
    | 'runtimeTurnRef'
    | 'ownerEpoch'
    | 'leaseUntil'
    | 'waitingOnPerson'
    | 'ending'
    | 'startedAt'
    | 'deliveredAt'
    | 'endedAt'
    | 'settledAt'
    | 'agentId'
    | 'folderAgentId'
    | 'originJson'
    | 'marks'
    | 'queueMessageId'
    | 'warningsJson'
    | 'lostBackgroundJson'
    | 'recoveryDecidedAt'
    | 'agentPlace'
    | 'notAfter'
  >
> & { endingDetail?: RunEndingDetail };

/**
 * A run as the run rule reads it (spec `turns-survive-restarts` §3.4.1): the
 * tools port's check and the binding link compare these fields and nothing
 * else. `folderAgentId` is left out on purpose, so neither can read it.
 */
export type RunRuleView = Pick<
  TurnRun,
  | 'id'
  | 'sessionId'
  | 'agentId'
  | 'status'
  | 'startedAt'
  | 'endedAt'
  | 'endingDetail'
  | 'seat'
  | 'ownerEpoch'
>;

/**
 * The room seat a run's chat held when the run was created (C11-3): its room
 * and agent member; `null` for a chat that held no seat; `'unknown'` when the
 * seat could not be read, which the run rule refuses.
 */
export type RunSeat = { readonly roomId: string; readonly authorId: string } | 'unknown' | null;

/** Configuration passed from the run record to its store. */
export interface RunBootOptions {
  /** One source for handover, cancellation and orphan recovery, when configured. */
  extensionStarts?: () => ExtensionStartIntents;
  /** This process's boot epoch (§6.1): the owner of every run it starts. */
  epoch: string;
  /** The clock, epoch ms. Injected by tests. */
  now?: () => number;
  /**
   * The level and marks a run's turn ended at, from the space side's own record
   * of it, read inside the move to `ended` and frozen there (C11-3,
   * `turn-levels/run-turn-levels.ts`). Absent, or answering `undefined`, freezes nothing, so
   * that run's background work is refused.
   */
  turnLevelAtEnd?: (run: TurnRun) => FrozenTurnLevel | undefined;
  /**
   * The run whose ended-run marker the chat's entry holds in this process
   * (C11-3): the run its helpers' calls name. A stop or pause asked after the
   * turn ended is written onto it. Absent, or answering `undefined`, writes
   * none: with no marker no helper call is taken anyway.
   */
  endedRunOf?: (chatKey: string) => string | undefined;
}

/** Options for {@link RunStore}. */
export interface RunStoreOptions extends RunBootOptions {
  /**
   * Whether this process still holds the in-memory owner of one of its live
   * runs: a launch under way, an open turn, a runtime's own turn. A live run
   * this boot owns with no such owner is retired like a dead boot's (a write
   * that failed left it live); absent, every run this boot owns counts as held.
   */
  ownerHolds?: (runId: string) => boolean;
  /**
   * Called inside the transaction of every move to `ended`, with the run as
   * stored after the move: where the run's follow-up effects are written, so
   * they commit or roll back with the ending that causes them (§6.1,
   * "Writing"). A throw rolls the move back.
   */
  onEnded?: (run: TurnRun) => void;
  /**
   * Called inside the transaction of every move, after {@link onEnded}, with
   * the run as stored and the status it left: where a run's `start_turn`
   * settles, goes back to `pending`, or wakes its chat's waiting starts (§6.2).
   */
  onMoved?: (run: TurnRun, from: RunStatus, cause?: RequeueCause) => void;
  /**
   * Called when a chat's runs read differently without a status move (§4.6,
   * `run_update`): a run created, a column annotated, runs moved to another
   * chat, or {@link noteChatChanged}. Inside the write's transaction; with the
   * chat, by the id its queue rows are kept under.
   */
  onChanged?: (chatKey: string) => void;
  /**
   * A run reads differently though no transition moved it (§3.4.1, T17b): its
   * `waitingOnPerson` changed, or it is a run the runtime opened, born
   * `running` (transition 2). Inside the write's transaction; the port tells
   * its watchers after it commits. A queued run is told at its first move.
   */
  onReadingChanged?: (runId: string) => void;
}

/**
 * Why a run went back in line from `starting` (transition 8), or was handed
 * back while still `queued` (T5): a closed list (spec §4.7, T11b). Only these
 * two give a protected source's claim back, because only these are the
 * computer's own word that the runtime was not given the words:
 *
 * - `hand_back`: the computer handed the run back before the line (a busy
 *   chat, a refused write-lock, a failure while the launch was prepared, a
 *   clean stop).
 * - `runtime_opened`: a turn the runtime opened by itself took the chat while
 *   the launch waited for the lock.
 *
 * A move with no cause, or one not on the list (its owner is gone, its lease
 * ran out, recovery put it back), is never a hand-back: a claimed protected
 * run ends `outcome_unknown` instead.
 */
export type RequeueCause = 'hand_back' | 'runtime_opened';

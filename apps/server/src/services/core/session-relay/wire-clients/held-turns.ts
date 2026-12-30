/**
 * The runs an agent computer holds for its home (spec
 * `space-computer-contract` §5.9, §6.3 and §7.2, step W20 S2).
 *
 * - **Memory only.** A run is held from the moment its start is taken until
 *   the home answers its `ended` fact. Nothing is written down, so after a
 *   restart nothing is held and nothing runs until a fresh `turn.start` (D20).
 * - **One turn per run and boot.** A run let go is still remembered while a
 *   rules copy for it is good here, so the same start sent again is
 *   `already_held` and never a second turn.
 * - **Every fact passes through here** on its way to the outbox: the home has
 *   no view of this computer's `turn_end`, so the run's one `ended` fact says
 *   how the turn really ended (stopped, limited, failed), and nothing but its
 *   usage follows it.
 * - **How it ended is never lost while this computer is up.** A `delivered`, an
 *   `ended` or a `usage` the outbox could not take, and the `started` of a turn
 *   its runtime opened, are kept and written, in order, as each status is built
 *   ({@link HeldTurns.saveOwed}): until the home hears the
 *   `ended`, the run counts as held and its chat takes no other turn.
 * - **What can never be sent is not kept.** A run whose `started` or `ended` its
 *   home could never read is let go when it ends, so its chat is free, and is
 *   counted in what this computer lost, so its home has a line about it.
 * - **A turn the runtime opened by itself** is held from its `started` fact.
 *   It gets no rules from the run that launched the process: only a copy the
 *   home signs for its own id decides anything in it.
 *
 * @module services/core/session-relay/wire-clients/held-turns
 */
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { RunFact } from '@dorkos/shared/turn-port';
import { AGENT_COMPUTER_MAX_TURNS } from '@dorkos/shared/wire/limits';
import type { ObservedTurnEnd } from '../../../session/turn-port/facts.js';
import type { ComputerRules } from '../rules-copy/computer-rules.js';
import { UnsendableError } from './outbox/outbox-sink.js';
import type { HeldRuns } from './wire-dispatcher-feed.js';

type EndedFact = Extract<RunFact, { kind: 'ended' }>;

/** One run held here. */
export interface HeldTurn {
  readonly runId: string;
  /** The chat, by the id this computer keeps it under now. */
  chat: string;
  readonly openedBy: 'caller' | 'runtime';
  /** `starting` until its `turn_start`; `ended` once its `ended` fact is written. */
  state: 'starting' | 'live' | 'ended';
  /** The runtime it runs on, once known. */
  runtime?: string;
  /** The folder its start named. */
  readonly cwd?: string;
  /** The asks already answered, so none is answered twice. */
  readonly spentAsks: Set<string>;
  /** It was taken while its home had yet to hear of a mark on its chat: it starts marked. */
  readonly startsMarked?: true;
  /** The home answered its `started`: it knows the turn started. */
  startTold?: true;
  /** When its turn started, by this computer's clock. */
  startedAt?: number;
  observed?: ObservedTurnEnd;
  /** The `started` of a turn its runtime opened, kept until the home answers it. */
  openedAs?: RunFact;
  /** Why the home can never hear that `started`, once the outbox said so. */
  unsendable?: UnsendableError;
  /** Its `delivered` fact, while the outbox could not take it. */
  undelivered?: RunFact;
  /** Its `ended` fact, kept until the home answers it: the outbox may not have it yet. */
  endedAs?: EndedFact;
  /** The receipt that ended it. */
  stopped?: InterruptReceipt;
  /** A stop could not confirm that its processes ended: it may do nothing more here. */
  unconfirmed?: true;
}

/** What the held runs read and write through. */
export interface HeldTurnsDeps {
  /** The rules copies: a run's is bound when it starts here, and ended with it. */
  rules: Pick<ComputerRules, 'bind' | 'end' | 'hasValidCopy' | 'validCopy'>;
  /** Put a fact in the outbox, now. */
  report(fact: RunFact): void;
  /** Whether a run's fact of this kind is in the outbox now. */
  saved(runId: string, kind: 'started' | 'ended'): boolean;
  /** The id a chat is kept under here. */
  chatKeyOf(sessionId: string): string;
  /** Whether a mark raised here on a chat has yet to reach the home (`local-marks.ts`). */
  marksOwed(chat: string): boolean;
  /** A run ended whose start or end can never be sent: its home is told something was lost. */
  lost(): void;
}

/** Facts that say a turn still goes on: none may follow its `ended`. */
const LIVE_ONLY: ReadonlySet<RunFact['kind']> = new Set([
  'started',
  'delivered',
  'waiting_on_person',
  'resumed_from_person',
]);

/** The most runs remembered past their end, the oldest dropped first. */
const RUNS_REMEMBERED = 1_024;

/** What is remembered of a run of this boot, past its end. */
interface RanHere {
  /** Its chat, by the id this computer keeps it under now. */
  chat: string;
  /** Its agent, once a copy signed for it named one. */
  agentId?: string;
}

/** The runs this computer holds. */
export class HeldTurns implements HeldRuns {
  private readonly runs = new Map<string, HeldTurn>();
  /** Runs the home let go of whose copy may still be good: never started again. */
  private readonly past = new Set<string>();
  /** Each run's chat and agent, kept past its end: an item it started may outlive it. */
  private readonly ran = new Map<string, RanHere>();
  /** Runs let go because their start was not saved: the `ended` that follows is not sent. */
  private readonly neverStarted = new Set<string>();
  /** Each run's `usage`, while the outbox could not take it: its run may be let go by then. */
  private readonly unsavedUsage = new Map<string, RunFact>();
  private readonly listeners = new Set<() => void>();

  /**
   * Hold nothing yet.
   *
   * @param deps - See {@link HeldTurnsDeps}.
   */
  constructor(private readonly deps: HeldTurnsDeps) {}

  /**
   * The run, while it is held.
   *
   * @param runId - The run.
   */
  get(runId: string): HeldTurn | undefined {
    return this.runs.get(runId);
  }

  /** Every held run, oldest first. */
  all(): readonly HeldTurn[] {
    return [...this.runs.values()];
  }

  /**
   * Whether this boot took the run and may still hold a copy for it.
   *
   * @param runId - The run.
   */
  tookThisBoot(runId: string): boolean {
    this.sweep();
    return this.runs.has(runId) || this.past.has(runId);
  }

  /** Whether the status could not name one more held run (`AGENT_COMPUTER_MAX_TURNS`). */
  full(): boolean {
    return this.runs.size >= AGENT_COMPUTER_MAX_TURNS;
  }

  /**
   * The run going on in a chat, if any: the one whose turn started, before one
   * still waiting to.
   *
   * @param chat - The chat, by either id.
   */
  goingOnIn(chat: string): HeldTurn | undefined {
    const key = this.deps.chatKeyOf(chat);
    const inChat = this.all().filter((run) => run.chat === key);
    return (
      inChat.find((run) => run.state === 'live') ?? inChat.find((run) => run.state === 'starting')
    );
  }

  /**
   * The run whose copy decides a native call made under a run's rules: that
   * run while its own turn goes on; after it, only a turn the runtime opened
   * by itself in the same chat, under its own id. Anything else has none.
   *
   * @param runId - The run whose rules the process holds.
   * @param chat - The chat the call is made in.
   */
  decidingRun(runId: string, chat: string): string | undefined {
    const own = this.runs.get(runId);
    if (own && own.state !== 'ended') return runId;
    const now = this.goingOnIn(chat);
    return now?.openedBy === 'runtime' ? now.runId : undefined;
  }

  /**
   * Take a run the home started. Its copy is bound to it.
   *
   * @param run - The run, its chat, and what its start named.
   */
  take(run: { runId: string; sessionId: string; runtime?: string; cwd?: string }): void {
    const chat = this.deps.chatKeyOf(run.sessionId);
    this.add({
      runId: run.runId,
      chat,
      // Read now: the home may hear of the mark before the turn's object is built, but its copy
      // was signed before that.
      ...(this.deps.marksOwed(chat) ? { startsMarked: true as const } : {}),
      openedBy: 'caller',
      state: 'starting',
      ...(run.runtime !== undefined ? { runtime: run.runtime } : {}),
      ...(run.cwd !== undefined ? { cwd: run.cwd } : {}),
      spentAsks: new Set(),
    });
    this.changed();
  }

  /**
   * One fact about a run, on its way to the outbox. A run's `ended` says how
   * its turn really ended, and is written once; a run whose start was not
   * saved has none, for the home sends that run again.
   *
   * @param fact - What happened.
   */
  report(fact: RunFact): void {
    if (fact.kind === 'bound') return;
    const run = this.runs.get(fact.runId);
    if (run?.state === 'ended' && (fact.kind === 'ended' || LIVE_ONLY.has(fact.kind))) return;
    if (fact.kind === 'started') return this.started(fact, run);
    if (fact.kind === 'ended') {
      if (this.neverStarted.delete(fact.runId)) return;
      return this.ended(run ? endingOf(run, fact) : fact, run);
    }
    try {
      if (run) this.saveOpened(run);
      this.deps.report(fact);
    } catch (error) {
      if (!(error instanceof UnsendableError)) this.keep(fact, run);
      throw error;
    }
  }

  /**
   * Write what the outbox could not take before: each held run's `started`
   * when its runtime opened it, its `delivered`, then its `ended`, and last
   * each `usage`. One whose write was undone by a commit that failed is found
   * missing here too, a `usage` apart. What still cannot be saved waits on.
   */
  saveOwed(): void {
    for (const run of this.runs.values()) {
      try {
        this.saveOpened(run);
        this.saveDelivered(run);
        if (run.endedAs && !this.deps.saved(run.runId, 'ended')) this.deps.report(run.endedAs);
      } catch (error) {
        // Logged when it was first refused; the next status tries again, unless none can help.
        if (run.state === 'ended' && error instanceof UnsendableError) this.giveUp(run);
      }
    }
    for (const [runId, usage] of this.unsavedUsage) {
      try {
        this.startedFirst(runId);
        this.deps.report(usage);
        this.unsavedUsage.delete(runId);
      } catch {
        // As above.
      }
    }
  }

  /**
   * Before a record about a run is written: its `started`, when its runtime
   * opened the turn and the outbox could not take that yet.
   *
   * @param runId - The run the record names.
   * @throws When the `started` still cannot be saved, so the record must wait too.
   */
  startedFirst(runId: string): void {
    const run = this.runs.get(runId);
    if (run) this.saveOpened(run);
  }

  /**
   * End a run now, on the receipt of a stop that closed its processes: its
   * turn may never say so itself.
   *
   * @param runId - The run.
   * @param receipt - The stop's receipt, `acked` or `closed`.
   */
  endStopped(runId: string, receipt: InterruptReceipt): void {
    const run = this.runs.get(runId);
    if (!run || run.state === 'ended') return;
    // A run that never started has no turn to end: it is let go, as one handed back is.
    if (run.state === 'starting') return this.letGo(runId);
    this.ended({ kind: 'ended', runId, ending: 'stopped', receipt }, run);
  }

  /**
   * The home answered an outbox entry: a run is let go on its `ended`, and on nothing else.
   *
   * @param entry - The entry, as the outbox held it.
   */
  answered(entry: { kind: 'fact' | 'record'; runId: string | null; body: unknown }): void {
    if (entry.kind !== 'fact' || entry.runId === null) return;
    const { kind } = entry.body as { kind?: unknown };
    if (kind === 'started') {
      const run = this.runs.get(entry.runId);
      if (run) run.startTold = true;
    }
    if (kind !== 'ended') return;
    const run = this.runs.get(entry.runId);
    if (!run) return;
    this.forget(run);
    this.changed();
  }

  /** See {@link HeldRuns.holds}. @param runId - The run. */
  holds(runId: string): boolean {
    const run = this.runs.get(runId);
    return run !== undefined && run.state !== 'ended';
  }

  /** See {@link HeldRuns.chatOf}. @param runId - The run. */
  chatOf(runId: string): string | undefined {
    return this.runs.get(runId)?.chat;
  }

  /**
   * The chat a run of this boot ran in, after it was let go too: for a stop of
   * one background item, which may outlive its run.
   *
   * @param runId - The run.
   */
  chatRanIn(runId: string): string | undefined {
    return this.ran.get(runId)?.chat;
  }

  /**
   * The agent a run of this boot runs as, after it was let go too, as its signed
   * copy names it. A turn the runtime opened by itself has no copy at first, so
   * until then it is the agent of an earlier run in its chat.
   *
   * @param runId - The run.
   */
  agentOf(runId: string): string | undefined {
    const run = this.ran.get(runId);
    if (!run) return undefined;
    run.agentId ??= this.deps.rules.validCopy(runId)?.copy.agentId;
    return run.agentId ?? this.agentOfChat(run.chat);
  }

  /**
   * The agent a chat of this boot runs as: the one its newest run with a signed copy named.
   *
   * @param chat - The chat, by either id.
   */
  agentOfChat(chat: string): string | undefined {
    const key = this.deps.chatKeyOf(chat);
    return [...this.ran.values()]
      .reverse()
      .find((run) => run.chat === key && run.agentId !== undefined)?.agentId;
  }

  /** See {@link HeldRuns.turnEnded}. @param chat - The chat. @param observed - How its turn ended. */
  turnEnded(chat: string, observed: ObservedTurnEnd): void {
    const run = this.goingOnIn(chat);
    if (run?.state === 'live') run.observed = observed;
  }

  /**
   * A run that never started will not run here: the home finds it neither
   * held nor owed, and sends it again if it still wants it.
   *
   * @param runId - The run.
   */
  letGo(runId: string): void {
    if (this.runs.get(runId)?.state !== 'starting') return;
    this.runs.delete(runId);
    this.changed();
  }

  /**
   * A run whose `started` was not saved never got its words, so it is let go
   * like one that never started. A commit can fail after the fact was written,
   * so the run may already be marked `live`, and the outbox is what says which:
   * a start saved after all is one the home hears of, so that run stays held
   * until the `ended` that follows.
   *
   * @param runId - The run.
   */
  startNotSaved(runId: string): void {
    const run = this.runs.get(runId);
    if (!run || run.state === 'ended' || this.homeHearsStart(run)) return;
    this.runs.delete(runId);
    this.neverStarted.add(runId);
    this.changed();
  }

  /** Whether the home knows, or will hear, that a run started. */
  private homeHearsStart(run: HeldTurn): boolean {
    if (run.startTold) return true;
    try {
      return this.deps.saved(run.runId, 'started');
    } catch {
      // Not known: an `ended` the home did not need is safer than a run it waits on for ever.
      return true;
    }
  }

  /** See {@link HeldRuns.rekeyed}. @param from - The old id. @param to - The new one. */
  rekeyed(from: string, to: string): void {
    for (const run of this.runs.values()) if (run.chat === from) run.chat = to;
    for (const run of this.ran.values()) if (run.chat === from) run.chat = to;
  }

  /**
   * Be told when a run is taken, starts, ends or is let go.
   *
   * @param listener - Called after each change.
   * @returns Stop listening.
   */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Tell every listener: the status should go now. */
  changed(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private add(run: HeldTurn): void {
    this.runs.set(run.runId, run);
    this.neverStarted.delete(run.runId);
    this.deps.rules.bind(run.runId);
    const agentId = this.deps.rules.validCopy(run.runId)?.copy.agentId;
    this.ran.set(run.runId, { chat: run.chat, ...(agentId !== undefined ? { agentId } : {}) });
    if (this.ran.size <= RUNS_REMEMBERED) return;
    // The oldest let go, never one still held: a pause finds an agent's runs by this.
    for (const runId of this.ran.keys())
      if (!this.runs.has(runId)) return void this.ran.delete(runId);
  }

  private started(fact: Extract<RunFact, { kind: 'started' }>, run: HeldTurn | undefined): void {
    // Let go while it was launching (a stop): it must not run here.
    if (!run && fact.openedBy === 'caller') throw new Error('This run is no longer held here');
    // Written first: the turn's words go to the runtime only after this returns, and never when
    // it throws (D20). A turn the runtime opened itself is under way either way.
    try {
      this.deps.report(fact);
    } catch (error) {
      if (fact.openedBy === 'runtime') this.nowLive(fact, run);
      throw error;
    }
    this.nowLive(fact, run);
  }

  private nowLive(fact: Extract<RunFact, { kind: 'started' }>, run: HeldTurn | undefined): void {
    if (!run && fact.openedBy === 'runtime') {
      this.add({
        runId: fact.runId,
        chat: this.deps.chatKeyOf(fact.sessionId),
        openedBy: 'runtime',
        state: 'live',
        runtime: fact.runtime,
        spentAsks: new Set(),
        startedAt: Date.now(),
        openedAs: fact,
      });
    } else if (run) {
      run.state = 'live';
      run.runtime = fact.runtime;
      run.startedAt = Date.now();
    }
    this.changed();
  }

  /** The home refuses every fact of a run it never heard start, so this goes before them all. */
  private saveOpened(run: HeldTurn): void {
    if (run.unsendable) throw run.unsendable;
    if (!run.openedAs) return;
    try {
      if (!run.startTold && !this.deps.saved(run.runId, 'started')) this.deps.report(run.openedAs);
    } catch (error) {
      if (error instanceof UnsendableError) run.unsendable = error;
      throw error;
    }
    if (run.startTold) run.openedAs = undefined;
  }

  /** Keep a fact the outbox could not take, for {@link HeldTurns.saveOwed}. */
  private keep(fact: RunFact, run: HeldTurn | undefined): void {
    if (run && fact.kind === 'delivered') run.undelivered = fact;
    if (fact.kind !== 'usage') return;
    this.unsavedUsage.set(fact.runId, fact);
    if (this.unsavedUsage.size > RUNS_REMEMBERED)
      this.unsavedUsage.delete(this.unsavedUsage.keys().next().value!);
  }

  /** The home restores the words of a run that ended undelivered, so this goes before `ended`. */
  private saveDelivered(run: HeldTurn): void {
    if (!run.undelivered) return;
    this.deps.report(run.undelivered);
    run.undelivered = undefined;
  }

  private ended(fact: EndedFact, run: HeldTurn | undefined): void {
    if (run) run.endedAs = fact;
    try {
      if (run) {
        this.saveOpened(run);
        this.saveDelivered(run);
      }
      this.deps.report(fact);
    } catch (error) {
      // The home can never hear this end, so nothing is left to wait for.
      if (run && error instanceof UnsendableError) this.giveUp(run);
      throw error;
    } finally {
      if (run) {
        run.state = 'ended';
        this.changed();
      }
    }
  }

  /** Let a run go whose home can never hear how it went. */
  private giveUp(run: HeldTurn): void {
    this.forget(run);
    this.deps.lost();
  }

  /** Let a run that is over go; the same start is still never run again. */
  private forget(run: HeldTurn): void {
    this.runs.delete(run.runId);
    this.past.add(run.runId);
    this.sweep();
  }

  /** Forget each past run once no copy for it is good; no copy is taken for it again. */
  private sweep(): void {
    for (const runId of this.past) {
      if (this.deps.rules.hasValidCopy(runId)) continue;
      this.past.delete(runId);
      this.deps.rules.end(runId);
    }
  }
}

/**
 * How a run's turn ended, as the home must hear it: the runtime's refusal, then
 * a stop's receipt, then what `turn_end` said, then the dispatcher's own word.
 */
function endingOf(run: HeldTurn, fact: EndedFact): EndedFact {
  if (fact.ending === 'refused') return fact;
  const base = { kind: 'ended', runId: fact.runId } as const;
  if (run.stopped) return { ...base, ending: 'stopped', receipt: run.stopped };
  const { observed } = run;
  if (!observed) return fact;
  const limited =
    observed.limitSince !== undefined &&
    run.startedAt !== undefined &&
    Date.parse(observed.limitSince) >= run.startedAt;
  if (limited) return { ...base, ending: 'limited' };
  if (observed.ending === 'stopped') return { ...base, ending: 'stopped', interrupted: true };
  if (observed.ending === fact.ending) return fact;
  return { ...base, ending: observed.ending };
}

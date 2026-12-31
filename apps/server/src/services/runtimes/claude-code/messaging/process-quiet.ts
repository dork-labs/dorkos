/**
 * Whether one warm process is doing anything, and the two clocks that bound the
 * answer (spec `warm-process-lifecycle` D1).
 *
 * Split out of `session-pump.ts` because it is a separate question from the
 * process state machine: the pump owns a subprocess's life, this owns "is that
 * subprocess busy, and for how much longer may it say so". The pump keeps the
 * public surface — {@link SessionPump.quietness} delegates here — so nothing
 * outside these two files knows this exists.
 *
 * ## Why one predicate, and why it is the pump that answers it
 *
 * Four consumers used to decide for themselves whether a warm process could be
 * taken back, and they disagreed. `reap` asked one question — are any
 * `local_agent` subagents live — so a Monitor, a task type nobody has
 * catalogued and a settled-but-undelivered notification were all reaped out
 * from under the agent. Record eviction asked nothing at all and tore the
 * process down unconditionally (DOR-2064, DOR-2065). One predicate means one
 * answer, and a consumer added later inherits it rather than inventing a fifth.
 *
 * ## Two clocks, because two holds could otherwise last forever
 *
 * - **The busy spell** ({@link SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS}, 4 h)
 *   bounds "this process is working", except while an open turn is still
 *   talking (DOR-2705). Reset only by
 *   {@link SESSIONS.BACKGROUND_QUIET_RESET_MS} of CONTINUOUS quiet, so a level
 *   frame dropping one helper and naming the next — which arrive inside one
 *   output burst — is a single spell rather than a fresh four hours each time.
 * - **The owed-delivery clock** ({@link OWED_DELIVERY_TIMEOUT_MS}, 30 s) bounds
 *   "a helper finished and its report has not been handed over". On the resume
 *   path that debt is bounded by a deferred stdin close; a warm process never
 *   performs that close, so it needs its own deadline here.
 * - **The segment-start clock** (`segment-start-hold.ts`, DOR-5490) bounds the
 *   gap between a segment's `system/init`, which clears the owed delivery, and
 *   its first word. Without it a report on its way read as quiet in that gap.
 *
 * Lives beside `turn-liveness.ts` and `stdin-hold.ts` rather than beside the
 * pump, because those are the other two modules answering the same family of
 * question — is this still alive, and may we close it — and this one wraps
 * `TurnLiveness` outright.
 *
 * @module services/runtimes/claude-code/messaging/process-quiet
 */
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import { logger } from '../../../../lib/logger.js';
import { SESSIONS } from '../../../../config/constants.js';
import type { LiveTaskCounts, LivenessChange, TurnLiveness } from './turn-liveness.js';
import { isTurnActivity } from '../sessions/records/turn-activity.js';
import { SegmentStartHold } from './segment-start-hold.js';
import {
  OWED_DELIVERY_TIMEOUT_MS,
  type Quietness,
  type QuietnessBlocker,
} from '../sessions/session-pump-contract.js';

/** What the tracker needs from the pump that owns it. */
export interface ProcessQuietOptions {
  /** The session this process belongs to, for the log lines. */
  sessionId: string;
  /**
   * The process's CURRENT liveness tracker.
   *
   * A getter rather than a value: the pump replaces the tracker on every
   * launch, because the level signal is per-process and is not replayed at
   * startup. A captured reference would answer for the process that went away.
   */
  liveness: () => TurnLiveness;
  /** True while a dispatched turn is open on this process. */
  isTurnOpen: () => boolean;
  /**
   * True while a turn the AGENT started is open on this process (spec
   * `warm-process-lifecycle` D6).
   *
   * Separate from {@link isTurnOpen} because the pump's own state cannot answer
   * it: nobody dispatched the turn, so the machine never left WARM and a
   * process mid-sentence would otherwise read as quiet and be reaped.
   */
  hasRuntimeTurnOpen: () => boolean;
  /** True while the session is parked on a person. */
  hasPendingInteraction: () => boolean;
  /** True while a session timer the agent set has not fired yet (DOR-2717). */
  hasPendingTimer?: () => boolean;
  /**
   * A hold this tracker owned has been released — today only the
   * owed-delivery clock expiring. Throws are logged and swallowed.
   */
  onGateChange: () => void;
  /**
   * This process started or stopped holding background work: a live helper,
   * shell, Monitor or other task, or a delivery still owed (DOR-2065). Fired
   * only on the flip, never per frame, so its consumer can afford a file write.
   * Throws are logged and swallowed.
   */
  onHoldingWorkChange?: (holding: boolean) => void;
  /** Override the owed-delivery wait. Tests only. */
  owedDeliveryTimeoutMs?: number;
}

/**
 * The quiet predicate for one warm process, and the state its two clocks need.
 *
 * One instance per pump, reset ({@link reset}) on every launch and disposed
 * ({@link dispose}) when the process goes away.
 */
export class ProcessQuiet {
  /**
   * When this process last produced ANY frame, as epoch ms, or 0 before it has
   * produced one. What the idle reaper measures against, so a process talking
   * to itself between turns is not read as unused.
   */
  private lastFrame = 0;
  /**
   * When the current busy spell began, as epoch ms, or undefined while this
   * process is quiet. Reported only (`Quietness.busySince`); the ceiling is
   * measured on {@link busySinceAwake}.
   */
  private busySince: number | undefined;
  /**
   * When the current busy spell began, on the awake clock, or undefined while
   * this process is quiet. What the four-hour ceiling is measured from.
   */
  private busySinceAwake: number | undefined;
  /** When the current run of continuous quiet began, on the awake clock, or undefined while busy. */
  private quietSinceAwake: number | undefined;
  /**
   * When the current turn's main thread last did work, on the awake clock
   * (DOR-2705). Read only while a turn is open: see {@link isPastCeiling}.
   */
  private lastTurnOutputAwake: number | undefined;
  /**
   * When the current turn's main thread first did work, on the awake clock:
   * what the absolute turn limit is measured from (DOR-2705).
   */
  private turnBeganAwake: number | undefined;
  /**
   * True between a frame that proves a segment is running and the `result` that
   * ends it. The owed-delivery clock arms only when nothing is running to
   * deliver into.
   */
  private segmentRunning = false;
  /** The armed owed-delivery clock, or undefined when nothing is owed. */
  private owedTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * When {@link expireOwedDelivery} last gave up, or undefined when it has not.
   *
   * Kept only to measure the next delivery's lateness: the thirty seconds are a
   * guarantee rather than a measurement, and a real session logging "a delivery
   * arrived after its clock expired" is how the number gets checked against
   * reality instead of being assumed.
   */
  private owedExpiredAt: number | undefined;
  /**
   * Whether this process was holding background work at the last look — the
   * state {@link ProcessQuietOptions.onHoldingWorkChange} reports flips of.
   */
  private holdingWork = false;
  /**
   * Holds the process from a segment's `system/init` to its first word
   * (DOR-5490), the stretch where nothing else here says it is busy.
   */
  private readonly segmentStart = new SegmentStartHold(() => this.expireSegmentStart());

  /**
   * Build a tracker for one process.
   *
   * @param opts - What this needs from the pump that owns it
   */
  constructor(private readonly opts: ProcessQuietOptions) {}

  /** When this process last produced any frame, as epoch ms. */
  get lastFrameAt(): number {
    return this.lastFrame;
  }

  /**
   * Note that a frame arrived, without interpreting it.
   *
   * Separate from {@link observe} because the pump calls this OUTSIDE the guard
   * that catches a downstream observer's throw: the idle reaper's answer must
   * not depend on whether somebody else's callback failed.
   *
   * @param now - When the frame arrived, as epoch ms
   */
  stampFrame(now: number): void {
    this.lastFrame = now;
  }

  /**
   * Feed one frame through the liveness tracker and fold it into both clocks.
   *
   * @param message - The frame the process just produced
   * @returns What the liveness tracker made of it, for the pump to pass on
   */
  observe(message: SDKMessage): LivenessChange {
    const owedBefore = this.opts.liveness().owedCount();
    const change = this.opts.liveness().observe(message);
    this.segmentStart.observe(message, change);
    this.noteOwedDelivery(message, change, owedBefore);
    // Every frame is also a chance to notice the busy spell has ended, so the
    // sixty seconds of quiet do not wait on a consumer happening to ask.
    this.noteBusySpell(this.blockingReason(this.opts.liveness().liveTaskCounts()) === undefined);
    this.noteTurnOutput(message);
    this.noteHoldingWork();
    return change;
  }

  /**
   * Note when a turn's main thread began and last did work (DOR-2705).
   *
   * Counts the frames {@link isTurnActivity} counts, the same rule record
   * eviction uses, so a helper's frames never keep a silent turn alive.
   * Stamped whether or not a window is open yet: the frame that opens an
   * agent-started turn reaches this before the windower opens its window.
   * Only ever read while a turn is open. A `result` ends the turn, so both
   * clocks start over with the next one. The busy spell is left alone on
   * purpose: it still bounds the background work between turns, which is what
   * ends a `/loop` or a Monitor that would otherwise hold the process for ever.
   *
   * @param message - The frame just observed
   */
  private noteTurnOutput(message: SDKMessage): void {
    if (message.type === 'result') {
      this.lastTurnOutputAwake = undefined;
      this.turnBeganAwake = undefined;
      return;
    }
    if (!isTurnActivity(message)) return;
    this.lastTurnOutputAwake = this.awakeNow();
    this.turnBeganAwake ??= this.lastTurnOutputAwake;
  }

  /**
   * Why this process may not be relaunched, reaped or evicted right now — or
   * that it may.
   *
   * Calling this is not free of effect on purpose: it is also where the busy
   * spell is re-evaluated, because "quiet for a continuous minute" can only be
   * noticed by something that looks.
   */
  quietness(): Quietness {
    const counts = this.opts.liveness().liveTaskCounts();
    const because = this.blockingReason(counts);
    this.noteBusySpell(because === undefined);
    if (because === undefined) {
      return { quiet: true, shells: counts.shells, lastFrameAt: this.lastFrame };
    }
    return {
      quiet: false,
      because,
      holding: { agents: counts.agents, other: counts.other },
      // `??` rather than `!`: `noteBusySpell` has just set it for any state
      // this can be reached in, and falling back to now is honest anyway.
      busySince: this.busySince ?? Date.now(),
      shells: counts.shells,
    };
  }

  /**
   * Is this process doing work that record eviction must not throw away?
   *
   * Every reason {@link quietness} gives except a person-wait: the store exempts
   * that by its own rule, bounded by the park ceiling rather than this one. A
   * turn being open counts on purpose (DOR-2681). This used to answer only for
   * background work and an owed delivery, on the belief that an open turn was
   * exempt by a rule of its own; no such rule existed, and because an open turn
   * OUTRANKS background work in {@link blockingReason}, a turn the agent started
   * — a helper's report still being written — was evicted mid-turn.
   *
   * Bounded by {@link isPastCeiling}: the four-hour ceiling for background
   * work and silent turns, and the absolute turn limit for a turn that keeps
   * talking. That is what stops work that will never finish from making a
   * session record immortal.
   */
  isHoldingWork(): boolean {
    const quietness = this.quietness();
    if (quietness.quiet) return false;
    if (this.isPastCeiling()) return false;
    return quietness.because !== 'waiting-on-person';
  }

  /**
   * Are background shells and session timers the ONLY things this process is
   * holding for (DOR-2065, DOR-2717)?
   *
   * No turn open, no helper or other task, nothing owed, nobody waited on —
   * just shells, timers, or both. Such a process may be given up where a
   * working one may not: either can run for ever (a dev server, a `/loop`), so
   * twelve of them must not lock every other chat out. Helpers and Workflows
   * are never given up this way. A Monitor is: the CLI stamps its command
   * `local_bash`, the same as any shell (`turn-liveness.ts`), and ends it by
   * itself within half an hour. A shell with a job in the load gate is spared
   * for a while by the caller (`sessions/slot-wait/last-resort.ts`).
   */
  isHoldingOnlyReclaimable(): boolean {
    if (this.opts.isTurnOpen() || this.opts.hasRuntimeTurnOpen()) return false;
    if (this.opts.hasPendingInteraction()) return false;
    if (this.opts.liveness().owedCount() > 0 || this.segmentStart.holding) return false;
    const counts = this.opts.liveness().liveTaskCounts();
    if (counts.agents > 0 || counts.other > 0) return false;
    return counts.shells > 0 || this.opts.hasPendingTimer?.() === true;
  }

  /**
   * Is a delivery on its way: a settled helper's report still owed, or a
   * segment that has opened and not yet spoken (DOR-5490)?
   *
   * What the queue holds a person's message on (`isSegmentPending`). Asked
   * directly rather than read off {@link quietness}'s top reason, because a
   * second helper still running outranks both there, and a message launched
   * then would still land in the first helper's report. Bounded by the
   * owed-delivery clock and the segment-start clock.
   */
  isSegmentOnItsWay(): boolean {
    return this.opts.liveness().owedCount() > 0 || this.segmentStart.holding;
  }

  /**
   * Is a helper or other background task still working on this process
   * (DOR-2681, DOR-2717)?
   *
   * What the stall watchdog asks before it calls a silent turn stalled. A
   * helper sends nothing for the length of one of its steps, and so does a
   * Workflow or a backgrounded MCP task; each was cut at ten
   * minutes when only helpers counted. Shells are left out on purpose: a dev
   * server started in the background runs for hours, and counting it would
   * hide every genuinely hung turn behind it. Bounded by the same
   * {@link isPastCeiling} the reaper honours: four hours after the turn last
   * did work, or the absolute turn limit at most. So work that never finishes
   * cannot keep a turn open for ever.
   */
  isHelperWorking(): boolean {
    const counts = this.opts.liveness().liveTaskCounts();
    return counts.agents + counts.other > 0 && !this.isPastCeiling();
  }

  /**
   * Has the current busy spell run past the four-hour ceiling?
   *
   * Measured in awake time (DOR-2717). A laptop asleep overnight moves the wall
   * clock by hours while the process does nothing, and measuring that would
   * reap the agent's waiting work the moment the machine woke up.
   *
   * Never while a turn is open and has spoken inside the ceiling (DOR-2705).
   * The ceiling bounds work nobody hears from, and a talking turn is not that:
   * helpers ran for nearly four hours, the agent opened a turn to report on
   * them, and the ceiling took the process back mid-sentence. A turn silent
   * for four hours still meets it, and the stall watchdog long before. A turn
   * that keeps talking meets {@link isPastHardLimit} instead.
   */
  isPastCeiling(): boolean {
    const now = this.awakeNow();
    const ceiling = SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS;
    if (this.busySinceAwake === undefined || now - this.busySinceAwake < ceiling) return false;
    if (this.isPastHardLimit()) return true;
    const turnOpen = this.opts.isTurnOpen() || this.opts.hasRuntimeTurnOpen();
    const spoke = this.lastTurnOutputAwake;
    return !(turnOpen && spoke !== undefined && now - spoke < ceiling);
  }

  /**
   * Has this process passed the 16-hour limit,
   * {@link SESSIONS.TURN_HARD_CEILING_MS}, however much it is still saying
   * (DOR-2705)? Two ways, both in awake time:
   *
   * - One turn ran 16 hours, from its first main-thread work.
   * - One continuous busy spell ran 16 hours. A chain of turns the agent starts
   *   itself (a Monitor, a `/loop`, an event stream) restarts the turn clock at
   *   every `result` and never goes a minute quiet, so without this it would
   *   run for ever: no check is sure to land in the gap between two turns.
   */
  isPastHardLimit(): boolean {
    const now = this.awakeNow();
    const limit = SESSIONS.TURN_HARD_CEILING_MS;
    if (this.busySinceAwake !== undefined && now - this.busySinceAwake >= limit) return true;
    return this.turnBeganAwake !== undefined && now - this.turnBeganAwake >= limit;
  }

  /**
   * The awake clock: `performance.now()`, monotonic milliseconds that stop
   * while the machine sleeps on macOS and Linux.
   */
  private awakeNow(): number {
    return performance.now();
  }

  /**
   * Forget everything: a new process starts quiet, with no spell, no debt and
   * no clock, because everything remembered here describes the one that went
   * away.
   *
   * @param now - When the new process launched, as epoch ms
   */
  reset(now: number): void {
    this.dispose();
    this.busySince = undefined;
    this.busySinceAwake = undefined;
    this.quietSinceAwake = undefined;
    this.lastTurnOutputAwake = undefined;
    this.turnBeganAwake = undefined;
    this.segmentRunning = false;
    this.owedExpiredAt = undefined;
    this.lastFrame = now;
    // The tracker this reads was replaced with the process, so a hold the old
    // one reported is released here rather than left standing.
    this.noteHoldingWork();
  }

  /**
   * The process died. A segment it had opened will never speak, so that hold
   * goes now; the owed-delivery clock stays, because it is what clears the
   * debt left on this tracker (DOR-5490 review).
   */
  noteProcessGone(): void {
    this.segmentStart.dispose();
  }

  /** Stop both delivery clocks, because the process they belonged to is going. */
  dispose(): void {
    this.clearOwedClock();
    this.segmentStart.dispose();
  }

  /** Stop the owed-delivery clock alone. */
  private clearOwedClock(): void {
    if (this.owedTimer !== undefined) clearTimeout(this.owedTimer);
    this.owedTimer = undefined;
  }

  /**
   * The CLI folded owed deliveries into a turn it has just answered, rather
   * than opening a segment of its own for them (spec `warm-process-lifecycle`
   * D1, "Folded in").
   *
   * The windower is what notices: a closing `result` naming a prompt DorkOS
   * never sent is the CLI having consumed one of its own, which is what a fold
   * looks like from outside. Clearing the debt here releases the queue at once
   * instead of making a person's next message wait out the full thirty seconds
   * for a segment that is never coming.
   *
   * The clock remains the guarantee — this only ever shortens the wait.
   *
   * @param count - How many settles the fold accounted for, oldest first
   */
  noteFoldedDelivery(count: number): void {
    if (count <= 0) return;
    const cleared = this.opts.liveness().clearOldestOwed(count);
    if (cleared.length === 0) return;
    this.noteHoldingWork();
    logger.info('[SessionPump] a delivery was folded into a turn the CLI answered', {
      sessionId: this.opts.sessionId,
      tasks: cleared,
    });
    // Only once nothing is owed: a fold that settles one of several debts
    // leaves the rest on the clock they were armed with.
    if (this.opts.liveness().owedCount() > 0) return;
    this.clearOwedClock();
    this.fireGateChange();
  }

  /**
   * The first reason this process is not quiet, or undefined when it is.
   *
   * Ordered most specific first, so the reason a consumer logs is the one a
   * person would name: a turn being open explains everything else about the
   * process, and "waiting on a person" is only interesting once nothing runs.
   */
  private blockingReason(counts: LiveTaskCounts): QuietnessBlocker | undefined {
    if (this.opts.isTurnOpen()) return 'turn-open';
    if (this.opts.hasRuntimeTurnOpen()) return 'runtime-turn-open';
    // Shells count too (DOR-2065). A warm process never closes stdin, so its
    // shells live on, and when one finishes the CLI wakes the model with the
    // result, exactly as the bare CLI does. Taking the process back kills the
    // shell and that wake with it: a chat that ended its turn to wait on a PR
    // watcher was never heard from again. The spec's Non-Goal reasoned from the
    // resume path, where stdin does close and the CLI ends its shells itself.
    if (counts.agents + counts.other + counts.shells > 0) return 'background-work';
    if (this.opts.liveness().owedCount() > 0) return 'delivery-owed';
    // A segment has opened and not yet spoken (DOR-5490): a helper's report, a
    // timer's wake or the agent's next step is on its way, and no window is
    // open to say so yet.
    if (this.segmentStart.holding) return 'segment-starting';
    // A timer the agent set fires inside this process, so ending the process
    // loses it, exactly like a shell (DOR-2717). Bounded by the same ceiling,
    // which is what ends a `/loop` that would otherwise hold it forever.
    if (this.opts.hasPendingTimer?.() === true) return 'timer-pending';
    if (this.opts.hasPendingInteraction()) return 'waiting-on-person';
    return undefined;
  }

  /**
   * Report a flip in whether this process holds background work (DOR-2065).
   *
   * Narrower than {@link blockingReason} on purpose: an open turn or a person
   * being waited on is not work that dies unheard with the process. A turn
   * being open does not hide work either — a shell started mid-turn is held
   * from the moment it starts.
   */
  private noteHoldingWork(): void {
    const counts = this.opts.liveness().liveTaskCounts();
    const holding =
      counts.agents + counts.other + counts.shells > 0 ||
      this.opts.liveness().owedCount() > 0 ||
      this.opts.hasPendingTimer?.() === true;
    if (holding === this.holdingWork) return;
    this.holdingWork = holding;
    try {
      this.opts.onHoldingWorkChange?.(holding);
    } catch (err) {
      logger.warn('[SessionPump] a background-work observer threw', {
        sessionId: this.opts.sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Fold one observation into the busy spell the ceiling is measured from.
   *
   * The elapsed quiet run is judged BEFORE this observation is folded in, so
   * the reset does not depend on somebody having asked during the quiet minute:
   * a process that goes quiet, is asked about by nobody for an hour and then
   * starts a fresh helper begins a fresh spell, which is the rule as written
   * and is not what a purely lazy check would have given it.
   */
  private noteBusySpell(quiet: boolean): void {
    const awake = this.awakeNow();
    if (
      this.quietSinceAwake !== undefined &&
      awake - this.quietSinceAwake >= SESSIONS.BACKGROUND_QUIET_RESET_MS
    ) {
      this.busySince = undefined;
      this.busySinceAwake = undefined;
    }
    if (!quiet) {
      this.quietSinceAwake = undefined;
      this.busySince ??= Date.now();
      this.busySinceAwake ??= awake;
      return;
    }
    this.quietSinceAwake ??= awake;
  }

  /**
   * Drive the owed-delivery clock from one observed frame.
   *
   * It arms at the two moments a debt can be left with nothing running to pay
   * it — a `result` observed while something is owed, and a settle that lands
   * while no segment is running — and a segment starting cancels it, because
   * that segment's own `system/init` clears the debt properly.
   *
   * @param message - The frame just observed
   * @param change - What the liveness tracker made of it
   * @param owedBefore - How many deliveries were owed before it was observed
   */
  private noteOwedDelivery(message: SDKMessage, change: LivenessChange, owedBefore: number): void {
    if (change.segmentRunning) {
      this.segmentRunning = true;
      this.noteLateDelivery();
      this.clearOwedClock();
      return;
    }
    if (message.type === 'result') {
      this.segmentRunning = false;
      if (this.opts.liveness().owedCount() > 0) this.armOwedClock();
      return;
    }
    // A notification that lands between turns: the count goes 0 -> non-zero
    // with nothing running, so no `result` is coming to arm the clock at.
    if (owedBefore === 0 && this.opts.liveness().owedCount() > 0 && !this.segmentRunning) {
      this.armOwedClock();
    }
  }

  /** Start the owed-delivery countdown, unless one is already running. */
  private armOwedClock(): void {
    // An armed clock is not re-armed by further settles: the bound is on the
    // debt, not on each notification, so a stream of settles cannot walk the
    // deadline forward indefinitely.
    if (this.owedTimer !== undefined) return;
    const timer = setTimeout(() => {
      this.expireOwedDelivery();
    }, this.owedTimeout);
    timer.unref?.();
    this.owedTimer = timer;
  }

  /** The configured owed-delivery wait, or the module default. */
  private get owedTimeout(): number {
    return this.opts.owedDeliveryTimeoutMs ?? OWED_DELIVERY_TIMEOUT_MS;
  }

  /**
   * The owed delivery never came. Clear the debt, say so, and release whatever
   * was waiting behind it.
   */
  private expireOwedDelivery(): void {
    this.owedTimer = undefined;
    const abandoned = this.opts.liveness().expireOwed();
    if (abandoned.length === 0) return;
    this.noteHoldingWork();
    this.owedExpiredAt = Date.now();
    logger.info('[SessionPump] an owed delivery never arrived; releasing the queue', {
      sessionId: this.opts.sessionId,
      tasks: abandoned,
      waitedMs: this.owedTimeout,
    });
    this.fireGateChange();
  }

  /** A segment opened and said nothing for the whole wait: let go, and say so. */
  private expireSegmentStart(): void {
    logger.info('[SessionPump] a segment opened and never spoke; releasing the queue', {
      sessionId: this.opts.sessionId,
    });
    this.fireGateChange();
  }

  /**
   * Tell whoever is waiting that a hold this tracker owned has been released.
   * A throw from the observer is contained: it must not reach the pump's own
   * message loop, where it would be read as the process dying.
   */
  private fireGateChange(): void {
    try {
      this.opts.onGateChange();
    } catch (err) {
      logger.warn('[SessionPump] a dispatch-gate observer threw', {
        sessionId: this.opts.sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * A delivery segment started after its clock had already expired. Logged once
   * with how late it was, so the thirty seconds can be checked against real
   * sessions rather than assumed.
   */
  private noteLateDelivery(): void {
    if (this.owedExpiredAt === undefined) return;
    logger.info('[SessionPump] a delivery arrived after its clock expired', {
      sessionId: this.opts.sessionId,
      lateByMs: Date.now() - this.owedExpiredAt,
    });
    this.owedExpiredAt = undefined;
  }
}

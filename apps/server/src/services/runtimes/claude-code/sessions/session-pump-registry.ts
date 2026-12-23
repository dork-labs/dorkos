/**
 * Every warm claude-code process in this server, the ceiling on how many there
 * may be, and how long an unused one lives (spec `persistent-session-runtime`
 * §4.3-4.4, tasks 3.2 and 3.4).
 *
 * A {@link SessionPump} owns one session's process; this owns the set of them.
 * It is the thing that answers `getSessionWarmth` for a session it has never
 * heard of (`cold`, because there is no process), the thing that reaps one
 * without touching its record, and the thing shutdown reaches to make sure no
 * subprocess outlives DorkOS.
 *
 * ## Two bounds, and neither is session eviction
 *
 * Session RECORDS follow this ceiling (`SESSIONS.RECORDS_PER_WARM_PROCESS`)
 * and `SESSIONS.TIMEOUT_MS` (30 min) retires them. Neither is what happens here. This bounds PROCESSES,
 * two ways at once:
 *
 * - **Time.** A session that has been WARM for `SESSIONS.WARM_IDLE_MS` with no
 *   turn opened is reaped. Invisible to the person: the record, the transcript
 *   and the conversation are untouched, and the next message resumes.
 * - **Count.** At the warm ceiling a new launch reclaims the least recently
 *   used WARM process rather than being refused, because warmth is a cache and
 *   LRU is what a cache does. A host where nothing is reclaimable — every
 *   process mid-turn or parked on a person — WAITS for one to come free, up to
 *   `SESSIONS.WARM_SLOT_WAIT_MS`, and is refused only when that wait runs out
 *   (DOR-3012: seven agents woken by one room post all failed in under two
 *   seconds, on a machine with forty gigabytes to spare).
 *
 * Both ceilings are read at acquire time (see {@link AcquirePumpOptions}) so a
 * config change takes effect on the next launch rather than on a restart.
 *
 * ## The idle timer arms on the state change, not on the window close
 *
 * A pump reaches WARM three ways: an explicit `warm()` that never runs a turn, a
 * turn window closing, and a crash recovery that lands warm. `onStateChange` is
 * the one seam that sees all three, and it is the seam the pump's own contract
 * names for this ("arm the idle timer on the way into `warm`, disarm it on the
 * way into `running`"). Arming on the windower's `onWindowClose` instead would
 * cover only the middle case, and a session warmed but never dispatched to would
 * hold its subprocess for as long as the server ran — so windowing does not arm
 * anything, and this is the single authoritative arming point.
 *
 * Per-pump timers rather than a sweep on the health-check interval, for the same
 * reason: there is nothing to sweep FOR. The timer is armed and disarmed by the
 * two transitions that already happen, so it costs one `setTimeout` per idle
 * session and answers at the moment the session actually went idle instead of up
 * to five minutes later. No new interval is added either way.
 *
 * ## A reap and a dispatch cannot interleave
 *
 * Both decide on the pump's state synchronously and move it synchronously — the
 * reaper through `SessionPump.reap`, the dispatch through its `warm → running`
 * transition — so whichever runs first wins outright and the other is refused by
 * the state machine. There is no window between the two in which a turn is half
 * open on a process being closed. The loser's remedy is the one the registry
 * already documents: a reaped pump is spent, and the next `acquire` builds a
 * fresh one, with the message still queued because a queue row retires on output
 * evidence and never on a dispatch resolving.
 *
 * ## Why shutdown reaches this from a module-level set
 *
 * A registry that owns processes puts itself in {@link shutdownSessionPumps}'
 * reach the moment it creates its first pump, rather than waiting to be
 * registered by a composition root. The failure mode of the alternative is a
 * host that forgot the wiring leaving CLI subprocesses running after DorkOS
 * exits, which is the worst way this could fail and the one nobody would notice
 * until their laptop fan told them. It is the same reasoning `message-dispatcher`
 * gives for wiring its projector hooks on import.
 *
 * ## Every entry keys by ONE resolved id, never by whatever a caller passed
 *
 * A session can be asked about under more than one id: the request UUID a
 * first turn warmed it under, and the canonical id the SDK re-mints on that
 * same turn's `system/init` (ADR-0267). `SessionStore.sessionKeyOf` is the one
 * place that already answers "which key does this session's record live
 * under, given any id it answers to" — this registry takes that resolver
 * ({@link SessionPumpRegistry.constructor}) and runs every caller-supplied id
 * through it before the id ever touches {@link entries}. Before this existed,
 * `acquire`/`peek`/`warmth`/`reap`/`evict` were keyed by the raw id: a pump
 * warmed under the request UUID was invisible to a caller asking by the
 * canonical id, so a second turn under the id the first turn's rebind had just
 * taught the client spawned a SECOND process beside the first, which then sat
 * orphaned until the idle reaper (DOR-1309). Resolving here, once, is what lets
 * `PersistentDispatch` and the runtime's direct `getSessionWarmth`/`reapSession`
 * calls agree without each remembering to resolve for itself.
 *
 * @module services/runtimes/claude-code/sessions/session-pump-registry
 */
import type { SessionWarmth } from '@dorkos/shared/agent-runtime';
import {
  PumpRefusedError,
  SessionPump,
  type PumpState,
  type SessionPumpOptions,
} from './session-pump.js';
import { WarmSlotBook } from './warm-slot-book.js';
import type { PumpStopReason, PumpTeardownReason } from './session-pump-contract.js';
import { logger } from '../../../../lib/logger.js';

/**
 * How often a launch waiting for a slot checks again with nothing having woken
 * it. A warm process whose background work ends frees a slot without changing
 * state, so no transition announces it.
 */
const SLOT_RECHECK_MS = 15_000;

/** Registries holding at least one pump, so shutdown can reach every process. */
const liveRegistries = new Set<SessionPumpRegistry>();

/** What one `acquire` needs beyond the pump's own options. */
export interface AcquirePumpOptions extends Omit<SessionPumpOptions, 'sessionId' | 'reserveSlot'> {
  /**
   * Ceiling on simultaneous processes. A function is read at every launch, so a
   * config change applies to the next process that starts, a relaunch of this
   * one included; production passes `resolveMaxWarmSessions`
   * (`slot-wait/warm-ceiling-size.ts`).
   */
  maxWarmSessions: number | (() => number);
  /**
   * How long a launch may wait for a slot when the ceiling is full and nothing
   * can be reclaimed, before it is refused. `SESSIONS.WARM_SLOT_WAIT_MS` in
   * production.
   */
  slotWaitMs: number;
  /**
   * Called once per launch that has to wait for a slot, as the wait begins, so
   * the turn can say it is waiting rather than look stuck.
   */
  onWaitingForSlot?: () => void;
  /**
   * How long this session may sit WARM with no turn open before its process is
   * given back, read at acquire time for the same reason. Task 3.8 supplies
   * `SESSIONS.WARM_IDLE_MS`.
   */
  warmIdleMs: number;
  /**
   * How long after a turn ends this session's process is off limits to a
   * reclaim, so a launch waits for a slot instead (DOR-4498). Production
   * passes `SESSIONS.RECLAIM_GRACE_MS`; unset, a reclaim may take it at once.
   */
  reclaimGraceMs?: number;
  /**
   * Read when this session's launch needs a slot: true when a person is waiting
   * on the turn, so it may take a process inside its grace rather than wait.
   */
  skipReclaimGrace?: () => boolean;
}

/** A pump plus the per-session bounds its acquire was held to. */
interface PumpEntry {
  pump: SessionPump;
  warmIdleMs: number;
  reclaimGraceMs: number;
  skipReclaimGrace?: () => boolean;
  /** When the pump last went WARM, or undefined while it is not WARM. */
  warmSince?: number;
  /** The armed idle timer, or undefined when this session is not sitting warm. */
  idleTimer?: ReturnType<typeof setTimeout>;
}

/**
 * The warm processes this server is holding, keyed by session.
 *
 * A pump enters on {@link acquire} and leaves when it is reaped, evicted, or
 * torn down — a spent pump is dropped rather than reused, so the next dispatch
 * builds a fresh one with fresh capabilities and a fresh input stream. A crashed
 * pump deliberately STAYS: its recovery is a relaunch of the same pump
 * (`CRASHED → RESUMING`), which is where the resume path lives.
 */
export class SessionPumpRegistry {
  private readonly entries = new Map<string, PumpEntry>();
  private readonly slots = new WarmSlotBook();
  /** Launches waiting for a slot, each woken by anything that might free one. */
  private readonly slotWaiters = new Set<() => void>();
  /**
   * Bumped by everything that might free a slot. A launch reads it before it
   * checks, and does not sleep if it moved since: a slot freed while the launch
   * was busy reclaiming would otherwise wake nobody, and it would sleep a whole
   * {@link SLOT_RECHECK_MS} beside a free slot.
   */
  private slotChanges = 0;
  /** Sessions whose launch is waiting for a slot, in the order they arrived. */
  private readonly slotQueue: string[] = [];
  /**
   * Reaps whose process is still closing. Each counts against the ceiling until
   * it has gone, and shutdown waits for them, because none of them is in
   * {@link entries} any more.
   */
  private readonly closing = new Set<Promise<boolean>>();
  /** Sessions whose wait a Stop has ended, read once by the waiting launch. */
  private readonly stoppedWaits = new Set<string>();
  /** Launches that may skip the reclaim grace and are reaching for a slot now. */
  private readonly jumping = new Set<string>();
  /** Wakes waiting launches when the soonest reclaim grace ends (DOR-4498). */
  private graceWake?: ReturnType<typeof setTimeout>;
  /**
   * Sessions whose process closes when its turn ends ({@link closeWhere}), with
   * the test that marked them, asked again before the close.
   */
  private readonly closeWhenWarm = new Map<string, (pump: SessionPump) => boolean>();

  /**
   * Build a registry that resolves every caller-supplied id through ONE
   * source of truth before it ever keys {@link entries} — see the module doc.
   *
   * @param sessionKeyOf - Answers "which key does this session's pump live
   *   under, given any id it answers to" — `SessionStore.sessionKeyOf` in
   *   production (DOR-1309). A raw id the resolver has never heard of comes
   *   back unchanged, which is correct: a genuinely new session has nothing to
   *   resolve TO yet.
   */
  constructor(private readonly sessionKeyOf: (sessionId: string) => string) {}

  /**
   * The pump for `sessionId`, creating one (COLD, unlaunched) if there is none.
   *
   * Creating a pump costs nothing and boots nothing; the ceiling is enforced
   * when a process is actually about to be booted, because that is what the
   * ceiling counts.
   *
   * The resolution below is belt-and-braces here, not load-bearing: in
   * production `acquire` is reached only from `PersistentDispatch`'s own
   * private `acquire`, which is never called with anything but ITS caller's
   * already-resolved key — so this never actually sees a raw unresolved id.
   * Kept anyway (rather than trusting the caller) because a registry that
   * only resolves correctly when called a specific way is a trap for the
   * next caller that doesn't; not separately pinned by a test, because no
   * behaviour observes it (see {@link peek} and `warmth`/`reap`, which ARE
   * reached with raw ids and so ARE pinned, `persistent-dispatch.test.ts`'s
   * DOR-1309 block).
   *
   * @param sessionId - Session the pump belongs to, in any id it answers to
   * @param opts - The launcher, the two bounds, and the pump's seams
   */
  acquire(sessionId: string, opts: AcquirePumpOptions): SessionPump {
    const key = this.sessionKeyOf(sessionId);
    const existing = this.entries.get(key);
    if (existing) return existing.pump;
    const {
      maxWarmSessions,
      warmIdleMs,
      slotWaitMs,
      onWaitingForSlot,
      reclaimGraceMs,
      skipReclaimGrace,
      ...pumpOpts
    } = opts;
    const ceiling = typeof maxWarmSessions === 'function' ? maxWarmSessions : () => maxWarmSessions;
    const pump: SessionPump = new SessionPump({
      ...pumpOpts,
      sessionId: key,
      reserveSlot: () => this.reserveSlot(key, pump, ceiling(), slotWaitMs, onWaitingForSlot),
      onStateChange: (change) => {
        // The registry's own bookkeeping runs FIRST, so a throw from the
        // caller's observer cannot cost this session its idle timer. The pump
        // catches and logs whatever either of us throws.
        this.noteStateChange(key, pump, change.to);
        pumpOpts.onStateChange?.(change);
      },
    });
    this.entries.set(key, {
      pump,
      warmIdleMs,
      reclaimGraceMs: reclaimGraceMs ?? 0,
      skipReclaimGrace,
    });
    liveRegistries.add(this);
    return pump;
  }

  /** The pump for `sessionId`, or undefined when this server holds none. */
  peek(sessionId: string): SessionPump | undefined {
    return this.entries.get(this.sessionKeyOf(sessionId))?.pump;
  }

  /**
   * How warm `sessionId` is. `'cold'` for a session this registry has never
   * heard of, which is the honest answer: there is no process.
   *
   * @param sessionId - Session to report on, in any id it answers to
   */
  warmth(sessionId: string): SessionWarmth {
    return this.entries.get(this.sessionKeyOf(sessionId))?.pump.warmth ?? 'cold';
  }

  /** How many processes exist or are booting right now — what the ceiling counts. */
  liveCount(): number {
    // A reaped process left `entries` the moment it was reaped, but it is still
    // closing; it counts until it has gone, so the ceiling holds exactly.
    let live = this.closing.size;
    for (const entry of this.entries.values()) if (entry.pump.holdsProcess) live += 1;
    return live;
  }

  /** How many sessions this registry is tracking, warm or not. */
  get size(): number {
    return this.entries.size;
  }

  /**
   * Close `sessionId`'s process without touching its session record or its
   * transcript. Idempotent, and a no-op for a session that is not warm — a
   * timer or a sweep asking at the wrong moment is a normal outcome, not an
   * error.
   *
   * @param sessionId - Session whose process should be given back, in any id
   *   it answers to
   * @returns True when the process was closed, false when the pump declined
   *   (not warm, or parked on a person) or there was nothing to close
   */
  async reap(sessionId: string, opts: { quiet?: boolean } = {}): Promise<boolean> {
    const key = this.sessionKeyOf(sessionId);
    const entry = this.entries.get(key);
    if (!entry) return false;
    return this.whileDraining(entry, entry.pump.reap(opts));
  }

  /**
   * Await a reap, counting its process as live while it closes.
   *
   * The pump left `entries` when it moved to REAPED ({@link noteStateChange}),
   * before its process finished closing — so a dispatch in that span acquires a
   * fresh pump instead of meeting the spent one ("cannot go from reaped to
   * warming", DOR-3012). Until the close finishes it still holds memory, so it
   * still counts against the ceiling here.
   *
   * @param entry - The entry being reaped
   * @param reaping - The pump's reap, already started
   * @returns What the reap returned
   */
  private async whileDraining(entry: PumpEntry, reaping: Promise<boolean>): Promise<boolean> {
    // The pump's synchronous part has run: a reap that is going ahead has
    // already moved it to REAPED, and one that declined has not.
    if (entry.pump.state !== 'reaped') return reaping;
    this.closing.add(reaping);
    // The drop above may have taken the last entry; shutdown still has to wait
    // for this close, so the registry stays where shutdown looks.
    liveRegistries.add(this);
    try {
      return await reaping;
    } finally {
      this.closing.delete(reaping);
      if (this.entries.size === 0 && this.closing.size === 0) liveRegistries.delete(this);
      this.wakeSlotWaiters();
    }
  }

  /**
   * Drop a session for good: close its process unconditionally, then forget it.
   * This is the eviction edge — the caller drops the session RECORD afterwards,
   * so no subprocess outlives the record it belongs to.
   *
   * The resolution below is belt-and-braces here too, for the same reason as
   * {@link acquire}: production reaches this only from `PersistentDispatch`'s
   * private `replaceProcess`, always with an already-resolved key.
   *
   * @param sessionId - Session going away, in any id it answers to
   * @param reason - Why the pump is ending (`PumpTeardownReason`)
   * @param stopFor - For a `stop`, a pause or a credits unlink (DOR-3844)
   */
  async evict(
    sessionId: string,
    reason: PumpTeardownReason,
    stopFor?: PumpStopReason
  ): Promise<void> {
    const key = this.sessionKeyOf(sessionId);
    const entry = this.entries.get(key);
    if (!entry) return;
    await entry.pump.teardown(reason, stopFor);
    // Only if it is still this pump: a fresh one acquired under the same key
    // while the teardown ran is not the one going away.
    if (this.entries.get(key) === entry) this.drop(key);
  }

  /**
   * Close every warm, quiet process `pick` chooses now (DOR-3418: a folder
   * marked never-use). One it chooses that is not ready to close is marked
   * instead, and a running turn is never cut short:
   *
   * - running, starting, or opening a turn: it closes once it is next warm,
   *   which for a turn is when that turn ends;
   * - warm but still working (helpers, background tasks, a person's answer
   *   awaited): it keeps its process, exactly as the idle reaper decides. It
   *   closes at the end of its next turn, or when the idle reaper takes it:
   *   once it has been quiet for a whole idle window, or once its work or its
   *   wait on a person hits the four-hour ceiling. Nothing closes it sooner.
   *
   * The mark asks `pick` again before closing, and a pump `pick` no longer
   * chooses loses it, so taking a folder off the list keeps its processes.
   *
   * @param pick - Whether this pump's process should go
   * @returns The sessions whose process was closed now
   */
  async closeWhere(pick: (pump: SessionPump) => boolean): Promise<string[]> {
    const closing: Array<Promise<string | undefined>> = [];
    for (const [key, entry] of [...this.entries]) {
      if (!pick(entry.pump)) {
        this.closeWhenWarm.delete(key);
        continue;
      }
      // A reap decides at once; only the process's close is awaited.
      const reaping = this.reap(key, { quiet: true });
      closing.push(reaping.then((done) => (done ? key : undefined)));
      // Declined while it still holds a process: marked (see above). A reap
      // going ahead dropped the entry, and with it any mark.
      if (entry.pump.holdsProcess) this.closeWhenWarm.set(key, pick);
    }
    const closed = await Promise.all(closing);
    return closed.filter((key): key is string => key !== undefined);
  }

  /**
   * Close every process this registry holds. Used by shutdown; a failure on one
   * session never stops the others, because the point is that nothing is left
   * running.
   */
  async teardownAll(): Promise<void> {
    const entries = [...this.entries.values()];
    // Through `drop`, and BEFORE the teardowns, for two reasons: it is the one
    // place a pump leaves this registry, so no exit can forget to take its idle
    // timer with it; and a pump torn down while its entry was still here would
    // report the state change into an entry about to be discarded anyway.
    for (const entry of entries) this.drop(entry.pump.sessionId);
    clearTimeout(this.graceWake);
    // A reaped process still closing left `entries` already; its own drain
    // closes it, so shutdown waits for that rather than leaving it behind.
    const results = await Promise.allSettled([
      ...entries.map((entry) => entry.pump.teardown('shutdown')),
      ...this.closing,
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        logger.warn('[SessionPumpRegistry] a pump failed to tear down', {
          error:
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason as string),
        });
      }
    }
  }

  /**
   * Forget a spent pump, and stop shutdown looking here once none are left.
   *
   * The single exit: everything a pump leaves behind — its idle timer, its slot
   * reservation, its place in the recency order — is given back here, so no
   * caller has to remember to.
   */
  private drop(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry) this.disarmIdle(entry);
    this.entries.delete(sessionId);
    this.closeWhenWarm.delete(sessionId);
    // Releases the reservation too, so a launch that died between claiming a
    // slot and reaching WARMING cannot shrink the ceiling for good.
    this.slots.forget(sessionId);
    if (this.entries.size === 0 && this.closing.size === 0) liveRegistries.delete(this);
    this.wakeSlotWaiters();
  }

  /**
   * The pump moved. Everything the ceiling and the idle timer need to know
   * happens here, because every one of them is a transition.
   *
   * @param sessionId - Whose pump moved
   * @param pump - The pump that moved, which may no longer be this key's
   * @param to - The state it moved into
   */
  private noteStateChange(sessionId: string, pump: SessionPump, to: PumpState): void {
    const entry = this.entries.get(sessionId);
    // A spent pump still closing reports its last moves after a fresh one has
    // taken its key; they are not the fresh one's to hear.
    if (!entry || entry.pump !== pump) return;
    if (to === 'reaped') {
      // A reaped pump is spent the moment it is reaped: forget it now, not when
      // its process has finished closing, so the next dispatch builds a fresh
      // one rather than meeting this one (DOR-3012). `whileDraining` keeps it
      // counted until the close is done.
      this.drop(sessionId);
      return;
    }
    // The launch this session reserved a slot for has settled one way or the
    // other: either it holds a process now (and `liveCount` sees it) or it never
    // will. Either way the reservation has done its job.
    this.slots.release(sessionId);
    this.slots.touch(sessionId);
    // Any move can free a slot for a launch that is waiting: a turn ending
    // (RUNNING → WARM) makes a process reclaimable, and a launch that failed
    // gives its reservation back.
    this.wakeSlotWaiters();
    if (to === 'warm') {
      entry.warmSince = Date.now();
      this.armIdle(entry);
      // Marked by `closeWhere`: after this transition, never inside it.
      if (this.closeWhenWarm.has(sessionId)) {
        setImmediate(() => {
          void this.closeMarked(sessionId, entry);
        });
      }
      return;
    }
    entry.warmSince = undefined;
    this.disarmIdle(entry);
  }

  /**
   * A marked pump reached WARM: close it if its mark still holds.
   *
   * The mark stays until the process closes. A reap can decline here: a pump
   * that reached WARM by starting up while a message waited has that message's
   * turn open by now, and one still working keeps its process. Either way it is
   * asked again when it is next warm, so a decline never loses the mark.
   *
   * @param sessionId - The marked session
   * @param entry - Its entry when it reached WARM
   */
  private async closeMarked(sessionId: string, entry: PumpEntry): Promise<void> {
    if (this.entries.get(sessionId) !== entry) return;
    const pick = this.closeWhenWarm.get(sessionId);
    if (pick === undefined) return;
    try {
      // Started again on another folder, or the folder came off the list.
      if (!pick(entry.pump)) {
        this.closeWhenWarm.delete(sessionId);
        return;
      }
      // Quiet: a decline here is expected, and it is asked again next time.
      await this.reap(sessionId, { quiet: true });
    } catch (err) {
      logger.warn('[SessionPumpRegistry] a marked process did not close', {
        session: sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Start (or restart) this session's idle countdown. Restarting rather than
   * leaving an armed timer alone matters on the WARM → WARM-again path a turn
   * makes: the window that just closed is the activity the next five minutes are
   * measured from.
   *
   * @param entry - The session whose countdown this is
   * @param delayMs - How long to wait, when it is not a whole fresh window —
   *   {@link onIdle} uses it to measure out the remainder after a frame that
   *   arrived with no turn open
   */
  private armIdle(entry: PumpEntry, delayMs?: number): void {
    this.disarmIdle(entry);
    const timer = setTimeout(() => {
      void this.onIdle(entry.pump.sessionId);
    }, delayMs ?? entry.warmIdleMs);
    timer.unref?.();
    entry.idleTimer = timer;
  }

  /** Cancel this session's idle countdown, if one is armed. */
  private disarmIdle(entry: PumpEntry): void {
    if (entry.idleTimer !== undefined) clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }

  /**
   * The idle window elapsed with no turn opened: give the process back.
   *
   * A reap can decline — a session parked on a person is never idle-reaped, and
   * `INTERACTION_TIMEOUT_MS` (10 min) is deliberately longer than the idle window
   * (5 min), so somebody who walks away from an approval card WILL be sitting
   * here when this fires. An unanswered prompt now parks rather than being
   * refused at that countdown, so the decline can repeat for up to
   * `INTERACTION_PARK_CEILING_MS` (4 h) — which is the cost the ceiling exists
   * to bound, because a ceiling of parked sessions fills it. The decline is answered by arming another full window
   * rather than by retrying immediately: the process is not wasted while a person
   * is expected back at it, and one more window is a bounded wait, not a spin.
   *
   * @param sessionId - The session whose window elapsed
   */
  private async onIdle(sessionId: string): Promise<void> {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    entry.idleTimer = undefined;
    // A warm process is not idle merely because DorkOS opened no turn in it.
    // Between turns it can be running helper agents, delivering a notification
    // to itself, or talking at length with no window around it, and the timer
    // used to see none of that: it measured only the gap since the last window
    // closed, so a process mid-conversation with itself was reaped at five
    // minutes with its work in flight (spec `warm-process-lifecycle` D1).
    //
    // Two separate bounds, and the reap below is what applies the first. A
    // process that is not quiet declines the reap until its busy spell hits the
    // four-hour ceiling; a process that IS quiet but produced a frame inside
    // this window is measured again from that frame.
    const quietness = entry.pump.quietness();
    if (quietness.quiet) {
      const sinceFrame = Date.now() - quietness.lastFrameAt;
      if (sinceFrame < entry.warmIdleMs) {
        logger.debug(
          '[SessionPumpRegistry] frames are still arriving; measuring the window again',
          {
            session: sessionId,
            sinceFrameMs: sinceFrame,
          }
        );
        this.armIdle(entry, entry.warmIdleMs - sinceFrame);
        return;
      }
    }
    // `entry.warmIdleMs` IS the idle duration this fired at — the timer that
    // just elapsed was armed for exactly that long, so there is no separate
    // clock to read. One line at info, greppable by session, is what makes a
    // process going away for lack of use distinguishable in the log from one
    // that crashed or was evicted (DOR-1323, flag-on run L-11 — this exit used
    // to say nothing at all). A warm process has exactly two ways to go away,
    // this and the ceiling reclaim below, and both say so once at `info`.
    if (await this.reap(sessionId)) {
      logger.info('[SessionPumpRegistry] retired an idle warm process', {
        session: sessionId,
        idleMs: entry.warmIdleMs,
      });
      return;
    }
    // Still on the books and still warm: the reap was declined, so ask again a
    // window from now. Any other state has its own arming rule and gets it from
    // `noteStateChange`.
    if (this.entries.get(sessionId) === entry && entry.pump.state === 'warm') {
      this.armIdle(entry);
    }
  }

  /**
   * Claim a slot for a process about to be booted, reclaiming the least recently
   * used warm one when the ceiling is full, and waiting for one to come free
   * when nothing can be reclaimed.
   *
   * A full ceiling is a queue, not a failure (DOR-3012). Every process being
   * mid-turn is the busiest moment a room has — one post that names seven
   * agents — and refusing then turned each of them into "ran into a problem".
   *
   * - **Woken, not polled.** Every state change and every drop wakes the
   *   waiters, because those are what free a slot; {@link SLOT_RECHECK_MS} is
   *   the backstop for the one that is not a transition (a warm process whose
   *   background work ends becomes reclaimable without moving). A wake that
   *   lands while a launch is busy reclaiming is not lost: {@link slotChanges}
   *   moved, so it checks again instead of sleeping.
   * - **First come, first served.** Only the launch at the head of
   *   {@link slotQueue} may take a slot or reclaim one, and a new launch joins
   *   the back while anybody waits, so a turn that has waited forty minutes is
   *   never passed by one that arrived a second ago.
   * - **Stop and leaving are checked before every grant,** because a slot
   *   granted to a launch nobody wants any more is either a turn that runs after
   *   Stop was acknowledged, or a reservation that is never given back and
   *   shrinks the ceiling for the life of the server.
   *
   * @param sessionId - The session asking, for the refusal's message
   * @param pump - The pump asking, which must still be this key's to be granted
   * @param maxWarmSessions - The ceiling this launch is held to
   * @param slotWaitMs - How long to wait for a slot before refusing
   * @param onWaitingForSlot - Told once, when the wait begins
   * @throws PumpRefusedError `warm-ceiling` when no slot came free within
   *   `slotWaitMs`; `process-gone` when the session left or was stopped while
   *   it waited
   */
  private async reserveSlot(
    sessionId: string,
    pump: SessionPump,
    maxWarmSessions: number,
    slotWaitMs: number,
    onWaitingForSlot?: () => void
  ): Promise<void> {
    const deadline = Date.now() + slotWaitMs;
    let queued = false;
    /** Throws when this launch may no longer be granted a slot. */
    const assertStillWanted = (): void => {
      if (this.stoppedWaits.delete(sessionId)) {
        throw new PumpRefusedError(
          'process-gone',
          `session ${sessionId} was stopped while it waited for a warm slot`
        );
      }
      if (this.entries.get(sessionId)?.pump !== pump) {
        throw new PumpRefusedError(
          'process-gone',
          `session ${sessionId} left the registry while it waited for a warm slot`
        );
      }
    };
    const grant = (): boolean => {
      assertStillWanted();
      return this.slots.grant(sessionId, this.liveCount(), maxWarmSessions);
    };
    try {
      for (;;) {
        const seen = this.slotChanges;
        // A launch that may skip the reclaim grace (a person's) does not wait in
        // line behind agent launches held by one (DOR-4498), and while it is
        // reaching for a slot the agents step aside, so the slot it frees is the
        // one it gets. Agents keep their first-come order among themselves.
        const jumps = this.entries.get(sessionId)?.skipReclaimGrace?.() === true;
        // Re-read every pass: an answer that flips to "wait" must leave the set,
        // or it would hold every launch, itself included, until the deadline.
        if (jumps) this.jumping.add(sessionId);
        else this.jumping.delete(sessionId);
        const myTurn =
          jumps ||
          (this.jumping.size === 0 &&
            (this.slotQueue.length === 0 || this.slotQueue[0] === sessionId));
        if (myTurn) {
          if (grant()) return;
          // A process still closing frees its slot in seconds, and its close
          // wakes this wait. Reclaiming meanwhile would take a second chat's
          // warm process for one launch.
          if (this.closing.size === 0) {
            const reclaimed = await this.reclaimWarmSlot(sessionId);
            if (grant()) return;
            // A reclaim that freed a slot somebody else took is a reason to
            // look again at once, not to sleep.
            if (reclaimed) continue;
          }
        } else {
          assertStillWanted();
        }
        const left = deadline - Date.now();
        if (left <= 0) {
          throw new PumpRefusedError(
            'warm-ceiling',
            `cannot warm session ${sessionId}: ${maxWarmSessions} warm sessions already, and none came free within ${Math.round(slotWaitMs / 1000)}s`
          );
        }
        if (!queued) {
          queued = true;
          this.slotQueue.push(sessionId);
          logger.info('[SessionPumpRegistry] every warm slot is busy; waiting for one', {
            session: sessionId,
            ceiling: maxWarmSessions,
            waitMs: slotWaitMs,
            ahead: this.slotQueue.length - 1,
          });
          try {
            onWaitingForSlot?.();
          } catch (err) {
            logger.warn('[SessionPumpRegistry] a slot-wait observer threw', {
              session: sessionId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          // Queued behind somebody: their turn comes first, so look again
          // knowing that, rather than sleeping on a check made before it.
          continue;
        }
        if (this.slotChanges === seen) {
          await this.waitForSlotChange(Math.min(left, SLOT_RECHECK_MS));
        }
      }
    } finally {
      this.stoppedWaits.delete(sessionId);
      const jumped = this.jumping.delete(sessionId);
      if (queued) this.slotQueue.splice(this.slotQueue.indexOf(sessionId), 1);
      // The next launch in line may go now, whether this one got a slot or
      // left without one.
      if (queued || jumped) this.wakeSlotWaiters();
    }
  }

  /**
   * Whether `sessionId`'s launch is waiting for a slot right now — for a
   * dispatch that joins a launch already waiting, which has to say so too.
   *
   * @param sessionId - Session to ask about, in any id it answers to
   */
  isWaitingForSlot(sessionId: string): boolean {
    return this.slotQueue.includes(this.sessionKeyOf(sessionId));
  }

  /**
   * Make every waiting launch look again now, because something that decides
   * whether it may take a slot changed without a state change: a person's turn
   * joined a launch that was waiting, and may skip the reclaim grace (DOR-4498).
   */
  recheckSlotWaits(): void {
    this.wakeSlotWaiters();
  }

  /**
   * End a launch's wait for a slot, because the person pressed Stop on the turn
   * it was for. The launch is refused as `process-gone`, which a dispatch that
   * knows it was stopped settles as interrupted rather than failed.
   *
   * @param sessionId - Session whose wait to end, in any id it answers to
   * @returns True when the session was waiting and now is not
   */
  stopSlotWait(sessionId: string): boolean {
    const key = this.sessionKeyOf(sessionId);
    if (!this.slotQueue.includes(key)) return false;
    this.stoppedWaits.add(key);
    this.wakeSlotWaiters();
    return true;
  }

  /**
   * Resolve on the next thing that might free a slot, or after `ms`.
   *
   * @param ms - The longest to wait before checking again anyway
   */
  private waitForSlotChange(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.slotWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      this.slotWaiters.add(done);
    });
  }

  /**
   * Wake waiting launches when the soonest reclaim grace ends. One timer at a
   * time: a later call replaces it, since every call carries the soonest end.
   *
   * @param ms - How long until the soonest grace ends
   */
  private wakeWhenGraceEnds(ms: number): void {
    clearTimeout(this.graceWake);
    this.graceWake = setTimeout(() => {
      this.graceWake = undefined;
      this.wakeSlotWaiters();
    }, ms + 1);
    this.graceWake.unref?.();
  }

  /** Wake every launch waiting for a slot, so each checks again. */
  private wakeSlotWaiters(): void {
    this.slotChanges += 1;
    for (const wake of [...this.slotWaiters]) wake();
  }

  /**
   * Reap the least recently used WARM process to make room for one more.
   *
   * Only WARM pumps are candidates. A RUNNING one is mid-turn and reclaiming it
   * would kill a turn somebody is watching; a WARMING one is the launch this may
   * itself be racing. Candidates are tried least-recent first and the first one
   * that actually goes wins — a pump can decline (parked on a person), and the
   * right answer to that is the next-least-recent, not a refusal.
   *
   * @param asking - The session wanting the slot, which never reclaims itself
   * @returns True when a process was closed, false when none could be
   */
  private async reclaimWarmSlot(asking: string): Promise<boolean> {
    const candidates: string[] = [];
    const now = Date.now();
    let graceLeft = Infinity;
    // A person waiting on this turn never waits behind a grace: LRU still takes
    // the process that has been quiet longest, which is the oldest grace.
    const ignoresGrace = this.entries.get(asking)?.skipReclaimGrace?.() === true;
    for (const [sessionId, entry] of this.entries) {
      if (sessionId === asking || entry.pump.state !== 'warm') continue;
      // Inside its grace a process sits out (DOR-4498): it is most likely a busy
      // lane between two turns, and taking it costs a relaunch of every MCP
      // server it runs. The launch waits instead, at most until a grace ends.
      const left = (entry.warmSince ?? 0) + entry.reclaimGraceMs - now;
      if (left > 0 && !ignoresGrace) graceLeft = Math.min(graceLeft, left);
      else candidates.push(sessionId);
    }
    // A grace running out changes no state, so nothing else would wake a wait.
    if (graceLeft !== Infinity) this.wakeWhenGraceEnds(graceLeft);
    for (const sessionId of this.slots.leastRecentFirst(candidates)) {
      if (await this.reap(sessionId, { quiet: true })) {
        // `info`, matching the idle reap above: both are a warm process going
        // away, and this is the RARER and more surprising of the two — a
        // session losing its process to make room for another one. Logging the
        // routine exit louder than the contended one told the story backwards
        // (DOR-1442).
        logger.info('[SessionPumpRegistry] reclaimed a warm slot', { reaped: sessionId, asking });
        return true;
      }
    }
    // The last resort (DOR-2065, DOR-2717): a process holding for nothing but
    // background shells and session timers. Either can run for ever (a dev
    // server, a `/loop`), so twelve of them must not lock every other chat out.
    // Never a helper, a Monitor or an owed delivery — those still refuse. The
    // reclaim itself wakes nobody (its woken turn would only reclaim the next
    // slot), so a chat holding a `/loop` is not relaunched for ever. The agent
    // hears on its next turn: DorkOS's note for the jobs, the CLI's own resume
    // notice for a shell, and DorkOS's one-time note for a timer, which the CLI
    // does not always give (DOR-3755, `dispatch/session-timers.ts`). A chat that
    // ended its turn holding only timers, which leave no stop line, may still be
    // woken once by the held-work watch
    // (`conversations/chat-messages/report-back/held-work-watch.ts`).
    for (const sessionId of this.slots.leastRecentFirst(candidates)) {
      const entry = this.entries.get(sessionId);
      if (entry === undefined) continue;
      if (!(await this.whileDraining(entry, entry.pump.reapReclaimable()))) continue;
      logger.info('[SessionPumpRegistry] reclaimed a warm slot from a background shell or timer', {
        reaped: sessionId,
        asking,
      });
      return true;
    }
    return false;
  }
}

/**
 * {@link SessionPumpRegistry.closeWhere} across every registry in this server.
 *
 * @param pick - Whether this pump's process should go
 * @returns The sessions whose process was closed now
 */
export async function closeWarmPumpsWhere(pick: (pump: SessionPump) => boolean): Promise<string[]> {
  const closed = await Promise.all(
    [...liveRegistries].map((registry) => registry.closeWhere(pick))
  );
  return closed.flat();
}

/**
 * Close every warm claude-code process in this server.
 *
 * Wired into `shutdownServices()` so no CLI subprocess outlives DorkOS, and a
 * no-op when nothing was ever warmed — which is every server today, since the
 * pump is not on the turn path until task 3.8.
 */
export async function shutdownSessionPumps(): Promise<void> {
  if (liveRegistries.size === 0) return;
  const registries = [...liveRegistries];
  liveRegistries.clear();
  await Promise.allSettled(registries.map((registry) => registry.teardownAll()));
  logger.info('[SessionPumpRegistry] warm sessions closed', { registries: registries.length });
}

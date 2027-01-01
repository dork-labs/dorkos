/**
 * The one line for a Claude program when the warm ceiling is full (DOR-3012).
 *
 * Everything that needs a program waits here: a launch on the warm path, a turn
 * with Warm agents off, and a message asking for its program before its turn
 * starts ({@link SlotLine.claim}). So one order holds for all of them.
 *
 * - **Woken, not polled.** Whatever may free a slot calls {@link SlotLine.wake};
 *   {@link SLOT_RECHECK_MS} is the backstop for the one that is not a
 *   transition (a warm process whose background work ends).
 * - **Oldest first.** Places are kept in the order their messages were sent, so
 *   a message picked up again after a restart keeps its place ahead of newer
 *   ones. A person's turn goes ahead of all of them (DOR-4498).
 * - **Asked again before every grant.** A slot granted to work nobody wants any
 *   more is a reservation that shrinks the ceiling.
 *
 * @module services/runtimes/claude-code/sessions/slot-wait/slot-line
 */
import type { TurnSlotAnswer, TurnSlotAsk } from '@dorkos/shared/dispatch-hold';
import { logger } from '../../../../../lib/logger.js';
import type { WarmSlotBook } from '../warm-slot-book.js';

/**
 * How often a waiting place checks again with nothing having woken it. A warm
 * process whose background work ends frees a slot without changing state, so
 * no transition announces it.
 */
const SLOT_RECHECK_MS = 15_000;

/**
 * Turns with Warm agents off, each holding its own program right now (DOR-5754).
 * They take the same slots as warm ones, so the warm pool counts them too.
 */
const running = new Set<symbol>();

/** How many cold turns hold a program now, for the process count Control Center shows. */
export function coldTurnsRunning(): number {
  return running.size;
}

/**
 * Count one more cold program until the returned function is called.
 *
 * @param sessionId - The chat it runs for
 */
export function coldProgramStarted(sessionId: string): () => void {
  const program = Symbol(sessionId);
  running.add(program);
  return () => void running.delete(program);
}

/** What the line reads and does through the registry that owns the processes. */
export interface SlotLineDeps {
  /** How many programs exist, are starting or are still closing. */
  occupied(): number;
  /** Whether a process is closing now, so its slot is seconds away. */
  isClosing(): boolean;
  /** Close one warm process for `key`; `waitedMs` is how long the line has waited. False when none could be. */
  reclaim(key: string, skipsGrace: boolean, waitedMs: number): Promise<boolean>;
}

/** One wait for a slot. */
export interface SlotAsk {
  /** The chat, by its resolved key. */
  key: string;
  /** The ceiling in force, read at every try. */
  ceiling(): number;
  /** When its message was sent, epoch ms: its place in line. Now, when absent. */
  since?: number;
  /** When to give up, epoch ms. */
  deadline: number;
  /** Whether it goes ahead of agent work and may take a process inside its grace. */
  goesFirst(): boolean;
  /** Read before every grant: false (or a throw) when the slot is no longer wanted. */
  isWanted(): boolean;
  /** Told once, when the wait begins. */
  onWaiting?(): void;
}

/** A place in line. */
interface Place {
  readonly key: string;
  readonly since: number;
  /** When it began to wait here, epoch ms. */
  readonly askedAt: number;
}

/** The line, and who holds a slot that is not a process yet. */
export class SlotLine {
  /** Waiting places, oldest message first. */
  private readonly places: Place[] = [];
  /** Asks that go first and are reaching for a slot now. */
  private readonly first = new Set<SlotAsk>();
  private readonly sleepers = new Set<() => void>();
  /**
   * Bumped by everything that might free a slot. An ask reads it before it
   * checks and does not sleep if it moved since, or a slot freed while it was
   * busy reclaiming would wake nobody.
   */
  private changes = 0;
  /** Chats whose slot was claimed ahead of their turn, by how many claims hold it. */
  private readonly claims = new Map<string, number>();
  /** Chats whose claim waits for a slot, by how many claims wait. */
  private readonly asking = new Map<string, number>();
  /** While true, nobody gets a slot: every program is being closed for good. */
  private closed = false;
  /** Counts closings, so a wait begun before one never outlives it. */
  private era = 0;

  /**
   * A line over one registry's processes.
   *
   * @param book - Granted slots that are not processes yet
   * @param deps - What the registry answers for it
   */
  constructor(
    private readonly book: WarmSlotBook,
    private readonly deps: SlotLineDeps
  ) {}

  /** Make every waiting place look again. */
  wake(): void {
    this.changes += 1;
    for (const wake of [...this.sleepers]) wake();
  }

  /**
   * Close the line for a shutdown: whoever waits gets no slot, and a claim that
   * waits is not answered, so its message stays in its queue for the next start.
   *
   * @returns Open it again, for asks made after that
   */
  close(): () => void {
    this.closed = true;
    this.era += 1;
    this.wake();
    return () => void (this.closed = false);
  }

  /**
   * Whether a chat waits for a slot, or holds one, ahead of its turn.
   *
   * @param key - The chat, by its resolved key
   */
  isAhead(key: string): boolean {
    return this.claims.has(key) || this.asking.has(key);
  }

  /**
   * Whether a chat's slot was claimed ahead of its turn: its process is not to
   * be reclaimed, and its slot is kept if the process goes.
   *
   * @param key - The chat, by its resolved key
   */
  isClaimed(key: string): boolean {
    return this.claims.has(key);
  }

  /**
   * Wait for a slot and reserve it for `ask.key`.
   *
   * @param ask - Who asks, and until when
   * @returns False when the deadline passed with no slot free, or it is not wanted any more
   * @throws Whatever {@link SlotAsk.isWanted} throws
   */
  async take(ask: SlotAsk): Promise<boolean> {
    // From now, not from `since`: words sent before a restart have not waited here yet.
    const askedAt = Date.now();
    const since = ask.since ?? askedAt;
    const { era } = this;
    let place: Place | undefined;
    try {
      for (;;) {
        const seen = this.changes;
        // Read again on every pass: an answer that flips to "wait" must leave the
        // set, or it would hold everyone, itself included, until the deadline.
        const goesFirst = ask.goesFirst();
        if (goesFirst) this.first.add(ask);
        else this.first.delete(ask);
        if (!ask.isWanted() || this.closed || era !== this.era) return false;
        if (goesFirst || this.isNext(place, since)) {
          if (this.grant(ask)) return true;
          // A process still closing frees its slot in seconds, and its close
          // wakes this wait. Reclaiming meanwhile would take a second chat's
          // process for one turn.
          if (!this.deps.isClosing()) {
            const from = goesFirst ? askedAt : this.waitingSince(askedAt);
            const reclaimed = await this.reclaim(ask.key, goesFirst, Date.now() - from);
            if (!ask.isWanted() || this.closed || era !== this.era) return false;
            if (this.grant(ask)) return true;
            // It freed a slot somebody else took: look again, do not sleep.
            if (reclaimed) continue;
          }
        }
        const left = ask.deadline - Date.now();
        if (left <= 0) return false;
        if (!place) {
          place = this.join(ask, since, askedAt);
          // Queued behind somebody: their turn comes first, so look again
          // knowing that, rather than sleep on a check made before it.
          continue;
        }
        if (this.changes === seen) await this.sleep(Math.min(left, SLOT_RECHECK_MS));
      }
    } finally {
      const wasFirst = this.first.delete(ask);
      if (place) this.places.splice(this.places.indexOf(place), 1);
      // The next in line may go now, whether this one got a slot or left.
      if (place || wasFirst) this.wake();
    }
  }

  /**
   * Ask for a chat's program before its turn starts, so everything the turn is
   * launched with is read after the wait and not before it.
   *
   * @param key - The chat, by its resolved key
   * @param holdsProcess - Whether the chat holds a process now, which is its slot
   * @param ceiling - The ceiling in force, read at every try
   * @param ask - Who asks, and what to do when the slot is free
   */
  claim(
    key: string,
    holdsProcess: () => boolean,
    ceiling: () => number,
    ask: TurnSlotAsk
  ): TurnSlotAnswer {
    if (this.closed) return { ready: false, cancel: () => undefined };
    const mayGo = ask.goesFirst || this.isNext(undefined, ask.since);
    // A chat that has its program already never waits for it again.
    const holds = holdsProcess() || this.claims.has(key);
    if (holds || (mayGo && this.book.grant(key, this.deps.occupied(), ceiling())))
      return { ready: true, release: this.hold(key) };
    let ended = false;
    const { era } = this;
    this.count(this.asking, key, 1);
    void this.take({
      key,
      ceiling,
      since: ask.since,
      deadline: ask.until,
      goesFirst: () => ask.goesFirst,
      isWanted: () => !ended && ask.isWanted(),
    })
      .catch((err: unknown) => {
        logger.warn('[SlotLine] a wait for a program failed', {
          session: key,
          error: err instanceof Error ? err.message : String(err),
        });
        return false;
      })
      .then((granted) => {
        this.count(this.asking, key, -1);
        const release = granted ? this.hold(key) : undefined;
        // The line closed under it: it is owed no answer, only its place next time.
        if (!granted && era !== this.era) ended = true;
        // Its caller cancelled, and is owed no answer.
        if (ended) return release?.();
        ended = true;
        ask.onAnswer(release);
      });
    return {
      ready: false,
      cancel: () => {
        if (ended) return;
        ended = true;
        this.wake();
      },
    };
  }

  /**
   * Hold a chat's slot until the returned function is called. The last of a
   * chat's claims to end gives it back.
   */
  private hold(key: string): () => void {
    this.count(this.claims, key, 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      if (this.count(this.claims, key, -1) > 0) return;
      this.book.release(key);
      this.wake();
    };
  }

  /** Add to a chat's count, and forget the chat at zero. */
  private count(counts: Map<string, number>, key: string, by: number): number {
    const left = (counts.get(key) ?? 0) + by;
    if (left > 0) counts.set(key, left);
    else counts.delete(key);
    return left;
  }

  /** Close an idle process, or none: a failed try waits like any other, never loops. */
  private async reclaim(key: string, skipsGrace: boolean, waitedMs: number): Promise<boolean> {
    try {
      return await this.deps.reclaim(key, skipsGrace, waitedMs);
    } catch (err) {
      logger.warn('[SlotLine] could not close an idle program', {
        session: key,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  private grant(ask: SlotAsk): boolean {
    return this.book.grant(ask.key, this.deps.occupied(), ask.ceiling());
  }

  /**
   * When the longest wait in the line began. An older message may join late and
   * go ahead; on its own clock it would hold up a launch near its deadline. A
   * person's ask keeps its own, or it would inherit agent work's long wait.
   */
  private waitingSince(askedAt: number): number {
    return Math.min(askedAt, ...this.places.map((place) => place.askedAt));
  }

  /** Whether nobody goes before this ask: nobody goes first, and no older message waits. */
  private isNext(place: Place | undefined, since: number): boolean {
    if (this.first.size > 0) return false;
    const head = this.places[0];
    if (head === undefined || head === place) return true;
    return place === undefined && head.since > since;
  }

  /** Take a place behind every message sent before this one, or at the same moment. */
  private join(ask: SlotAsk, since: number, askedAt: number): Place {
    const place: Place = { key: ask.key, since, askedAt };
    const behind = this.places.findIndex((other) => other.since > since);
    const at = behind < 0 ? this.places.length : behind;
    this.places.splice(at, 0, place);
    logger.info('[SlotLine] every Claude program is busy; waiting for one', {
      session: ask.key,
      ceiling: ask.ceiling(),
      waitMs: ask.deadline - Date.now(),
      ahead: at,
    });
    try {
      ask.onWaiting?.();
    } catch (err) {
      logger.warn('[SlotLine] a slot-wait observer threw', {
        session: ask.key,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return place;
  }

  /** Resolve on the next thing that might free a slot, or after `ms`. */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.sleepers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      this.sleepers.add(done);
    });
  }
}

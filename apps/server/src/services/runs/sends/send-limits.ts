/**
 * The limits on direct sends and run reads (spec `send-to-an-agent` §10.4),
 * counted for each caller key on the capability, so every door draws from one
 * count (invariant A8). The person has no send limits beyond the turn port's.
 *
 * Counts live in this process: a restart forgets them, which only ever lets a
 * caller send sooner. The cap on runs not yet ended is read from the run
 * record, so it survives a restart.
 *
 * @module services/runs/sends/send-limits
 */
import { SEND_SENTENCES, sendRefusal } from './send-refusals.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Sends one caller may make in a minute. */
const SENDS_PER_MINUTE = 30;
/** Sends one caller may make in a day. */
const SENDS_PER_DAY = 1000;
/** Runs one caller may have not yet ended, across all agents. */
const OPEN_RUNS_PER_CALLER = 50;
/** `runs.get` calls and stream opens one caller may make in a minute. */
const RUN_READS_PER_MINUTE = 120;

/** One fixed window's count. */
interface Window {
  start: number;
  count: number;
}

/** A count over fixed windows of one length, for each caller key. */
class WindowCount {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly lengthMs: number,
    private readonly limit: number
  ) {}

  /** How long until this caller may go again, or 0 when it may now. */
  waitOf(key: string, now: number): number {
    const window = this.windows.get(key);
    if (!window || now - window.start >= this.lengthMs) return 0;
    return window.count >= this.limit ? window.start + this.lengthMs - now : 0;
  }

  /** Count one. */
  take(key: string, now: number): void {
    const window = this.windows.get(key);
    if (!window || now - window.start >= this.lengthMs) {
      this.windows.set(key, { start: now, count: 1 });
      return;
    }
    window.count += 1;
  }
}

/** The limits' options. */
export interface SendLimitsOptions {
  /** Epoch ms now; `Date.now` by default. */
  now?: () => number;
}

/** Each caller's sends and run reads. See the module doc. */
export class SendLimits {
  private readonly now: () => number;
  private readonly minute = new WindowCount(MINUTE_MS, SENDS_PER_MINUTE);
  private readonly day = new WindowCount(DAY_MS, SENDS_PER_DAY);
  private readonly reads = new WindowCount(MINUTE_MS, RUN_READS_PER_MINUTE);

  /**
   * Make the counts.
   *
   * @param opts - The clock, for tests.
   */
  constructor(opts: SendLimitsOptions = {}) {
    this.now = opts.now ?? Date.now;
  }

  /**
   * Count one send for a caller, or refuse it `rate_limited` and count nothing.
   *
   * @param callerKey - The server-set caller key (§6.2).
   * @param openRuns - How many of this caller's runs have not ended yet.
   * @throws {CapabilityToolError} `SEND_RATE_LIMITED` with `retryAfterMs`.
   */
  takeSend(callerKey: string, openRuns: number): void {
    const now = this.now();
    if (openRuns >= OPEN_RUNS_PER_CALLER) {
      throw sendRefusal('SEND_RATE_LIMITED', SEND_SENTENCES.tooManyRuns, MINUTE_MS);
    }
    const wait = Math.max(this.minute.waitOf(callerKey, now), this.day.waitOf(callerKey, now));
    if (wait > 0) throw sendRefusal('SEND_RATE_LIMITED', SEND_SENTENCES.tooMany, wait);
    this.minute.take(callerKey, now);
    this.day.take(callerKey, now);
  }

  /**
   * Count one run read (`runs.get`, a stream open) for a caller, or refuse it.
   *
   * @param callerKey - The server-set caller key (§6.2).
   * @throws {CapabilityToolError} `SEND_RATE_LIMITED` with `retryAfterMs`.
   */
  takeRead(callerKey: string): void {
    const now = this.now();
    const wait = this.reads.waitOf(callerKey, now);
    if (wait > 0) throw sendRefusal('SEND_RATE_LIMITED', SEND_SENTENCES.tooManyReads, wait);
    this.reads.take(callerKey, now);
  }
}

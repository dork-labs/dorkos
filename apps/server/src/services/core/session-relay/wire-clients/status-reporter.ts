/**
 * The computer's report of itself to its home (spec `space-computer-contract`
 * §4.5 and §5.9, step W7, DOR-5288): `computer.status`, sent first on every
 * connection that agreed `computer.status.runs`, then every
 * `COMPUTER_STATUS_INTERVAL_MS`, with one in flight at a time. A report asked
 * for while one is in flight goes once the answer comes, so it is never stale
 * by more than one round.
 *
 * What goes in it comes from a {@link ComputerReportSource}, which startup
 * builds from this computer's own facts. Today only the boot and the runtimes
 * have sources; the other lists stay empty until the steps that build them.
 *
 * @module services/core/session-relay/wire-clients/status-reporter
 */
import {
  COMPUTER_STATUS_INTERVAL_MS,
  type ComputerStatusCall,
  type ComputerStatusRuns,
} from '@dorkos/shared/wire/status';
import { logger } from '../../../../lib/logger.js';

/** What a computer reports, read fresh for each status. */
export interface ComputerReportSource {
  /** A ULID made each time this computer's process starts. */
  bootId(): string;
  /** 32 random bytes, base64url, made with the boot and held only in memory. */
  bootKey(): string;
  /** Everything else the report carries. */
  runs(): Omit<ComputerStatusRuns, 'bootId' | 'bootKey'>;
}

/** A report with nothing in it but what this build has sources for. */
export const EMPTY_REPORT: Omit<ComputerStatusRuns, 'bootId' | 'bootKey' | 'runtimes'> = {
  held: [],
  owed: [],
  owedMore: false,
  chats: [],
  facts: [],
  factsMore: false,
  asks: [],
  outboxFull: false,
};

/** Sends one connection's statuses. */
export class StatusReporter {
  private sending = false;
  private again = false;
  private stopped = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  /**
   * Hold the source and the way to send.
   *
   * @param source - What to report.
   * @param send - Send one status; settles once it is answered or failed.
   */
  constructor(
    private readonly source: ComputerReportSource,
    private readonly send: (call: ComputerStatusCall) => Promise<void>
  ) {}

  /** Report now, and every interval after. */
  start(): void {
    this.report();
    this.timer = setInterval(() => this.report(), COMPUTER_STATUS_INTERVAL_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Report now, or as soon as the report in flight is answered. */
  report(): void {
    if (this.stopped) return;
    if (this.sending) {
      this.again = true;
      return;
    }
    let call: ComputerStatusCall;
    try {
      call = {
        op: 'computer.status',
        runs: {
          bootId: this.source.bootId(),
          bootKey: this.source.bootKey(),
          ...this.source.runs(),
        },
      };
    } catch (error) {
      // A source that throws skips this report; the next interval tries again.
      logger.warn('[SessionRelay] Could not build this computer’s status', {
        error: (error as Error).name,
      });
      return;
    }
    this.sending = true;
    this.again = false;
    void this.send(call).finally(() => {
      this.sending = false;
      if (this.again) this.report();
    });
  }

  /** The connection ended. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

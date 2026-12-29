/**
 * The computer's report of itself to its home (spec `space-computer-contract`
 * §4.5 and §5.9, step W7, DOR-5288): `computer.status`, sent first on every
 * connection that agreed `computer.status.runs`, then every
 * `COMPUTER_STATUS_INTERVAL_MS`, with one in flight at a time. A report asked
 * for while one is in flight goes once the answer comes, so it is never stale
 * by more than one round.
 *
 * What goes in it comes from a {@link ComputerReportSource}, which startup
 * builds from this computer's own facts. Today the boot, the runtimes and the
 * agents' facts (W11) have sources; the other lists stay empty until the steps
 * that build them.
 *
 * @module services/core/session-relay/wire-clients/status-reporter
 */
import {
  COMPUTER_STATUS_INTERVAL_MS,
  type ComputerStatusCall,
  type ComputerStatusLeases,
  type ComputerStatusRefusals,
  type ComputerStatusRuns,
  type RunnerLeaseEnded,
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
  /**
   * The run of refusals from an address this computer took for its home, not
   * yet reported (W6, `computer.status.refusals`), and forgetting it once the
   * home took it.
   */
  refusals?: {
    pending(): ComputerStatusRefusals | null;
    delivered(sent: ComputerStatusRefusals): void;
  };
  /**
   * Be told when a run starts or ends, or an ask opens or closes: the status
   * then goes at once (§5.9). None, only the interval reports.
   *
   * @param listener - Called on each change.
   * @returns Stop listening.
   */
  onChange?(listener: () => void): () => void;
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
  private unwatch: (() => void) | undefined;

  /**
   * Hold the source and the way to send.
   *
   * @param source - What to report.
   * @param send - Send one status; settles once it is answered, `true` when the home took it.
   * @param reportsRefusals - Whether both sides agreed `computer.status.refusals`.
   * @param leases - This computer's runner leases, given only with `runner.lease` agreed (W18).
   */
  constructor(
    private readonly source: ComputerReportSource,
    private readonly send: (call: ComputerStatusCall) => Promise<boolean | void>,
    private readonly reportsRefusals = false,
    private readonly leases?: {
      held(): ComputerStatusLeases;
      readonly stopped: { told(sent: readonly RunnerLeaseEnded[]): void };
    }
  ) {}

  /** Report now, at each change of its runs, and every interval after. */
  start(): void {
    this.report();
    this.unwatch = this.source.onChange?.(() => this.report());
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
      // Only under its own feature: an older home's strict schema refuses the field.
      const refusals = this.reportsRefusals ? (this.source.refusals?.pending() ?? null) : null;
      if (refusals) call.refusals = refusals;
      if (this.leases) call.leases = this.leases.held();
    } catch (error) {
      // A source that throws skips this report; the next interval tries again.
      logger.warn('[SessionRelay] Could not build this computer’s status', {
        error: (error as Error).name,
      });
      return;
    }
    this.sending = true;
    this.again = false;
    const sent = call.refusals;
    const ended = call.leases?.ended;
    void this.send(call)
      .then((taken) => {
        if (taken === true && sent) this.source.refusals?.delivered(sent);
        if (taken === true && ended) this.leases?.stopped.told(ended);
      })
      .finally(() => {
        this.sending = false;
        if (this.again) this.report();
      });
  }

  /** The connection ended. */
  stop(): void {
    this.stopped = true;
    this.unwatch?.();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

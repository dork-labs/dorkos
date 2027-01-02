/**
 * Where the home's channel hands `records.put`, `run.fact` and `asks.raise` (spec
 * `space-computer-contract` §5.7, step W14).
 *
 * The channel serves these calls only for an agent computer the home's own
 * record proved, and passes on that record's id, never anything the computer
 * sent about itself. The writing is the run record's
 * (`services/runs/wire-receipts/`), which startup registers here, so this
 * front door imports no space code. With nothing registered, or a computer
 * with no record, the call fails as one the home could not answer, and the
 * computer keeps the report and sends it again.
 *
 * @module services/core/hub-relay/records-receiver
 */
import type { AskAnswer } from '@dorkos/shared/computer-asks';
import type {
  AsksRaiseCall,
  RecordsPutCall,
  RunFactCall,
  WireReportAnswer,
} from '@dorkos/shared/wire/records';

/** The computer a report came on, as the home's own record names it. */
export interface ReportCaller {
  /** The computer record's id, `dork:host:` and a ULID; `undefined` when the computer has none. */
  hostId: string | undefined;
}

/** What writes a report: the run record's receiver. */
export interface WireReportSink {
  /**
   * Write one report once, or refuse it, or find it is a repeat.
   *
   * @param report - The report, as its frame carried it.
   * @param caller - The proven computer.
   * @throws When it is not taken, so the computer sends it again: soon, for an error whose
   *   `askAgainSoon` is `true` ({@link saysAskAgainSoon}).
   */
  receive(report: RecordsPutCall | RunFactCall, caller: { hostId: string }): void;
}

/**
 * Whether a report was not taken only because its answer is still being looked up.
 *
 * @param error - What the receiver threw.
 */
export function saysAskAgainSoon(error: unknown): boolean {
  return error instanceof Error && (error as { askAgainSoon?: unknown }).askAgainSoon === true;
}

let sink: WireReportSink | undefined;

/**
 * Register the receiver. Startup calls this once.
 *
 * @param next - The run record's receiver, or `undefined` to forget it (tests).
 */
export function setWireReportSink(next: WireReportSink | undefined): void {
  sink = next;
}

/** What answers an ask: the run record's asks, keyed by the computer, its boot and the ask's id. */
export interface WireAskSink {
  /**
   * Raise one ask, or join the one already waiting under the same key.
   *
   * @param call - The ask, as its frame carried it.
   * @param caller - The proven computer and the boot of the connection it came on.
   */
  raise(call: AsksRaiseCall, caller: { hostId: string; bootId: string }): Promise<AskAnswer>;
}

let asks: WireAskSink | undefined;

/**
 * Register the asks. Startup calls this once.
 *
 * @param next - The run record's asks, or `undefined` to forget them (tests).
 */
export function setWireAskSink(next: WireAskSink | undefined): void {
  asks = next;
}

/**
 * Serve one ask: held until it is decided.
 *
 * @param call - The ask.
 * @param caller - The computer it came on, and the boot of its connection.
 * @returns The decision.
 * @throws When nothing is registered, the computer has no record, or its connection named no boot.
 */
export function serveAsk(
  call: AsksRaiseCall,
  caller: ReportCaller & { bootId: string | null }
): Promise<AskAnswer> {
  if (!asks) throw new Error('No asks are registered yet.');
  if (caller.hostId === undefined) throw new Error('An ask came from a computer with no record.');
  if (caller.bootId === null) throw new Error('An ask came before its connection named a boot.');
  return asks.raise(call, { hostId: caller.hostId, bootId: caller.bootId });
}

/**
 * Serve one report call.
 *
 * @param report - The call.
 * @param caller - The computer it came on.
 * @returns The one answer every report gets.
 * @throws When nothing is registered or the computer has no record; the call fails and is sent again.
 */
export function serveReport(
  report: RecordsPutCall | RunFactCall,
  caller: ReportCaller
): WireReportAnswer {
  if (!sink) throw new Error('No receiver for reports is registered yet.');
  if (caller.hostId === undefined) throw new Error('A report came from a computer with no record.');
  sink.receive(report, { hostId: caller.hostId });
  return { ok: true };
}

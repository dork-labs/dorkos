/**
 * Where the home's channel hands `records.put` and `run.fact` (spec
 * `space-computer-contract` §5.7, step W14).
 *
 * The channel serves the two calls only for an agent computer the home's own
 * record proved, and passes on that record's id, never anything the computer
 * sent about itself. The writing is the run record's
 * (`services/runs/wire-receipts/`), which startup registers here, so this
 * front door imports no space code. With nothing registered, or a computer
 * with no record, the call fails as one the home could not answer, and the
 * computer keeps the report and sends it again.
 *
 * @module services/core/hub-relay/records-receiver
 */
import type { RecordsPutCall, RunFactCall, WireReportAnswer } from '@dorkos/shared/wire/records';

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
   */
  receive(report: RecordsPutCall | RunFactCall, caller: { hostId: string }): void;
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

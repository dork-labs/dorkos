// computer-side code parked in record; moves with the stream proxy (PM item 68)
/**
 * Where a runtime's tool call row goes (spec `space-computer-contract` §5.7,
 * step W14): the stream proxy, Claude Code's hooks and Doe all write it
 * through {@link writeToolCallRow} (`record-tool-use.ts`).
 *
 * - **On a Mac** (nothing installed in the slot) it is today's audit row,
 *   written here, unchanged.
 * - **On a computer whose home is another computer**, the computer's entry
 *   (step W20) installs the half in `core/record-producer/tool-call-records.ts`:
 *   the row becomes a `tool_use` record on the chat's live run, or with no
 *   live run a record its home attributes itself (R1). A row that half could
 *   not send (a name its home could not read, no sink yet) is written here as
 *   today, so no call goes unrecorded.
 *
 * @module services/record/audit/tool-call-report
 */
import { recordAudit, type RecordAuditInput } from './audit-trail.js';

/** The tool call a row is about, as its producer holds it. */
export interface ToolCallOf {
  /** The runtime's type. */
  runtime: string;
  /** The chat it ran in. */
  sessionId: string;
  /** The runtime's id for the call; a started helper's own id. */
  toolCallId: string;
  /** The tool's name. */
  name: string;
  /** The tool's input as the runtime reported it; none for a started helper. */
  input?: string;
  /** The helper agent that ran it, when not the session's own agent. */
  helperId?: string;
}

/** What the slot holds: the computer's half, answering whether it sent the row; nothing on a Mac. */
type ToolCallReporter = (call: ToolCallOf, row: RecordAuditInput) => boolean;

let reporter: ToolCallReporter | undefined;

/**
 * Install the computer's half (step W20), or take it back with `undefined`.
 *
 * @param next - `computerToolCalls`'s reporter (`core/record-producer/tool-call-records.ts`).
 * @public Staged for W20 (DOR-5163): the computer's entry installs it.
 */
export function setToolCallReporter(next: ToolCallReporter | undefined): void {
  reporter = next;
}

/** Whether a tool call row has a way to this computer’s home. */
export function toolCallReporterReady(): boolean {
  return reporter !== undefined;
}

/**
 * Write one tool call row: today's audit row, or a record to this computer's
 * home when its half is installed and sent it.
 *
 * @param call - The call the row is about.
 * @param row - Today's audit row for it.
 */
export function writeToolCallRow(call: ToolCallOf, row: RecordAuditInput): void {
  // Not sent (a name its home could not read, or no sink yet), it is kept here instead.
  if (!reporter?.(call, row)) recordAudit(row);
}

/**
 * The computer's half of the tool call slot (spec `space-computer-contract`
 * §5.7, step W14), for its entry to install with `setToolCallReporter`
 * (`record/audit/tool-call-report.ts`, step W20): each row as a `tool_use`
 * record on the chat's live run, its actor the run's own, and its home writes
 * the row in its own words. With no live run (a helper calling after its turn
 * ended) the record names no run, and its home names who acted from its own
 * record (Security's R1 ruling, `runs/records/runless.ts`).
 *
 * An input over {@link REMOTE_TOOL_INPUT_MAX} characters is cut and named whole
 * by its sha256; an error is cut at 2,000. Its home reads the target from the
 * input itself, never from the computer, so for an input cut here it can name a
 * different target than a Mac would. A row it cannot send answers `false`, and
 * the slot writes it on this computer instead.
 *
 * @module services/core/record-producer/tool-call-records
 */
import { createHash } from 'node:crypto';
import { REMOTE_TOOL_INPUT_MAX, type ComputerRecordOf } from '@dorkos/shared/computer-records';
import { recordProducer, runRecordProducer, type NoticeWarn } from './record-producer.js';

/**
 * The tool call a row is about, as the slot hands it over. The same shape as the slot's own
 * `ToolCallOf`, written out here so this computer-side file reads nothing from the space side.
 */
interface ToolCallOf {
  runtime: string;
  sessionId: string;
  toolCallId: string;
  name: string;
  input?: string;
  helperId?: string;
}

/** What this half reads of today's audit row: its action, outcome and error. */
interface ToolCallRow {
  action: string;
  outcome: 'ok' | 'failed' | 'refused';
  error?: string;
}

/** The reporter the slot takes: whether it sent the row. */
type ToolCallReporter = (call: ToolCallOf, row: ToolCallRow) => boolean;

/** The most characters of an error a record carries. */
const ERROR_MAX = 2_000;

/** The phase each audit action records: a finished call names none. */
const PHASE_OF: Record<string, 'still_running' | 'helper_started' | undefined> = {
  'runtime.tool_started': 'still_running',
  'runtime.helper_started': 'helper_started',
};

/** The tool call entry a row becomes, its input and error cut to what a record carries. */
function entryOf(call: ToolCallOf, row: ToolCallRow): ComputerRecordOf<'tool_use'>['entry'] {
  const input = call.input ?? '';
  const inputCut = input.length > REMOTE_TOOL_INPUT_MAX;
  const errorCut = row.error !== undefined && row.error.length > ERROR_MAX;
  const phase = PHASE_OF[row.action];
  return {
    via: 'tool_call',
    runtime: call.runtime,
    toolCallId: call.toolCallId,
    name: call.name,
    input: inputCut ? input.slice(0, REMOTE_TOOL_INPUT_MAX) : input,
    outcome: row.outcome,
    ...(row.error ? { error: row.error.slice(0, ERROR_MAX) } : {}),
    ...(call.helperId ? { helperId: call.helperId } : {}),
    ...(phase ? { phase } : {}),
    ...(inputCut
      ? {
          inputDigest: createHash('sha256').update(input).digest('hex'),
          inputTruncated: true as const,
        }
      : {}),
    ...(errorCut ? { errorTruncated: true as const } : {}),
  };
}

/** Whether a short field fits a record (1 to 200 characters). */
const readable = (text: string): boolean => text.length > 0 && text.length <= 200;

/** The tool calls' producer, declared as this module loads so boot's check sees it (R4). */
const TOOL_CALLS = 'runtime-tool-calls';
recordProducer(TOOL_CALLS, ['tool_use']);

/**
 * The computer's half of the tool call slot.
 *
 * @param warn - Where a record that cannot be sent is said.
 * @param now - The computer's clock.
 * @returns The reporter `setToolCallReporter` takes.
 * @public Staged for W20 (DOR-5163): the computer's entry installs it.
 */
export function computerToolCalls(warn: NoticeWarn, now?: () => number): ToolCallReporter {
  const report = runRecordProducer(TOOL_CALLS, ['tool_use'], warn, now);
  return (call, row) => {
    // A name or id its home could not read would lose the row there: it is kept here instead.
    if (!readable(call.name) || !readable(call.toolCallId)) return false;
    const entry = entryOf(call, row);
    return report(
      call.sessionId,
      ({ runId, actor, at }) => ({
        kind: 'tool_use',
        actor,
        at,
        runId,
        chatId: call.sessionId,
        entry,
      }),
      // No live run (a helper after its turn ended): its home keeps the row and names who it
      // was from its own record (R1). The runtime is all this half can say.
      (at) => ({
        kind: 'tool_use',
        actor: { kind: 'runtime', runtime: call.runtime },
        at,
        chatId: call.sessionId,
        entry,
      })
    );
  };
}

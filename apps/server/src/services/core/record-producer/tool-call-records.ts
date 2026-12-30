/**
 * An agent computer's half of a tool call's record (spec
 * `space-computer-contract` §5.7, step W14), for its entry to fill the turn
 * port's `toolCalls` with (`@dorkos/shared/space-turn-port`, step W20): each
 * call as a `tool_use` record on the chat's live run, its actor the run's own,
 * and its home writes the row in its own words. With no live run (a helper
 * calling after its turn ended) the record names no run, and its home names who
 * acted from its own record (Security's R1 ruling, `runs/records/runless.ts`).
 *
 * An input over {@link REMOTE_TOOL_INPUT_MAX} characters is cut and named whole
 * by its sha256; an error is cut at 2,000. Its home reads the target from the
 * input itself, never from the computer, so for an input cut here it can name a
 * different target than a Mac would. A name or id its home would refuse is sent
 * as its start and its sha256, so the call is still recorded at its home.
 *
 * What DorkOS did to a held turn goes the same way as a `held_turn` record: the
 * event alone, for its home to put in its own words. An approved read is not
 * here: it needs its row written first, and a record sent home is not one yet.
 *
 * @module services/core/record-producer/tool-call-records
 */
import { createHash } from 'node:crypto';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import {
  recordCount,
  REMOTE_TOOL_INPUT_MAX,
  type ComputerRecordOf,
} from '@dorkos/shared/computer-records';
import type { ToolCallReport, ToolCallReporter } from '@dorkos/shared/space-turn-port';
import { recordProducer, runRecordProducer, type NoticeWarn } from './record-producer.js';

/** The most characters of an error a record carries. */
const ERROR_MAX = 2_000;

/** The most characters of an id a record carries. */
const ID_MAX = 200;

/** How much of a longer id is kept beside its sha256. */
const ID_KEPT = 120;

/** A tool name every home writes (`runs/records/audit.ts`): plain, at most 128 characters. */
const PLAIN_NAME = /^[A-Za-z0-9_.:-]{1,128}$/u;

/** How much of any other name is kept, and how much of its sha256: the audit sweep hides more. */
const NAME_KEPT = 90;
const NAME_DIGEST = 24;

/** Named by its home from the run, so what this computer calls it is never sent. */
const NAMED_AT_HOME: AuditActor = Object.freeze({
  accountId: 'named-at-home',
  kind: 'agent',
  name: 'Named at its home',
});

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** An id as a record can carry it: whole, or its start and its sha256. */
function shortId(id: string): string {
  if (id === '') return 'unnamed';
  return id.length <= ID_MAX ? id : `${id.slice(0, ID_KEPT)}… sha256:${sha256(id)}`;
}

/**
 * A tool's name as its home writes it: whole when plain, else its start with every other character
 * a dash (never `_`, which could spell a DorkOS tool's prefix) and part of its sha256.
 */
function plainName(name: string): string {
  if (name === '') return 'unnamed';
  if (PLAIN_NAME.test(name)) return name;
  const start = name.slice(0, NAME_KEPT).replace(/[^A-Za-z0-9_.:-]/gu, '-');
  return `${start}...sha256:${sha256(name).slice(0, NAME_DIGEST)}`;
}

/** A `tool_use` record's entry for a runtime's own tool call. */
type ToolCallEntry = Extract<ComputerRecordOf<'tool_use'>['entry'], { via: 'tool_call' }>;

/** The tool call entry a report becomes, its input and error cut to what a record carries. */
function entryOf(call: ToolCallReport): ToolCallEntry {
  const inputCut = call.input.length > REMOTE_TOOL_INPUT_MAX;
  const errorCut = call.error !== undefined && call.error.length > ERROR_MAX;
  return {
    via: 'tool_call',
    runtime: call.runtime,
    toolCallId: shortId(call.toolCallId),
    name: plainName(call.name),
    input: inputCut ? call.input.slice(0, REMOTE_TOOL_INPUT_MAX) : call.input,
    outcome: call.outcome,
    ...(call.error ? { error: call.error.slice(0, ERROR_MAX) } : {}),
    ...(call.helperId ? { helperId: shortId(call.helperId) } : {}),
    ...(call.phase ? { phase: call.phase } : {}),
    ...(inputCut ? { inputDigest: sha256(call.input), inputTruncated: true as const } : {}),
    ...(errorCut ? { errorTruncated: true as const } : {}),
  };
}

/** The tool calls' producer, declared as this module loads so boot's check sees it (R4). */
const TOOL_CALLS = 'runtime-tool-calls';
recordProducer(TOOL_CALLS, ['tool_use', 'held_turn']);

/**
 * The tool call answers an agent computer gives, each call sent home as a record.
 *
 * @param warn - Where a record that cannot be sent is said.
 * @param now - The computer's clock.
 * @returns What the entry fills the port's `toolCalls` with.
 */
export function computerToolCalls(
  warn: NoticeWarn,
  now?: () => number
): Omit<ToolCallReporter, 'recordApprovedRead'> {
  const report = runRecordProducer(TOOL_CALLS, ['tool_use', 'held_turn'], warn, now, {
    unreadable: 'runless',
  });
  return {
    actorOf: () => NAMED_AT_HOME,
    // Its home reads the target, so the input is what this computer remembers.
    targetOf: () => undefined,
    record: (call) => {
      const entry = entryOf(call);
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
        }),
        entry.name
      );
    },
    recordTurnEvent: ({ sessionId, held }) =>
      report(
        sessionId,
        ({ runId, actor, at }) => ({
          kind: 'held_turn',
          actor,
          at,
          runId,
          chatId: sessionId,
          event:
            held.kind === 'launched'
              ? { ...held, folders: recordCount(held.folders) }
              : { ...held },
        }),
        undefined,
        `turn ${held.kind}`
      ),
  };
}

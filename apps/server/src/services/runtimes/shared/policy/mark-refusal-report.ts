/**
 * A tool call a computer-side gate refused because the turn is marked, or could
 * not be, as a `mark_refused` record on the chat's run, or with none live on the one that
 * ended last, since work it left running still calls tools (spec
 * `computer-side-starts-alone` §5.5, C23b part 3): the space side writes the
 * `turn.mark_refused` row, naming the run's own agent.
 *
 * The gate's answer never waits on it. A refusal in a chat with no known run is
 * written directly, through the writer startup hands in ({@link setRunlessRefusalWriter}).
 *
 * @module services/runtimes/shared/policy/mark-refusal-report
 */
import { createHash } from 'node:crypto';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { logger } from '../../../../lib/logger.js';
import {
  recordProducer,
  runRecordProducer,
} from '../../../core/record-producer/record-producer.js';

/** The producer, declared as this module loads so boot's check sees it (R4). */
const MARK_REFUSALS = 'mark-refusals';
recordProducer(MARK_REFUSALS, ['mark_refused']);

const report = runRecordProducer(
  MARK_REFUSALS,
  ['mark_refused'],
  (line, data) => logger.warn(line, data),
  undefined,
  { ended: 'stored' }
);

type Gate = ComputerRecordOf<'mark_refused'>['gate'];

/** Writes the row of a refusal with no known run; none until startup hands it in. */
let writeRunless: ((chatId: string, toolRef: string, gate: Gate) => void) | undefined;

/**
 * Hand in the writer of a refusal in a chat with no known run; `undefined` takes it back.
 *
 * @param next - Writes one row, by the chat, the tool's id and the gate.
 */
export function setRunlessRefusalWriter(next: typeof writeRunless): void {
  writeRunless = next;
}

/** Whether a refusal with no known run has a writer. */
export function runlessRefusalWriterReady(): boolean {
  return writeRunless !== undefined;
}

/** A tool's name when it is an id, else its digest: a name can come from anyone's MCP server. */
function toolRefOf(toolName: string): string {
  return /^[A-Za-z0-9._:-]{1,160}$/u.test(toolName)
    ? toolName
    : `sha256:${createHash('sha256').update(toolName).digest('hex').slice(0, 32)}`;
}

/**
 * Report one refusal a mark caused. Never throws.
 *
 * @param chatId - The chat whose turn the call was refused in, by any id it answers to.
 * @param toolName - The tool refused, by name; never its input.
 * @param gate - The gate that refused it.
 */
export function reportMarkRefused(chatId: string, toolName: string, gate: Gate): void {
  const toolRef = toolRefOf(toolName);
  let run = false;
  report(chatId, ({ runId, actor, at }) => {
    run = true;
    return { kind: 'mark_refused', actor, at, runId, chatId, gate, toolRef };
  });
  if (run) return;
  try {
    writeRunless?.(chatId, toolRef, gate);
  } catch (error) {
    logger.warn('[mark-refusals] a refusal could not be recorded', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * A tool call a computer-side gate refused because the turn is marked, as a
 * `mark_refused` record on the chat's run, or with none live on the one that
 * ended last, since work it left running still calls tools (spec
 * `computer-side-starts-alone` §5.5, C23b part 3): the space side writes the
 * `turn.mark_refused` row, naming the run's own agent.
 *
 * The gate's answer never waits on it. Only a chat whose record knows no run
 * sends nothing, and that is logged once per chat.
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
export function reportMarkRefused(
  chatId: string,
  toolName: string,
  gate: ComputerRecordOf<'mark_refused'>['gate']
): void {
  report(chatId, ({ runId, actor, at }) => ({
    kind: 'mark_refused',
    actor,
    at,
    runId,
    chatId,
    gate,
    toolRef: toolRefOf(toolName),
  }));
}

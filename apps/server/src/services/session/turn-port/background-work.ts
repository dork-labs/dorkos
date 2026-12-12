/**
 * The first record producer: background work a run's turn started (spec
 * `computer-side-starts-alone` §5.1 condition 1 and §5.5, step C10-3b).
 *
 * Every runtime that starts a background task (Claude Code, Codex, OpenCode,
 * Doe, the test runtime) says so with a `background_task_started` event. Each
 * one on a run's turn becomes a `background_work_registered` record, with the
 * runtime as the actor and its own `taskId` as the item's id. The record is a
 * claim: the run record checks it against the run and registers it once, only
 * while the run is live, or not at all. An id the record's schema cannot hold
 * (too long, or with characters outside its set) is sent as it is and
 * refused there, so it registers nothing.
 *
 * @module services/session/turn-port/background-work
 */
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import type { StreamEvent } from '@dorkos/shared/types';
import { logger } from '../../../lib/logger.js';
import { recordProducer } from '../../core/record-producer/record-producer.js';

/** The record label's most characters. */
const LABEL_MAX = 500;

const report = recordProducer('background-work', ['background_work_registered']);

/** A string field of the event's data, when it is one and not empty. */
function text(data: Record<string, unknown>, key: string): string | undefined {
  const value = data[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Report a run's background work as it starts. Any other event is ignored.
 *
 * @param runId - The run whose turn emitted the event.
 * @param runtime - The runtime running the turn.
 * @param event - One event of the turn.
 * @param now - The computer's clock.
 */
export function reportBackgroundWork(
  runId: string,
  runtime: string,
  event: StreamEvent,
  now: () => number = Date.now
): void {
  if (event.type !== 'background_task_started') return;
  const data = (event.data ?? {}) as Record<string, unknown>;
  const taskId = text(data, 'taskId');
  if (taskId === undefined) return;
  const workKind = data.taskType === 'agent' || data.taskType === 'bash' ? data.taskType : 'other';
  const label =
    text(data, 'description') ??
    text(data, 'command') ??
    text(data, 'runtimeTaskType') ??
    'a background task';
  const startedAt = typeof data.startedAt === 'number' ? Math.trunc(data.startedAt) : now();
  const subagentSessionId = text(data, 'subagentSessionId');
  const toolUseId = text(data, 'toolUseId');
  const record: ComputerRecord = {
    kind: 'background_work_registered',
    actor: { kind: 'runtime', runtime },
    at: now(),
    runId,
    backgroundWorkId: taskId,
    workKind,
    label: label.slice(0, LABEL_MAX),
    startedAt,
    ...(subagentSessionId !== undefined ? { subagentSessionId } : {}),
    ...(toolUseId !== undefined ? { toolUseId } : {}),
  };
  // Recording is never worth a turn: a writer that throws is logged, never raised.
  try {
    report(record);
  } catch (error) {
    logger.warn('[turn-port] background work could not be recorded', {
      producer: 'background-work',
      kind: record.kind,
      runId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * What a canvas document's read and write capabilities share: a refusal answered with its hand
 * route's status, code and sentence, the document id a document event route accepts, and the
 * metric one ingest, channel or receipt answer leaves.
 *
 * @module services/canvas/doc-channel/doors/doc-door
 */
import { logger } from '../../../../lib/logger.js';
import type { DocChannelMetrics } from '../../../telemetry/doc-channel-metrics.js';
import { refusalClass, type DocRefusal } from './doc-refusals.js';
import { docToolError } from './doc-read-refusals.js';

/**
 * A refusal with the status and code the channel's own errors carry.
 *
 * @param code - The channel's own refusal code.
 * @param status - The HTTP status it answers with.
 */
export function refusal(code: string, status: number): Error {
  return Object.assign(new Error(), { code, status });
}

/**
 * Run one document call, answering its refusal as its hand route did.
 *
 * @param translate - The hand route's refusal words.
 * @param run - The call.
 * @param refused - What else a refusal does before it is answered (a metric, a log line).
 */
export async function answer<T>(
  translate: (error: unknown) => DocRefusal,
  run: () => Promise<T>,
  refused?: (refusal: DocRefusal, error: unknown) => void
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const words = translate(error);
    refused?.(words, error);
    throw docToolError(words);
  }
}

/**
 * The id a document event route accepts, or its `400`.
 *
 * @param id - The path's document id.
 */
export function documentIdOf(id: unknown): string {
  if (typeof id !== 'string' || id.length === 0 || id.length > 200)
    throw refusal('INVALID_DOC_QUERY', 400);
  return id;
}

/** The metrics a document door counts in, once the channel is up. */
type HttpMetrics = Pick<DocChannelMetrics, 'recordHttpResult'> | undefined;

/** Which document event answer is counted. */
type CountedOperation = Parameters<DocChannelMetrics['recordHttpResult']>[0];

/**
 * Count one answer, as the hand route counted it once sent.
 *
 * @param metrics - The document metrics, when the channel is up.
 * @param operation - What was asked.
 * @param outcome - How it ended.
 */
export function count(
  metrics: HttpMetrics,
  operation: CountedOperation,
  outcome: Parameters<DocChannelMetrics['recordHttpResult']>[1]
): void {
  try {
    metrics?.recordHttpResult(operation, outcome);
  } catch {
    /* A completed answer cannot be changed or retried by observability. */
  }
}

/**
 * The metric and log line a document event refusal leaves, as the hand routes left them.
 *
 * @param metrics - The document metrics, read when the call is refused.
 * @param operation - What was asked.
 */
export function countRefusal(
  metrics: () => HttpMetrics,
  operation: CountedOperation
): (words: DocRefusal, error: unknown) => void {
  return (words, error) => {
    count(metrics(), operation, { kind: 'refused', reason: refusalClass(words.status) });
    if (words.status === 500) logger.error('[canvas-doc-events] request failed', error);
  };
}

/**
 * What report-back reads of a spin-off chat as a turn ends or a waiting report looks again:
 * whether more may still come, and whether its parent stopped it itself. Split from
 * `chat-report-back.ts`, which decides what goes.
 *
 * @module services/conversations/chat-messages/report-back/report-chat-state
 */
import type { SessionStatus } from '@dorkos/shared/session-stream';
import type { ChatReportBackDeps } from '../chat-report-back.js';

/** A stop the parent made within this long of a turn ending is the parent's own, not news. */
const OWN_STOP_WINDOW_MS = 60_000;

/**
 * Whether the chat still holds a helper or background work.
 *
 * @param deps - Report-back's sources.
 * @param sessionId - The chat.
 * @param status - Its status, as last read.
 */
export async function isHolding(
  deps: Pick<ChatReportBackDeps, 'holdsBackgroundWork'>,
  sessionId: string,
  status: SessionStatus | null
): Promise<boolean> {
  if ((status?.runningSubagentCount ?? 0) > 0) return true;
  return deps.holdsBackgroundWork(sessionId).catch(() => false);
}

/**
 * Whether more may still come on this chat: a turn open, or work held.
 *
 * @param deps - Report-back's sources.
 * @param sessionId - The chat.
 */
export async function isBusy(
  deps: Pick<ChatReportBackDeps, 'holdsBackgroundWork' | 'statusOf'>,
  sessionId: string
): Promise<boolean> {
  const status = deps.statusOf(sessionId);
  if (status?.lifecycle === 'streaming' || status?.lifecycle === 'blocked') return true;
  return isHolding(deps, sessionId, status);
}

/**
 * Whether the parent itself stopped this chat just now: with `chat_stop`, or by sending it a
 * message with `delivery: 'interrupt'`.
 *
 * @param deps - Report-back's sources.
 * @param now - Epoch ms.
 * @param sessionId - The chat.
 * @param parentSessionId - Its parent.
 */
export function stoppedByParent(
  deps: Pick<ChatReportBackDeps, 'store'>,
  now: number,
  sessionId: string,
  parentSessionId: string
): boolean {
  const recent = (iso: string) => now - Date.parse(iso) < OWN_STOP_WINDOW_MS;
  const stop = deps.store.listStopsOf(sessionId).at(-1);
  if (stop && stop.fromSessionId === parentSessionId && recent(stop.createdAt)) return true;
  const interrupt = deps.store.latestInterruptFrom(parentSessionId, sessionId);
  return interrupt !== undefined && recent(interrupt.createdAt);
}

/**
 * When a cold snapshot shows this window's own send already answered: the
 * optimistic bubble and the trigger latch (`triggerPending`) both end there.
 *
 * Kept out of `session-stream-store.ts`, which stays under the size rule.
 *
 * @module entities/session/model/stream/trigger-latch
 */
import type { HistoryMessage } from '@dorkos/shared/types';
import type { SessionStatus } from '@dorkos/shared/session-stream';

/** The slice of a session's projection a send's latch lives in. */
export interface TriggerLatchState {
  messages: HistoryMessage[];
  status: SessionStatus | null;
  optimisticUserMessage: { id: string; content: string } | null;
  triggerPending: boolean;
  /** Cursor of the last snapshot applied, or `null` before the first. */
  streamReadyCursor: number | null;
}

/** Whether `messages` already holds `content` as its newest user message. */
function historyHolds(messages: HistoryMessage[], content: string): boolean {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  return lastUser !== undefined && lastUser.content === content;
}

/**
 * Settle this window's send against history it just took from a snapshot.
 *
 * History that already ends with the optimistic message means the server
 * wrote the send before this (re)connect, so the bubble goes (it would render
 * twice). When the snapshot also shows the chat settled, the turn that send
 * started has run and ended, and the latch goes too: no `turn_start` or
 * `turn_end` is coming to clear it. The common case is a fast first turn that
 * the server renamed: the canonical stream opens after the turn ended, and
 * without this the chat read "Working…" until the latch's watchdog (DOR-5085).
 *
 * Content-compare is best-effort: a send the server reshaped won't match and
 * settles at the watchdog or the next turn event, as before.
 *
 * @param session - The session's projection, already hydrated from the snapshot.
 */
export function settleSendAgainstHistory(session: TriggerLatchState): void {
  const optimistic = session.optimisticUserMessage;
  if (!optimistic || !historyHolds(session.messages, optimistic.content)) return;
  session.optimisticUserMessage = null;
  if (session.status?.lifecycle !== 'streaming') session.triggerPending = false;
}

/**
 * A rename (draft id to canonical id) whose send the target has already
 * answered: the target took a snapshot whose history ends with the send and
 * whose chat is settled. Then the bubble and the latch end on `source` instead
 * of moving across, since nothing on the target's stream would ever clear them.
 *
 * @param target - The canonical id's projection.
 * @param source - The retired id's projection; cleared when this returns true.
 * @returns Whether the send was answered and dropped.
 */
export function dropSendAnsweredOn(target: TriggerLatchState, source: TriggerLatchState): boolean {
  const moving = source.optimisticUserMessage;
  if (!moving || target.streamReadyCursor === null) return false;
  if (target.status?.lifecycle === 'streaming') return false;
  if (!historyHolds(target.messages, moving.content)) return false;
  source.optimisticUserMessage = null;
  source.triggerPending = false;
  return true;
}

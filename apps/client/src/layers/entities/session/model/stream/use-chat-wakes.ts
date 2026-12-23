/**
 * A chat's watches as the app shows them (spec `one-wake-and-watchers` §8.2):
 * what it waits on, the wakes it has had no turn for yet, and the watches that
 * ended with a line to show. Read from the session stream store, where every
 * `wakes_update` and snapshot puts them whole.
 *
 * A wake waits while it has no run yet, or while its run is `queued`. The
 * chat's runs come from the run record (`run_update`), so a wake whose turn
 * started stops counting at once, before the next `wakes_update`.
 *
 * @module entities/session/model/stream/use-chat-wakes
 */
import { useCallback, useMemo } from 'react';
import type { ChatRun, WaitReason } from '@dorkos/shared/run-schemas';
import type { ChatWakes, ChatWatch, EndedWatch, PendingWake } from '@dorkos/shared/wake-schemas';
import { useSessionStreamStore } from './session-stream-store';

/** A wake with no turn yet, with what its run says while it waits. */
interface WaitingWake extends PendingWake {
  /** The queue row holding its words, when it waits in line. */
  queueMessageId: string | null;
  /** Why its run waits, when the record says. */
  waitReason: WaitReason | null;
}

/** A chat's watches, as the app shows them. */
interface ChatWakesView {
  /** What the chat waits on now, soonest deadline first. */
  watching: ChatWatch[];
  /** Wakes the chat has had no turn for yet, oldest first. */
  waiting: WaitingWake[];
  /** Watches that ended with a line to show, oldest first. */
  ended: EndedWatch[];
}

/** Stable empties, so an unknown session returns the same value every render. */
const NO_RUNS: ChatRun[] = [];
const NO_WAKES: ChatWakes = { watching: [], pending: [], ended: [] };

/**
 * Join a chat's pending wakes with its runs: a wake waits while it has no run,
 * or while its run is `queued`.
 *
 * @param wakes - The chat's watches.
 * @param runs - The chat's runs.
 */
function chatWakesView(wakes: ChatWakes, runs: readonly ChatRun[]): ChatWakesView {
  const byId = new Map(runs.map((run) => [run.id, run]));
  const waiting = wakes.pending.flatMap((wake): WaitingWake[] => {
    if (wake.runId === null) return [{ ...wake, queueMessageId: null, waitReason: null }];
    const run = byId.get(wake.runId);
    if (!run || run.status !== 'queued') return [];
    // A run whose words are a queue row waits behind the chat's turn, even when
    // admission named no reason: its words skip the busy check (step 5 §3.5).
    const waitReason = run.waitReason ?? (run.queueMessageId !== null ? 'chat_busy' : null);
    return [{ ...wake, queueMessageId: run.queueMessageId, waitReason }];
  });
  return { watching: wakes.watching, waiting, ended: wakes.ended };
}

/**
 * A chat's watches, as the app shows them.
 *
 * @param sessionId - The chat.
 */
export function useChatWakes(sessionId: string): ChatWakesView {
  const wakes = useSessionStreamStore(
    useCallback((s) => s.sessions[sessionId]?.wakes ?? NO_WAKES, [sessionId])
  );
  const runs = useSessionStreamStore(
    useCallback((s) => s.sessions[sessionId]?.runs ?? NO_RUNS, [sessionId])
  );
  return useMemo(() => chatWakesView(wakes, runs), [wakes, runs]);
}

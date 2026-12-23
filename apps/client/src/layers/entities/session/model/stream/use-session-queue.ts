/**
 * Granular selectors over a chat's queue, its receipts and its messaging
 * nudge, read from the session stream store.
 *
 * Kept out of `session-stream-store.ts`, which stays under the size rule.
 *
 * @module entities/session/model/stream/use-session-queue
 */
import { useCallback } from 'react';
import type { MessageDeliveryOutcome, QueuedMessage } from '@dorkos/shared/schemas';
import { useSessionStreamStore } from './session-stream-store';

/** Stable empty queue so unknown sessions return a referentially-stable value. */
const EMPTY_QUEUE: QueuedMessage[] = [];

/** Stable empty receipt map, for the same reason as {@link EMPTY_QUEUE}. */
const EMPTY_QUEUE_OUTCOMES: Record<string, MessageDeliveryOutcome> = {};

/** Granular selector: the messages waiting behind this session's running turn. */
export function useSessionQueue(sessionId: string): QueuedMessage[] {
  return useSessionStreamStore(
    useCallback((s) => s.sessions[sessionId]?.queuedMessages ?? EMPTY_QUEUE, [sessionId])
  );
}

/**
 * Granular selector: a counter that moves whenever this chat's messaging with
 * other chats changes (spec `spin-off-chats` §6).
 */
export function useChatActivityVersion(sessionId: string): number {
  return useSessionStreamStore(
    useCallback((s) => s.sessions[sessionId]?.chatActivityVersion ?? 0, [sessionId])
  );
}

/** Granular selector: the delivery receipts of this session's waiting messages. */
export function useSessionQueueOutcomes(sessionId: string): Record<string, MessageDeliveryOutcome> {
  return useSessionStreamStore(
    useCallback((s) => s.sessions[sessionId]?.queueOutcomes ?? EMPTY_QUEUE_OUTCOMES, [sessionId])
  );
}

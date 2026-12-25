/**
 * Granular selectors over a chat's runs and restored drafts (spec
 * `turns-survive-restarts` §4.6), read from the session stream store.
 *
 * @module entities/session/model/stream/use-chat-runs
 */
import { useCallback } from 'react';
import type { ChatRun, RunNotice } from '@dorkos/shared/run-schemas';
import type { QueuedMessage } from '@dorkos/shared/schemas';
import { useSessionStreamStore } from './session-stream-store';
import { noticedRunOf, runNoticeOf, runsOnAnotherComputer } from './chat-runs';

/** Stable empty lists, so an unknown session returns the same value every render. */
const NO_RUNS: ChatRun[] = [];
const NO_DRAFTS: QueuedMessage[] = [];

/**
 * The line a person sees about the chat's last run (§7.4), or `null`.
 *
 * @param sessionId - The chat.
 */
export function useSessionRunNotice(sessionId: string): RunNotice | null {
  return useSessionStreamStore(
    useCallback((s) => runNoticeOf(s.sessions[sessionId]?.runs ?? NO_RUNS), [sessionId])
  );
}

/**
 * The name the home gave the other computer the noticed run ran on, for its
 * line, or `undefined` for a run on this computer.
 *
 * @param sessionId - The chat.
 */
export function useSessionRunNoticeComputer(sessionId: string): string | undefined {
  return useSessionStreamStore(
    useCallback(
      (s) => noticedRunOf(s.sessions[sessionId]?.runs ?? NO_RUNS)?.computerName,
      [sessionId]
    )
  );
}

/**
 * Whether the chat's live run is on another computer, whose asks take a
 * one-time answer only.
 *
 * @param sessionId - The chat.
 */
export function useSessionRunsElsewhere(sessionId: string): boolean {
  return useSessionStreamStore(
    useCallback((s) => runsOnAnotherComputer(s.sessions[sessionId]?.runs ?? NO_RUNS), [sessionId])
  );
}

/**
 * The chat's restored drafts (§7.3): words a turn started with that came back
 * after a restart. Every window shows them until one is sent or discarded.
 *
 * @param sessionId - The chat.
 */
export function useSessionRestoredDrafts(sessionId: string): QueuedMessage[] {
  return useSessionStreamStore(
    useCallback((s) => s.sessions[sessionId]?.restoredDrafts ?? NO_DRAFTS, [sessionId])
  );
}

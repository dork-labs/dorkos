/**
 * The HTTP half of "your activity first" (spec `your-activity-first` D3, D4,
 * D6): recording that you opened or wrote in a chat, and keeping every chat
 * you touched in `GET /api/sessions/recent`.
 *
 * All three routes that touch `session_touches` go through here, so they ask
 * one question — {@link isPersonAtTheApp} — and save under the same id. They
 * live here rather than in `routes/sessions.ts` to keep that file under the
 * size rule, mirroring `session-queue-handler.ts`. The open itself is
 * `POST /:id/opened`, `sessions.mark_opened` on the capability mount
 * (`services/core/runtime-doors/chat-writes/chat-opened-capability.ts`, DOR-4978).
 *
 * @module routes/session-touch-handler
 */
import type { Problem } from '@dorkos/shared/problem';
import type { RequestFacts } from '../http/request-facts.js';
import { isPersonAtTheApp } from '../lib/caller-authority.js';
import { logger } from '../lib/logger.js';
import { errorReply, logRequestError } from '../middleware/error-handler.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import {
  getSessionTouchStore,
  laterIso,
} from '../services/conversations/chat-origin/session-touch-store.js';
import type { ResolveTouches } from '../services/session/origin/touched-by-you-overlay.js';

/**
 * Record that you opened a chat: its page is showing it (D3). The door,
 * `sessions.mark_opened`, asks this only for a person at the app (D4).
 *
 * Saved under the chat's current id, exactly as `GET /:id` reads it: a link or
 * a tab can still hold an id the runtime has since retired, and a row under
 * that id is one no session list would ever match.
 *
 * What goes wrong is logged and answered as the `/api` chain does for any
 * request (`middleware/error-handler.ts`).
 *
 * @param sessionId - The chat, an id that parsed.
 * @returns The problem to answer with when it failed.
 */
export async function recordOpened(sessionId: string): Promise<Problem | undefined> {
  try {
    const runtime = await runtimeRegistry.resolveForSession(sessionId);
    const currentId = runtime.getInternalSessionId(sessionId) ?? sessionId;
    getSessionTouchStore()?.recordOpened(currentId, new Date().toISOString());
    return undefined;
  } catch (thrown) {
    const err = thrown instanceof Error ? thrown : new Error('', { cause: thrown });
    logRequestError(err, 'POST', `/api/sessions/${sessionId}/opened`);
    return errorReply(err).body;
  }
}

/**
 * Record that you wrote in a chat, after `POST /:id/messages` accepted the
 * message (D4). Never on a refusal, and never for an agent or a script.
 *
 * It runs after the dispatch, so a store failure is logged and swallowed: the
 * message is already on its way, the 202 must still say so, and the cost is
 * only where the chat sorts.
 *
 * @param facts - The messages request's facts, for the caller's identity.
 * @param chatId - The chat's canonical id, as the dispatcher answered it.
 */
export function recordWroteIfPerson(facts: RequestFacts, chatId: string): void {
  if (!isPersonAtTheApp(facts)) return;
  try {
    getSessionTouchStore()?.recordWrote(chatId, new Date().toISOString());
  } catch (err) {
    logger.warn('[sessions] could not record that you wrote in a session', {
      sessionId: chatId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * The `/recent` keeper for `touchedSince` (D6): the ids of merged sessions
 * you touched at or after that time, read from `session_touches` in one batch.
 * Compared by instant, because the caller's time may carry an offset.
 *
 * @param touchedSince - ISO-8601 time from the query.
 * @param resolveTouches - The batched lookup; absent means nothing is kept.
 * @param until - Keep only touches at or before this time: what page one kept.
 */
export function touchedSinceKeeper(
  touchedSince: string,
  resolveTouches: ResolveTouches | undefined,
  until?: string
): (merged: readonly { id: string }[]) => ReadonlySet<string> {
  const since = Date.parse(touchedSince);
  const last = until === undefined ? Infinity : Date.parse(until);
  return (merged) => {
    const kept = new Set<string>();
    if (!resolveTouches || merged.length === 0) return kept;
    for (const [id, touch] of resolveTouches(merged.map((s) => s.id))) {
      const touchedAt = laterIso(touch.openedAt, touch.wroteAt);
      const at = touchedAt ? Date.parse(touchedAt) : NaN;
      if (at >= since && at <= last) kept.add(id);
    }
    return kept;
  };
}

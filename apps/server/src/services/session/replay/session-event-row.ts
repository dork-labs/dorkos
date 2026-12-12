/**
 * Reading one stored `session_events` row back as the event it holds.
 *
 * @module services/session/replay/session-event-row
 */
import type { SessionEventRow } from '@dorkos/db';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import { logger } from '../../../lib/logger.js';

/**
 * Narrow a stored row's parsed payload to a {@link SessionEvent}, or null.
 *
 * @param row - The stored row.
 */
export function parsePayload(row: SessionEventRow): SessionEvent | null {
  try {
    const parsed = JSON.parse(row.payload) as unknown;
    // Defensive shape check: we authored the JSON, but a poisoned row must
    // degrade one session's tail, not throw the whole read.
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      typeof (parsed as { type?: unknown }).type === 'string' &&
      typeof (parsed as { seq?: unknown }).seq === 'number'
    ) {
      return parsed as SessionEvent;
    }
  } catch {
    // fall through to the warn below
  }
  logger.warn('[SessionEventStore] skipping unparseable session_events row', {
    sessionId: row.sessionId,
    seq: row.seq,
  });
  return null;
}

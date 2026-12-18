/**
 * What happened, as the client reads it: the activity feed, the audit record
 * (spec `audit-trail` PR4) and what a chat sent other chats. Split out of
 * `transport.ts`, which `Transport` extends.
 *
 * @module shared/transport-activity
 */
import type { ChatActivityResponse } from './chat-messages.js';
import type { ListActivityQuery, ListActivityResponse } from './activity-schemas.js';
import type { AuditQuery, AuditQueryResult, AuditTimelineQuery } from './audit-schemas.js';
import type { TurnUsageReadQuery, TurnUsageReport } from './run-fact-usage.js';

/** Reading what happened: the activity feed, the audit record and chat activity. */
export interface ActivityTransport {
  /** List activity events with optional filters and cursor-based pagination. */
  listActivityEvents(query?: Partial<ListActivityQuery>): Promise<ListActivityResponse>;

  /**
   * List audit events the caller may see, newest first, a page at a time:
   * pass the previous page's `nextCursor` as `cursor`.
   */
  listAuditEvents(query?: Partial<AuditQuery>): Promise<AuditQueryResult>;

  /**
   * Everything one account did, had done to it, or had done on its behalf,
   * newest first. For an agent, `accountId` is the agent's id.
   *
   * @param accountId - The account whose timeline to read.
   * @param query - Optional filters and the `cursor` of the page before.
   */
  getAccountTimeline(
    accountId: string,
    query?: Partial<Omit<AuditTimelineQuery, 'accountId'>>
  ): Promise<AuditQueryResult>;

  /**
   * What a chat sent other chats, and the times another chat stopped it (spec
   * `spin-off-chats` §6): the Sent cards and the "Stopped by" lines. Re-read
   * whenever the chat's stream carries a `chat_activity` event.
   *
   * @param sessionId - The chat.
   */
  getChatActivity(sessionId: string): Promise<ChatActivityResponse>;

  /**
   * What agent turns on this computer used, grouped, over a window, biggest
   * cost first. Read from the local turn usage ledger; nothing leaves the
   * computer.
   *
   * @param query - The grouping, the window and any filter.
   */
  getTurnUsage(query: TurnUsageReadQuery): Promise<TurnUsageReport>;

  /**
   * Delete the whole local turn usage history (DOR-5729). It can't be undone;
   * the chats themselves stay.
   *
   * @returns How many turns' usage went.
   */
  clearTurnUsage(): Promise<{ removed: number }>;
}

import { setTimeout as delay } from 'node:timers/promises';
import log from 'electron-log';
import type { InteractionPendingEvent } from '@dorkos/shared/interaction-events';
import type { GetServerPort } from '../event-stream';
import { serverOrigin } from '../../shared/server-address';
import { serverCookieHeader } from '../sign-in/server-cookies';
import { readPendingAsk } from './frames';

/**
 * What is still waiting on a person, asked of the server directly.
 *
 * The event stream sends changes and has no snapshot, so whatever ended while
 * the app was closed, or while the stream was down, is never announced again.
 * These reads are how a notification left in Notification Center learns that
 * its request is already over.
 *
 * Every read answers `null` when it could not be made, and `null` always means
 * "leave the notification alone": a refused or failed read is not an empty list.
 *
 * @module main/notifications/waiting
 */

/** The largest page these lists serve (`PAGE_LIMIT_MAX`), so most reads are one request. */
const PAGE_LIMIT = 200;

/** Pages to follow before giving up on a list; past this the answer is `null`, never a guess. */
const MAX_PAGES = 10;

/** How long one read may take before it counts as failed. */
const READ_TIMEOUT_MS = 10_000;

/** Tries per read. The first often lands while the app is still starting, when the Mac is busiest. */
const READ_TRIES = 3;

/** How long to wait before trying a failed read again. */
const RETRY_DELAY_MS = 3_000;

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | null {
  return typeof value === 'object' && value !== null ? (value as JsonObject) : null;
}

/**
 * One GET to this computer's own server, carrying the window's sign-in. A
 * dropped, slow or failing answer is tried again; a refusal is final.
 */
async function readJson(getPort: GetServerPort, path: string): Promise<JsonObject | null> {
  for (let attempt = 1; ; attempt += 1) {
    const port = getPort();
    if (port === null) return null;
    try {
      const cookie = await serverCookieHeader(port);
      const response = await fetch(`${serverOrigin(port)}${path}`, {
        headers: { accept: 'application/json', ...(cookie ? { cookie } : {}) },
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      });
      if (response.ok) return asObject(await response.json());
      log.warn(`[notifications] Reading ${path} answered ${response.status}.`);
      if (response.status < 500) return null;
    } catch (err) {
      log.warn(`[notifications] Could not read ${path}.`, err);
    }
    if (attempt >= READ_TRIES) return null;
    await delay(RETRY_DELAY_MS, undefined, { ref: false });
  }
}

/** Every row of a paged list, or `null` if any page could not be read. */
async function readAllRows(
  getPort: GetServerPort,
  path: string,
  field: string
): Promise<JsonObject[] | null> {
  const rows: JsonObject[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = new URLSearchParams({ limit: String(PAGE_LIMIT), ...(cursor ? { cursor } : {}) });
    const body = await readJson(getPort, `${path}?${query.toString()}`);
    const items = body?.[field];
    if (!body || !Array.isArray(items)) return null;
    for (const item of items) {
      const row = asObject(item);
      if (row) rows.push(row);
    }
    if (typeof body.nextCursor !== 'string') return rows;
    cursor = body.nextCursor;
  }
  return null;
}

/**
 * The interaction ids of every Ask waiting on a person.
 *
 * @param getPort - Point-in-time accessor for the server's port.
 */
export async function readWaitingAsks(getPort: GetServerPort): Promise<Set<string> | null> {
  const body = await readJson(getPort, '/api/sessions/pending-interactions');
  if (!Array.isArray(body?.interactions)) return null;
  const ids = body.interactions.map((row) => asObject(asObject(row)?.interaction)?.id);
  return new Set(ids.filter((id): id is string => typeof id === 'string'));
}

/**
 * Every Ask waiting on a person, whole, for a list that names them.
 *
 * @param getPort - Point-in-time accessor for the server's port.
 */
export async function readPendingAsks(
  getPort: GetServerPort
): Promise<InteractionPendingEvent[] | null> {
  const body = await readJson(getPort, '/api/sessions/pending-interactions');
  if (!Array.isArray(body?.interactions)) return null;
  return body.interactions
    .map((row) => readPendingAsk(asObject(row)))
    .filter((ask): ask is InteractionPendingEvent => ask !== null);
}

/**
 * One chat's title, or `null` when it could not be read.
 *
 * @param getPort - Point-in-time accessor for the server's port.
 * @param sessionId - The chat.
 */
export async function readChatTitle(
  getPort: GetServerPort,
  sessionId: string
): Promise<string | null> {
  const body = await readJson(getPort, `/api/sessions/${encodeURIComponent(sessionId)}`);
  return typeof body?.title === 'string' ? body.title : null;
}

/**
 * Every approval nobody has decided, by id, with when it runs out.
 *
 * @param getPort - Point-in-time accessor for the server's port.
 */
export async function readWaitingApprovals(
  getPort: GetServerPort
): Promise<Map<string, string | undefined> | null> {
  const rows = await readAllRows(getPort, '/api/approvals/pending', 'approvals');
  if (!rows) return null;
  const waiting = new Map<string, string | undefined>();
  for (const { approvalId, expiresAt } of rows) {
    if (typeof approvalId !== 'string') continue;
    waiting.set(approvalId, typeof expiresAt === 'string' ? expiresAt : undefined);
  }
  return waiting;
}

/**
 * The ids of every schedule waiting for a person to approve it.
 *
 * @param getPort - Point-in-time accessor for the server's port.
 */
export async function readWaitingSchedules(getPort: GetServerPort): Promise<Set<string> | null> {
  const rows = await readAllRows(getPort, '/api/tasks', 'tasks');
  if (!rows) return null;
  const parked = rows.filter((row) => row.status === 'pending_approval').map((row) => row.id);
  return new Set(parked.filter((id): id is string => typeof id === 'string'));
}

/** The newest unread notifications, and how far back that answer reaches. */
interface UnreadNotifications {
  /** Ids of the unread notifications on the page. */
  ids: Set<string>;
  /**
   * The oldest id the page covers, or `null` when it covers everything. Ids are
   * ULIDs, so they sort by age: one below this was simply not asked about.
   */
  reachesBackTo: string | null;
}

/**
 * The newest unread notifications, one page of them.
 *
 * @param getPort - Point-in-time accessor for the server's port.
 */
export async function readUnread(getPort: GetServerPort): Promise<UnreadNotifications | null> {
  const body = await readJson(getPort, `/api/notifications?unread=true&limit=${PAGE_LIMIT}`);
  if (!body || !Array.isArray(body.notifications)) return null;
  const ids = body.notifications
    .map((row) => asObject(row)?.id)
    .filter((id): id is string => typeof id === 'string');
  const hasMore = typeof body.nextCursor === 'string';
  return { ids: new Set(ids), reachesBackTo: hasMore ? (ids.at(-1) ?? null) : null };
}

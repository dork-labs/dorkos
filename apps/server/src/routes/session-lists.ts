/**
 * What `sessions.list` does on this computer (`GET /api/sessions` on the
 * capability mount, `runtime-doors/chat-read-capabilities.ts`, DOR-4978): one
 * folder's chats, a page at a time (DOR-4982), aggregated across runtimes
 * (ADR-0310). It pages latest activity first, filters per reader before the
 * page is cut, and seals the cursor to the reader
 * (`services/session/catalog/session-list-page.ts`).
 *
 * @module routes/session-lists
 */
import { createHash } from 'node:crypto';
import type { ListSessionsQuery, SessionListResponse } from '@dorkos/shared/schemas';
import { DEFAULT_CWD } from '../lib/resolve-root.js';
import { assertPageCursor } from '../lib/paging/keyset-page.js';
import { readerKey } from '../lib/paging/sealed-cursor.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { invalidCursor } from '../services/core/capabilities/capability-definition.js';
import {
  aggregateSessionList,
  applySessionFleetOverlay,
  applySessionOriginOverlays,
  overlayStoredSettings,
  sessionFleetOverlayDeps,
  sessionListPage,
  sessionOriginResolvers,
} from '../services/session/index.js';
import { readableSessionIds } from '../services/record/audit/session-visibility.js';
import type { AuditReader } from '../services/record/audit/visibility.js';
import type { SessionRouteDeps } from './sessions.js';

/** One folder's list, named by a digest so its cursor stays one fixed size. */
function folderListName(projectDir: string, runtime: string | undefined): string {
  const digest = createHash('sha256').update(`${projectDir}\0${runtime ?? ''}`);
  return `sessions:${digest.digest('base64url').slice(0, 22)}`;
}

/**
 * One page of a folder's chats across every registered runtime (ADR-0310).
 * Aggregation degrades per runtime, and the in-band `warnings` must survive both
 * transports (an HTTP header would be invisible to the Direct in-process one).
 *
 * @param deps - The origin lookups.
 * @param query - The parsed query, its folder already inside the boundary and
 *   its runtime, if any, registered here.
 * @param reader - Who the page is filtered and sealed for.
 * @throws The `INVALID_CURSOR` refusal for a cursor this list did not give.
 */
export async function listFolderChats(
  deps: SessionRouteDeps,
  query: ListSessionsQuery,
  reader: AuditReader
): Promise<SessionListResponse> {
  const { cursor, limit, cwd, runtime: runtimeFilter } = query;
  const projectDir = cwd || DEFAULT_CWD;
  const options = {
    list: folderListName(projectDir, runtimeFilter),
    query: { cursor, limit },
    sealedFor: readerKey(reader),
    refuse: invalidCursor,
  };
  // A cursor this list did not give is refused before the runtimes are read.
  assertPageCursor(options.list, cursor, invalidCursor, options.sealedFor);

  const runtimes = runtimeFilter
    ? [runtimeRegistry.get(runtimeFilter)]
    : runtimeRegistry.listRuntimes();
  const { sessions, warnings } = await aggregateSessionList({ runtimes, projectDir });
  // An agent lists agent work only, never a person's own chat (spec
  // `audit-trail` §3.4). Filtered before the page is cut, so the page is full.
  // A key with `own` reach lists only the chats seated under it (DOR-5325): its
  // reader is its seats.
  const readable = readableSessionIds(
    reader,
    sessions.map((session) => session.id)
  );
  const listed = sessions.filter((session) => readable.has(session.id));
  const { items: page, nextCursor } = sessionListPage(listed, options);
  // Overlay persisted settings (ADR-0260) through the ONE shared resolver that
  // `GET /:id` also uses, so the two endpoints cannot report different modes
  // for one session (DOR-463).
  overlayStoredSettings(page, runtimeRegistry);
  // Overlay the origins no transcript can carry — the room binding and the Pulse
  // run (session-origin-legibility, team-room-home §D2.3). The ordering rule
  // lives in `applySessionOriginOverlays`, which the global session-list stream
  // applies too, so a room turn reads the same way whichever one a client heard
  // it from (DOR-1141).
  applySessionOriginOverlays(page, sessionOriginResolvers(deps));
  // The fleet fields (spec claude-account-fleet D7): each session's account,
  // live status and work item, and the usage of the accounts on the page. One
  // pass over the page, from memory plus one limit query.
  const accountUsage = await applySessionFleetOverlay(page, sessionFleetOverlayDeps());
  return {
    sessions: page,
    nextCursor,
    ...(warnings.length > 0 && { warnings }),
    ...(accountUsage && { accountUsage }),
  };
}

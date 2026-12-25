/**
 * One folder's chats under `/api/sessions`, a page at a time (DOR-4982):
 * `GET /`, aggregated across runtimes (ADR-0310). It pages latest activity
 * first, filters per reader before the page is cut, and seals the cursor to the
 * reader (`services/session/catalog/session-list-page.ts`). Every agent's
 * chats, `GET /recent`, is `sessions.list_recent` on the capability mount
 * (`runtime-doors/chat-read-capabilities.ts`, DOR-4978).
 *
 * @module routes/session-lists
 */
import { createHash } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { ListSessionsQuerySchema } from '@dorkos/shared/schemas';
import type { SessionListResponse } from '@dorkos/shared/types';
import { INVALID_CURSOR_DETAIL } from '@dorkos/shared/paging';
import { problem, sendProblem, validationProblem } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { readQuery } from '../http/request-query.js';
import { boundaryRefusal } from '../lib/route-utils.js';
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
import { readableSessions, readerOfRequest } from './audit-reader.js';
import { seatedChats, seatScopeOf } from '../lib/program-reach/program-reach.js';
import type { SessionRouteDeps } from './sessions.js';

/** The refusal a cursor another list or reader got answers with, as on every paged route. */
function cursorRefusal(c: Context<ApiEnv>): Response {
  return problem(c, 'invalid_request', { detail: INVALID_CURSOR_DETAIL });
}

/** One folder's list, named by a digest so its cursor stays one fixed size. */
function folderListName(projectDir: string, runtime: string | undefined): string {
  const digest = createHash('sha256').update(`${projectDir}\0${runtime ?? ''}`);
  return `sessions:${digest.digest('base64url').slice(0, 22)}`;
}

/**
 * Mount `GET /` on the session routes.
 *
 * @param router - The `/api/sessions` route group.
 * @param deps - The session routes' dependencies.
 */
export function mountSessionListRoutes(router: Hono<ApiEnv>, deps: SessionRouteDeps): void {
  // GET /api/sessions - one folder's chats across every registered runtime
  // (ADR-0310), in the { sessions, nextCursor, warnings?, accountUsage? }
  // envelope: aggregation degrades per runtime, and the in-band warnings[] must
  // survive both transports (an HTTP header would be invisible to the Direct
  // in-process transport). See SessionListResponseSchema.
  router.get('/', async (c) => {
    const parsed = ListSessionsQuerySchema.safeParse(readQuery(c));
    if (!parsed.success) return validationProblem(c, parsed.error);
    const { cursor, limit, cwd, runtime: runtimeFilter } = parsed.data;
    const outside = await boundaryRefusal(cwd, { allowDorkHome: true });
    if (outside) return sendProblem(c, outside);
    if (runtimeFilter !== undefined && !runtimeRegistry.has(runtimeFilter)) {
      return problem(c, 'invalid_request', { detail: `Unknown runtime: ${runtimeFilter}` });
    }
    const projectDir = cwd || DEFAULT_CWD;
    const facts = honoRequestFacts(c);
    const options = {
      list: folderListName(projectDir, runtimeFilter),
      query: { cursor, limit },
      sealedFor: readerKey(readerOfRequest(facts)),
      refuse: invalidCursor,
    };
    // A cursor this list did not give is refused before the runtimes are read.
    try {
      assertPageCursor(options.list, cursor, invalidCursor, options.sealedFor);
    } catch {
      return cursorRefusal(c);
    }

    const runtimes = runtimeFilter
      ? [runtimeRegistry.get(runtimeFilter)]
      : runtimeRegistry.listRuntimes();
    const { sessions, warnings } = await aggregateSessionList({ runtimes, projectDir });
    // An agent lists agent work only, never a person's own chat (spec
    // `audit-trail` §3.4). Filtered before the page is cut, so the page is full.
    // A key with `own` reach lists only the chats seated under it (DOR-5325).
    const scope = seatScopeOf(facts);
    const readable = readableSessions(facts, sessions);
    const seated = scope
      ? seatedChats(
          scope,
          readable.map((session) => session.id)
        )
      : undefined;
    const listed = seated ? readable.filter((session) => seated.has(session.id)) : readable;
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
    return c.json({
      sessions: page,
      nextCursor,
      ...(warnings.length > 0 && { warnings }),
      ...(accountUsage && { accountUsage }),
    } satisfies SessionListResponse);
  });
}

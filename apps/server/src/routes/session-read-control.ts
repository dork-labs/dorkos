/**
 * What the chat read doors on the capability mount do on this computer
 * (`services/core/runtime-doors/chat-read-capabilities.ts`, DOR-4978): the
 * bodies of the hand routes `GET /api/sessions/:id` and `GET /api/sessions/recent`,
 * moved, and the folder list `GET /api/sessions` (`session-lists.ts`). `routes/sessions.ts` wires it.
 *
 * @module routes/session-read-control
 */
import type { Session } from '@dorkos/shared/types';
import type {
  ChatReadControl,
  ChatReadRefusal,
} from '../services/core/runtime-doors/chat-read-capabilities.js';
import type { ChatDetailRefusal } from '../services/core/runtime-doors/chat-detail-capabilities.js';
import { boundaryRefusal } from '../lib/route-utils.js';
import { BoundaryError } from '../lib/boundary.js';
import type { CallerPrincipal } from '../lib/caller-principal.js';
import {
  invalidCursor,
  isInvalidCursor,
} from '../services/core/capabilities/capability-definition.js';
import { sealedCursorList } from '../lib/paging/keyset-page.js';
import { readerKey } from '../lib/paging/sealed-cursor.js';
import { RuntimeNotRegisteredError, runtimeRegistry } from '../services/core/runtime-registry.js';
import {
  AmbiguousSessionError,
  SessionDiscoveryUnavailableError,
} from '../services/session/resolution/session-lookup-error.js';
import { openedChatToolWarnings } from '../services/session/launch/session-tool-warnings.js';
import {
  applySessionFleetOverlay,
  applySessionOriginOverlays,
  mergeRecentSessions,
  overlayStoredSettings,
  peekProjector,
  recentSessionsPage,
  resolveSessionCwdOrNull,
  sessionFleetOverlayDeps,
  sessionOriginResolvers,
} from '../services/session/index.js';
import { accountUsageForSession } from '../services/session/fleet/session-account.js';
import { getAccountUsageStore } from '../services/core/usage/current-usage-store.js';
import { getRunRecord } from '../services/runs/index.js';
import { openingExtensionStart } from '../services/runs/extension-start/opening.js';
import { readerFor } from '../services/record/audit/audit-capabilities.js';
import { auditTrail } from '../services/record/audit/audit-trail.js';
import { readableSessionIds } from '../services/record/audit/session-visibility.js';
import { listFolderChats } from './session-lists.js';
import { touchedSinceKeeper } from './session-touch-handler.js';
import type { SessionRouteDeps } from './sessions.js';

/**
 * An error the chain's error answer (`middleware/error-handler.ts`) told apart
 * on the hand route, as the refusal that says the same; `undefined` for any other.
 */
function thrownRefusal(err: unknown): ChatReadRefusal | undefined {
  if (err instanceof AmbiguousSessionError) return { refused: 'ambiguous' };
  if (err instanceof SessionDiscoveryUnavailableError) return { refused: 'history-unavailable' };
  if (err instanceof RuntimeNotRegisteredError) {
    return { refused: 'runtime-gone', runtime: err.runtime };
  }
  if (err instanceof BoundaryError && err.code === 'OUTSIDE_BOUNDARY') {
    return { refused: 'outside-boundary' };
  }
  if (err instanceof BoundaryError && err.code === 'NULL_BYTE') return { refused: 'null-byte' };
  return undefined;
}

/** A folder the boundary refused, as the refusal `boundaryRefusal`'s problem said it. */
async function outsideRefusal(cwd: string | undefined): Promise<ChatDetailRefusal | undefined> {
  const outside = await boundaryRefusal(cwd, { allowDorkHome: true });
  if (!outside) return undefined;
  if (outside.code === 'outside_boundary') return { refused: 'outside-boundary' };
  return { refused: outside.code === 'invalid_request' ? 'null-byte' : 'folder-unreadable' };
}

/**
 * A saved start for the person who can watch or stop it while its chat opens,
 * or the not-found every other caller and chat gets.
 */
async function openingOrMissing(
  chatId: string,
  principal: CallerPrincipal
): Promise<ChatReadRefusal> {
  if (principal.kind !== 'operator') return { refused: 'unknown-chat' };
  const opening = openingExtensionStart(getRunRecord(), chatId);
  if (!opening || (await boundaryRefusal(opening.cwd, { allowDorkHome: true }))) {
    return { refused: 'unknown-chat' };
  }
  return { refused: 'start-pending', start: opening.body };
}

/** {@link ChatReadControl.chat}, unguarded: the errors it throws are mapped by the caller. */
async function readChat(
  deps: SessionRouteDeps,
  sessionId: string,
  cwdParam: string | undefined,
  principal: CallerPrincipal
): Promise<Session | ChatReadRefusal> {
  // Translate client-facing session ID to backend-internal session ID
  const runtime = await runtimeRegistry.resolveForSession(sessionId);
  const internalSessionId = runtime.getInternalSessionId(sessionId) ?? sessionId;
  // Like `/:id/messages`, no `?cwd=` is required for a chat the server can
  // already place (DOR-1444).
  const projectDir = await resolveSessionCwdOrNull(runtime, sessionId, cwdParam);
  if (!projectDir) return openingOrMissing(sessionId, principal);
  // A directory the caller never named is judged here — otherwise omitting
  // `?cwd=` would read a session that naming the same directory is refused for.
  const outside = await outsideRefusal(projectDir);
  if (outside) return outside;
  const session = await runtime.getSession(projectDir, internalSessionId);
  if (!session) return openingOrMissing(sessionId, principal);
  await runtimeRegistry.rememberNativeSession?.(session, principal);
  // Adapters tag `runtime` themselves; backstop sloppy ones so the required field
  // always reaches the wire. It names the store the transcript was read out of,
  // a fact about this read (DOR-1693), so it gets no `runtimeUnbound` bit.
  if (!session.runtime) session.runtime = runtime.type;
  // Persisted settings (ADR-0260) through the one resolver the lists use, so the
  // toolbar shows the chosen mode and model, including for a retired id.
  overlayStoredSettings([session], runtimeRegistry);
  applySessionOriginOverlays([session], sessionOriginResolvers(deps));
  // Its agent moved to another computer, so the chat takes no new turn (W18).
  session.staysOn = deps.staysOn?.(sessionId);
  // The same fleet fields the list carries (spec claude-account-fleet D7). It runs
  // first: the usage block below spreads onto the status it sets.
  await applySessionFleetOverlay([session], sessionFleetOverlayDeps());
  // The account's cached usage, so a single-chat read shows it before any turn
  // (spec `claude-account-fleet` §6 U). A live projector's stamp is the one its
  // snapshot carries; otherwise it is read from the store. Creates nothing.
  const live = peekProjector(sessionId)?.getStatus();
  const accountUsage =
    live?.accountUsage ??
    (await accountUsageForSession(getAccountUsageStore(), runtime, sessionId, projectDir));
  if (accountUsage) {
    session.status = {
      ...(session.status ?? { lifecycle: live?.lifecycle ?? 'idle', limit: live?.limit ?? null }),
      accountUsage,
    };
  }
  // A chat the fleet overlay could not name still has an account once its usage named one.
  if (session.accountId === undefined && session.status?.accountUsage?.accountId) {
    session.accountId = session.status.accountUsage.accountId;
  }
  return { ...session, ...(await openedChatToolWarnings(runtime, projectDir, sessionId)) };
}

/**
 * The chat read doors' work, less the read rule the session routes hand in.
 *
 * @param deps - The agent registry the recent list fans out over, and the origin lookups.
 * @param mayReadChat - The session read guard's rule, as the turn controls read it.
 */
export function sessionReadControl(
  deps: SessionRouteDeps,
  mayReadChat: ChatReadControl['mayReadChat']
): ChatReadControl {
  return {
    mayReadChat,
    async chat(chatId, cwd, principal) {
      try {
        return await readChat(deps, chatId, cwd, principal);
      } catch (err) {
        const refusal = thrownRefusal(err);
        if (refusal) return refusal;
        throw err;
      }
    },
    // The latest chats across ALL agents (DOR-329): agent project paths from the mesh
    // registry, fanned out with subtree cwd membership (DOR-203, DOR-674) and per-runtime
    // degradation (ADR-0310).
    async recent(query, context) {
      const { cursor, limit, touchedSince } = query;
      const reader = readerFor({ accounts: auditTrail()?.accounts }, context);
      const sealedFor = readerKey(reader);
      // The list's name carries the `touchedSince` page one was read under and when,
      // sealed in every cursor: a later page leaves out exactly the chats page one
      // kept, and one asked with another `touchedSince` is refused.
      const ofQuery = `sessions-recent:${touchedSince ?? ''}:`;
      const list =
        cursor === undefined
          ? ofQuery + new Date().toISOString()
          : sealedCursorList(cursor, sealedFor);
      if (list === null || !list.startsWith(ofQuery)) throw invalidCursor();
      const options = { list, query: { cursor, limit }, sealedFor, refuse: invalidCursor };

      const agentPaths = deps.meshCore?.listWithPaths().map((a) => a.projectPath) ?? [];
      const { merged, agentActivity, warnings } = await mergeRecentSessions({
        runtimes: runtimeRegistry.listRuntimes(),
        agentPaths,
      });
      // An agent sees agent work only, never a person's own chat (spec
      // `audit-trail` §3.4), filtered before the page is cut.
      const ids = readableSessionIds(
        reader,
        merged.map((session) => session.id)
      );
      const readable = merged.filter((session) => ids.has(session.id));
      // Every chat you touched since the caller's day began comes on the first
      // page, however many agent-busy chats outrank it (spec `your-activity-first` D6).
      const keptUntil = cursor === undefined ? undefined : list.slice(ofQuery.length);
      const resolveTouches = sessionOriginResolvers(deps).resolveTouches;
      const kept = touchedSince
        ? touchedSinceKeeper(touchedSince, resolveTouches, keptUntil)(readable)
        : new Set<string>();
      let page;
      try {
        page = recentSessionsPage(readable, kept, options);
      } catch (error) {
        if (isInvalidCursor(error)) throw invalidCursor();
        throw error;
      }
      // The same settings and origin overlays as the other chat reads, in the same order.
      overlayStoredSettings(page.items, runtimeRegistry);
      applySessionOriginOverlays(page.items, sessionOriginResolvers(deps));
      return { sessions: page.items, nextCursor: page.nextCursor, agentActivity, warnings };
    },
    async list(query, context) {
      const outside = await outsideRefusal(query.cwd);
      if (outside) return outside;
      if (query.runtime !== undefined && !runtimeRegistry.has(query.runtime)) {
        return { refused: 'unknown-runtime' };
      }
      return listFolderChats(deps, query, readerFor({ accounts: auditTrail()?.accounts }, context));
    },
  };
}

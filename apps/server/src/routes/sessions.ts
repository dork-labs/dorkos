/**
 * The session routes, `/api/sessions` (ADR-0310 for listing, ADR-0264 for the
 * trigger-only message route and the durable stream): the list and its reads,
 * one session's reads and settings, the 202 message trigger and its queue,
 * answering prompts (`session-answers.ts`), continuing on another account, finished
 * browser recordings, turn images, and the per-session event stream. The larger
 * handlers live in the `session-*.ts` files beside this one.
 *
 * Every path under `/:id` runs {@link guardSessionParam} first, registered once
 * ahead of every route so a route added later is covered without naming it: an
 * agent gets 404 for a session it may not read, a person's own chat (spec
 * `audit-trail` §3.4).
 *
 * @module routes/sessions
 */
import { Hono } from 'hono';
import { sessionSettingsControl } from './session-settings-patch.js';
import { mountSessionSendMessage } from './session-send-message.js';
import type { SessionTurns } from './session-chat-box.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import type { SessionLocationStore } from '../services/core/runtime-seam/session-location-store.js';
import type { SessionStaysOn } from '@dorkos/shared/schemas';
import type { MeshCore } from '@dorkos/mesh';
import { stampHistory } from '../services/conversations/chat-messages/chat-message-stamps.js';
import * as historyWindow from '../services/conversations/chat-messages/screen/history-window.js';
import { filterKickoffHistory } from '@dorkos/shared/kickoff';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, sendProblem } from '@dorkos/http-kit';
import { invalidSessionId, sessionNotFound } from './session-route-replies.js';
import { readQuery } from '../http/request-query.js';
import { boundaryRefusal, parseSessionId } from '../lib/route-utils.js';
import { askForPersonBeforeChat } from '../http/person-session-refusal.js';
import type { CallerPrincipal } from '../lib/caller-principal.js';
import { askEntitlement, type AskSubject } from '../services/session/asks/ask-entitlement.js';
import type { RoomBindingsPort, SessionOriginResolvers } from '../services/session/index.js';
import {
  listPendingInteractionsAcrossSessions,
  countSessionsPerDay,
  listQueuedMessages,
  resolveSessionCwdOrDefault,
  resolveSessionCwdOrNull,
  sessionListAgentOf,
} from '../services/session/index.js';
import { projectsOfFolders } from '../services/projects/project-registry.js';
import { createSessionAnswerRoutes } from './session-answers.js';
import {
  setTurnControl,
  type TurnControl,
} from '../services/core/runtime-doors/turn-control-capabilities.js';
import {
  setChatWindowControl,
  type ChatWindowControl,
} from '../services/core/runtime-doors/chat-window-capabilities.js';
import { logStreamHealth } from './session-stream-health-handler.js';
import { readerFor } from '../services/record/audit/audit-capabilities.js';
import { auditTrail } from '../services/record/audit/audit-trail.js';
import { readableSessionIds } from '../services/record/audit/session-visibility.js';
import { sessionUiActionHandler } from './session-ui-action-handler.js';
import { sessionCommandRetry } from './session-command-retry.js';
import { registerSessionQueueRoutes } from './session-queue-handler.js';
import { sessionEventsHandler } from './session-events-handler.js';
import { guardSessionParam } from './session-read-guard.js';
import { getComputerTurnPort } from '../services/session/turn-port/computer-face.js';
import { getChatMessageStore } from '../services/conversations/chat-messages/chat-message-store.js';
import {
  canonicalChatId,
  emitChatActivity,
} from '../services/conversations/chat-messages/chat-message-wiring.js';
import { recordBackgroundStop } from '../services/conversations/chat-messages/stops/background-stop-record.js';
import { recordOpened } from './session-touch-handler.js';
import { sessionCommandIntentHandler } from './session-command-intent-handler.js';
import { interruptSessionChat } from './session-interrupt.js';
import { stopChatTask } from '../services/runs/intents/stop-chat-task.js';
import { setChatDevtoolsControl } from '../services/core/runtime-doors/chat-doors/chat-devtools-capabilities.js';
import { setChatProcessControl } from '../services/core/runtime-doors/chat-doors/chat-process-capabilities.js';
import { sessionDevtoolsControl, sessionProcessControl } from './session-process-control.js';
import { chatCanvasControl, type SessionCanvasDeps } from './session-canvas.js';
import { setChatCanvasControl } from '../services/core/runtime-doors/chat-canvas/chat-canvas-capabilities.js';
import { sessionDevtoolsRecordingHandler } from './session-recording.js';
import { sessionAttachmentHandler } from './session-attachments-handler.js';
import { setAppResourceControl } from '../services/core/runtime-doors/chat-doors/chat-app-resource-capability.js';
import { readAppResource } from './session-mcp-app-resource-handler.js';
import { sessionContinueControl } from './session-continue.js';
import { setChatContinueControl } from '../services/core/runtime-doors/chat-doors/chat-continue-capabilities.js';
import { setChatDetailControl } from '../services/core/runtime-doors/chat-detail-capabilities.js';
import { sessionDetailControl } from './session-detail-control.js';
import { setChatReadControl } from '../services/core/runtime-doors/chat-read-capabilities.js';
import { sessionReadControl } from './session-read-control.js';
import { setChatSettingsControl } from '../services/core/runtime-doors/chat-writes/chat-settings-capability.js';
import { setChatOpenedControl } from '../services/core/runtime-doors/chat-writes/chat-opened-capability.js';
import type { RoomSessionPlacePort } from '../services/workspace/room-session-place.js';
// A control request that outlived its bound is not a claude-code-only idea, but
// claude-code is the only runtime with one today, so the class still lives with
// its clock. A second runtime growing one is the signal to move it somewhere
// runtime-neutral rather than to import a second class here.
import { ControlRequestTimeoutError } from '../services/runtimes/claude-code/sessions/bounded-control.js';

/**
 * What the session routes read from the running server, handed over once by
 * `index.ts` at boot. The router keeps this object and reads the fields it needs
 * for each request.
 *
 * The origin overlays (session-origin-legibility, team-room-home §D2.3) are
 * narrow batched lookups, each its own read rather than a widening of any bag:
 * a session list asks the rooms domain whether an id is a room's turn and
 * Tasks whether it is a scheduled run, without importing either store. One
 * left unset is a safe no-op.
 */
export interface SessionRouteDeps extends SessionOriginResolvers, SessionCanvasDeps {
  /** The saved folders and person allocations behind the mounted saved-folder routes. */
  personBirth?: SessionLocationStore;
  /**
   * The agent registry: the project paths `/recent` and `/daily-counts` fan
   * out over (DOR-329), and what a message's launch and a handoff read.
   */
  meshCore?: MeshCore;
  /**
   * Which room an Ask came from, for `/pending-interactions`. A port, so this
   * router asks a room question without importing a room type.
   */
  roomSessionBindings?: RoomBindingsPort;
  /** Where a room conversation runs, for a message that starts a turn in one (DOR-1624). */
  roomSessionPlace?: RoomSessionPlacePort;
  /** The computer a chat stays on after its agent moved away (W18); absent on a bare test server. */
  staysOn?: (sessionId: string) => SessionStaysOn | undefined;
  /** The turn port a message is handed over through (T6c); absent on a bare test server. */
  turns?: SessionTurns;
}

/**
 * What the turn controls on the capability mount do on this computer
 * (`runtime-doors/turn-control-capabilities.ts`): the hand routes' bodies, moved.
 */
const sessionTurnControl: TurnControl = {
  mayReadChat: (context, chatId) =>
    readableSessionIds(readerFor({ accounts: auditTrail()?.accounts }, context), [chatId]).has(
      chatId
    ),
  queue: (chatId) => listQueuedMessages(chatId),
  interrupt: interruptSessionChat,
  stopBackgroundWork: (chatId, requestId) =>
    recordBackgroundStop(
      {
        store: getChatMessageStore(),
        stopBackgroundWork: async (id) =>
          (await getComputerTurnPort()?.stopBackgroundWork(id)) ?? 'unsupported',
        canonicalId: canonicalChatId,
        announce: emitChatActivity,
      },
      chatId,
      requestId
    ),
  // Through the turn port to the task's own run; a task it did not start, at the runtime (W9).
  async stopChatTask(sessionId, taskId) {
    const runtime = await runtimeRegistry.resolveForSession(sessionId);
    try {
      const receipt = await stopChatTask(sessionId, taskId, runtime);
      if (receipt.outcome !== 'not-running') return { kind: 'stopped', receipt };
      return { kind: 'not-running', sessionKnown: runtime.hasSession(sessionId) };
    } catch {
      return { kind: 'failed' };
    }
  },
};

/**
 * What the window doors on the capability mount do on this computer
 * (`runtime-doors/chat-window-capabilities.ts`): the hand routes' bodies, moved.
 *
 * @param deps - The agent registry the day counts fan out over, and the room
 *   bindings the prompt list names a room from.
 */
function chatWindowControl(
  deps: Pick<SessionRouteDeps, 'meshCore' | 'roomSessionBindings'>
): ChatWindowControl {
  return {
    mayReadChat: sessionTurnControl.mayReadChat,
    // Machine-wide (DOR-1039): the Activity tab's week line sits above a feed of every
    // agent, so it counts at that scope rather than one project's.
    async dailyCounts(days) {
      const agentPaths = deps.meshCore?.listWithPaths().map((a) => a.projectPath) ?? [];
      const runtimes = runtimeRegistry.listRuntimes();
      const { dailyCounts, warnings } = await countSessionsPerDay({ runtimes, agentPaths, days });
      return { days, dailyCounts, warnings };
    },
    // Every prompt on this machine waiting on a person (spec `unified-conversation` §3.3),
    // what a window reads on mount; the live stream carries the changes after. Reading that
    // something needs a person is not deciding it, so a key sees every Ask and still cannot
    // answer one; a caller that is no person at all gets an empty list, never a refusal, so
    // the answer never tells a machine that Asks exist (DOR-1356).
    async pendingInteractions(principal: CallerPrincipal) {
      const bindings = deps.roomSessionBindings;
      const rows = listPendingInteractionsAcrossSessions();
      // Each row's project (spec `flow-multiproject` §6.2), resolved once per folder.
      const projects = await projectsOfFolders(rows.map((row) => row.cwd));
      const interactions = rows.flatMap((row) => {
        const binding = bindings?.bindingForSession(row.sessionId);
        // No `approvers`: nothing on a chat platform reaches this door. See `AskSubject`.
        const subject: AskSubject = {
          sessionId: row.sessionId,
          ...(binding ? { roomId: binding.roomId } : {}),
        };
        if (askEntitlement(principal, subject) === 'none') return [];
        return [
          {
            sessionId: row.sessionId,
            cwd: row.cwd,
            agentPath: sessionListAgentOf(row.sessionId),
            interaction: row.interaction,
            ...(binding ? { roomId: binding.roomId, roomAuthorId: binding.authorId } : {}),
            project: projects.get(row.cwd) ?? null,
          },
        ];
      });
      return { interactions };
    },
    reportStreamHealth: logStreamHealth,
  };
}

/**
 * Build the session routes.
 *
 * @param deps - See {@link SessionRouteDeps}. A test that builds the server
 *   bare passes none.
 * @param personBirth - The store shared with the mounted session location routes.
 * @returns The routes, for `http/hono-api.ts` to mount at `/api/sessions`.
 */
export function createSessionRoutes(
  deps: SessionRouteDeps = {},
  personBirth?: SessionLocationStore
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  // Stop, stop a task and the queue read are capabilities the mount serves; they act here.
  setTurnControl(sessionTurnControl);

  // The read guard, once, in front of every path under `/:id`: the routes below,
  // the answer routes mounted here, and any route added later. Registered first,
  // so it runs first. In Hono `/:id/*` matches `/:id` itself too, so this one line
  // runs it exactly once per request. A static path such as `/recent` reaches it as
  // an id that does not parse, which it passes.
  router.use('/:id/*', guardSessionParam);

  // GET /api/sessions/daily-counts, GET /api/sessions/pending-interactions and
  // POST /api/sessions/:id/stream-health are capabilities the mount serves
  // (`runtime-doors/chat-window-capabilities.ts`, DOR-4978); they act here.
  setChatWindowControl(chatWindowControl(deps));
  // A chat's own canvas, under /api/sessions/:id/canvas, is six capabilities the mount serves
  // (`runtime-doors/chat-canvas/chat-canvas-capabilities.ts`, DOR-4978); they act here.
  setChatCanvasControl(chatCanvasControl(deps));
  // GET /api/sessions/:id/chat-messages and GET /api/sessions/:id/limit-history are
  // capabilities the mount serves (`runtime-doors/chat-detail-capabilities.ts`,
  // DOR-4978); they read here.
  setChatDetailControl(sessionDetailControl(sessionTurnControl.mayReadChat));

  // GET /api/sessions/:id/runtime-type and GET /api/sessions/:id/settings are
  // capabilities the mount serves (`services/session/reads/session-read-capabilities.ts`,
  // DOR-4978), each with the read guard folded in.

  // GET /api/sessions, GET /api/sessions/:id and GET /api/sessions/recent are capabilities the mount serves
  // (`runtime-doors/chat-read-capabilities.ts`, DOR-4978), the read guard folded in; they read here.
  setChatReadControl(sessionReadControl(deps, sessionTurnControl.mayReadChat));
  // PATCH /api/sessions/:id and POST /api/sessions/:id/opened are capabilities the mount
  // serves too (`runtime-doors/chat-writes/chat-settings-capability.ts`, `chat-opened-capability.ts`).
  const { mayReadChat } = sessionTurnControl;
  setChatSettingsControl(sessionSettingsControl(deps, personBirth, mayReadChat));
  setChatOpenedControl({ mayReadChat, recordOpened });

  // GET /api/sessions/:id/tasks - Get task state from SDK transcript
  router.get('/:id/tasks', async (c) => {
    const sessionId = parseSessionId(c.req.param('id'));
    if (!sessionId) return invalidSessionId(c);

    const cwdParam = (readQuery(c).cwd as string) || undefined;

    // Translate client-facing session ID to backend-internal session ID
    const runtime = await runtimeRegistry.resolveForSession(sessionId);
    const internalSessionId = runtime.getInternalSessionId(sessionId) ?? sessionId;

    // Lenient rather than 404-capable: a task read that cannot place the session
    // already answers "no tasks" honestly, and the live binding is what makes the
    // no-`&dir=` window read the right transcript (DOR-1444).
    const cwd = await resolveSessionCwdOrDefault(runtime, sessionId, cwdParam);
    // A directory the caller never named is judged here — otherwise omitting
    // `?cwd=` would read a session that naming the same directory is refused for.
    const outside = await boundaryRefusal(cwd, { allowDorkHome: true });
    if (outside) return sendProblem(c, outside);

    const etag = await runtime.getSessionETag(cwd, internalSessionId);
    if (etag) {
      c.header('ETag', etag);
      if (c.req.header('if-none-match') === etag) {
        return c.body(null, 304);
      }
    }

    try {
      const tasks = await runtime.getSessionTasks(cwd, internalSessionId);
      return c.json({ tasks });
    } catch {
      return sessionNotFound(c);
    }
  });

  // GET /api/sessions/:id/messages - Get message history from SDK transcript.
  // No `?cwd=` is required for a session the server can already place — see
  // resolveSessionCwdOrNull. A session it genuinely cannot place answers 404 rather
  // than an empty list, so "no messages yet" and "wrong/missing cwd" are never
  // the same response (DOR-1322).
  router.get('/:id/messages', async (c) => {
    const sessionId = parseSessionId(c.req.param('id'));
    if (!sessionId) return invalidSessionId(c);

    const query = readQuery(c);
    const cwdParam = (query.cwd as string) || undefined;
    if (query.packageCommandMessageId !== undefined || query.packageCommandSource !== undefined)
      return sessionCommandRetry(
        c,
        deps,
        sessionId,
        query.packageCommandMessageId,
        query.packageCommandSource,
        cwdParam
      );

    // Translate client-facing session ID to backend-internal session ID
    const runtime = await runtimeRegistry.resolveForSession(sessionId);
    const internalSessionId = runtime.getInternalSessionId(sessionId) ?? sessionId;

    const cwd = await resolveSessionCwdOrNull(runtime, sessionId, cwdParam);
    if (!cwd) {
      return sessionNotFound(c, "Couldn't place this chat. Pass ?cwd= with its project folder.");
    }
    // A directory the caller never named is judged here — otherwise omitting
    // `?cwd=` would read a session that naming the same directory is refused for.
    // DOR-1322 shipped without this and the gap was live until DOR-1444.
    const outside = await boundaryRefusal(cwd, { allowDorkHome: true });
    if (outside) return sendProblem(c, outside);

    const etag = await runtime.getSessionETag(cwd, internalSessionId);
    // Only a whole read answers by ETag: the tag names the whole transcript.
    if (etag && !historyWindow.isPartialHistoryQuery(query)) {
      c.header('ETag', etag);
      if (c.req.header('if-none-match') === etag) {
        return c.body(null, 304);
      }
    }

    const messages = await runtime.getMessageHistory(cwd, internalSessionId);
    // The ONE runtime-agnostic suppression seam for the auto-first-turn kickoff
    // (M4): whatever the runtime stored, the synthetic "introduce yourself"
    // record never leaves the server as a user message. Role-scoped (user only),
    // first-user-record-scoped, exact-envelope-shaped — see @dorkos/shared/kickoff.
    // A message another chat sent carries its sender, stamped here from the
    // server's own record of the send (spec `spin-off-chats` §2), never read
    // from the text.
    // With `?since=` and that message found, only it and what follows go back
    // (DOR-2890): the end-of-turn refresh keeps everything before it. With
    // `?before=`, the page older than a message; with `?newest=1`, the newest
    // window (DOR-2889).
    const ids = [...new Set([sessionId, internalSessionId])];
    const stamp: historyWindow.StampHistory = (slice) => stampHistory(ids, slice);
    const read = historyWindow.answerHistory(filterKickoffHistory(messages), query, stamp);
    return read ? c.json(read) : problem(c, 'not_found', { detail: 'No message has that id.' });
  });

  // POST /api/sessions/:id/fork, /reload-plugins, /process/switch, /devtools/ingest and
  // /devtools/action are capabilities the mount serves (`runtime-doors/chat-doors/`,
  // DOR-4978); their work is in `session-process-control.ts`.
  setChatProcessControl(
    sessionProcessControl(
      deps.meshCore,
      sessionTurnControl.mayReadChat,
      (err) => err instanceof ControlRequestTimeoutError
    )
  );
  setChatDevtoolsControl(sessionDevtoolsControl(sessionTurnControl.mayReadChat));

  mountSessionSendMessage(router, deps, personBirth);

  // GET|PATCH|DELETE|POST /api/sessions/:id/queue — the messages waiting on a session.
  // Handlers live in `session-queue-handler.ts` so this file stays under the size
  // rule. The queue is per SESSION: any window may edit or remove any message on
  // it, whichever window typed it. See the handler's module doc.
  registerSessionQueueRoutes(router, deps.meshCore);

  // POST /api/sessions/:id/answers — answering a prompt, by kind (`session-answers.ts`).
  // The answer guard runs first on every kind, after the read guard.
  router.route('/', createSessionAnswerRoutes());

  // POST /api/sessions/:id/ui-action — Generative-UI widget interactivity channel
  // (spec gen-ui-tier1 §3). The handler lives in `session-ui-action-handler.ts`
  // so this route file stays under the file-size rule, mirroring `/:id/events`.
  // Semantics: a click saves one wake (spec `turns-survive-restarts` §6.3), 202,
  // and its turn streams over /events. A session still working waits for it,
  // briefly, and never as a queued message: a widget action is answered by the
  // turn it was clicked in, so one run long after is dropped. See the handler's module doc.
  // A click is a chat message too, so it asks for the owner's step-up exactly as `/messages`
  // does (DOR-5071): without it, an unproven click into a Direct chat ran at the stranger's
  // bound with no step-up offered.
  router.post('/:id/ui-action', askForPersonBeforeChat(), sessionUiActionHandler);

  // POST /api/sessions/:id/command-intents/:intent — Runtime-fulfilled command
  // intent (currently `compact`), DOR-109. The handler lives in
  // `session-command-intent-handler.ts` to keep this file under the size rule.
  // Semantics: capability-gated (unsupported runtime → honest 422, adapter never
  // called), else drives runtime.executeCommandIntent through the durable
  // projector (trigger-only, 202; delivery over /events, e.g. compact_boundary);
  // busy → 409 SESSION_LOCKED — see the handler's module doc. It starts through
  // the turn port when one is wired (W9).
  router.post('/:id/command-intents/:intent', sessionCommandIntentHandler(deps.turns));

  // Out of usage: continue on another account or model, or wait for the reset
  // (spec claude-account-fleet D9): `sessions.continue` and `sessions.wait_for_reset` on the
  // capability mount (DOR-4978), whose work is `session-continue.ts`.
  setChatContinueControl(sessionContinueControl(deps));

  // POST /api/sessions/:id/devtools/recording — a finished browser recording, as
  // two file parts: the GIF and its last frame (spec `canvas-agent-seat` §3.4).
  // Multipart rather than JSON because the GIF is megabytes of binary, and the
  // destination is the server's own, never one this request names.
  router.post('/:id/devtools/recording', sessionDevtoolsRecordingHandler);

  /**
   * GET /:id/attachments/:file — an image this session's turn produced.
   *
   * The handler lives in `session-attachments-handler.ts`, same reason as above.
   * `:file` is `<attachmentId>.<ext>`, exactly the URL the attachment store
   * answered — the message part carries that URL verbatim rather than rebuilding
   * it, which is what keeps the store a real seam.
   */
  router.get('/:id/attachments/:file', sessionAttachmentHandler);

  // POST /api/sessions/:id/mcp-app/resource is a capability the mount serves
  // (`runtime-doors/chat-doors/chat-app-resource-capability.ts`, DOR-4978); it reads here.
  setAppResourceControl({ mayReadChat: sessionTurnControl.mayReadChat, read: readAppResource });

  // GET /api/sessions/:id/events - Always-on durable SSE stream (snapshot → replay → live).
  //
  // The single delivery path for session state (spec chat-stream-reconnection,
  // Design B.3, ADR-0264/ADR-0266). Always on — NO `enableCrossClientSync` gate,
  // no feature flag. A rejection that escapes the handler reaches the chain's
  // error handler (`answerError` in `http/api-chain.ts`): before the head is
  // written it answers JSON, after it closes the connection, which is the
  // correct SSE failure mode (the client reconnects).
  //
  // The SAME path is also served over a WebSocket, by `session-events-socket.ts`
  // through the upgrade router, and that is what the cockpit connects to (ADR
  // 260805-041016). This SSE route stays because it is the public integration
  // contract (`docs/integrations/sse-protocol.mdx`). Both share their sequencing
  // — see `services/core/streams/screen/session-stream-delivery.ts`.
  router.get('/:id/events', sessionEventsHandler);

  return router;
}

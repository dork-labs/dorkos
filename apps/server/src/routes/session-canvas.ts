/**
 * What a chat's own canvas does on this computer (spec `canvas-agent-seat`
 * §1.6): the work behind the canvas doors on the capability mount
 * (`services/core/runtime-doors/chat-canvas/chat-canvas-capabilities.ts`,
 * DOR-4978), over the one writer. The doors decide who may call and what each
 * refusal says; this holds only what needs the canvas, the session store or a
 * runtime.
 *
 * @module routes/session-canvas
 */
import { appWidgetIsRefused } from '@dorkos/shared/app-widget-actions';
import {
  SESSION_OWNER_AUTHOR,
  peekCanvasService,
  sessionScope,
  type CanvasService,
  type CanvasTreePlacement,
} from '../services/canvas/index.js';
import { RoomError } from '../services/rooms/index.js';
import { peekProjector } from '../services/session/session-state-projector.js';
import { knownSessionCwd } from '../services/session/index.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import type { ChatCanvasControl } from '../services/core/runtime-doors/chat-canvas/chat-canvas-capabilities.js';

/**
 * Whether this server knows the id names a session, cheaply and without a
 * runtime round trip.
 *
 * **Asked on the open alone**, because an open is the only call here that can
 * MINT a scope. Every other one acts on a document that already exists and
 * refuses when it does not, so none of them can leave rows behind; a list of a
 * scope that holds nothing is an empty list, which creates nothing to reclaim.
 * And a canvas written under an id that never was a session would never BE
 * reclaimed: `sweepOrphanedCanvasDocuments` only deletes scopes that
 * `onSessionRemoved` marked, and nothing removes a session that never existed.
 *
 * Two facts, either of which is enough, and both cheap:
 *
 * - **A projector under that id.** Every window that has a session on screen
 *   has its durable stream attached, and attaching one creates the projector —
 *   so this is true before the window can write anything, including for a
 *   brand-new session that has not taken its first turn.
 * - **A runtime binding row.** Any session that has ever taken a turn has one,
 *   and it survives a restart, so a canvas opened on an old session the moment
 *   it is reopened is covered even if the read raced the stream attach.
 *
 * A database this process cannot read makes the question UNANSWERABLE, which is
 * not the same as absent: it says yes, because refusing a real write is worse
 * than an orphaned row a person can close.
 *
 * @param sessionId - The validated session id.
 * @returns Whether a write may mint this scope.
 */
function namesAKnownSession(sessionId: string): boolean {
  if (peekProjector(sessionId) !== undefined) return true;
  try {
    return runtimeRegistry.getSessionBindings([sessionId]).size > 0;
  } catch {
    return true;
  }
}

/** What the canvas doors read from outside the canvas domain. */
export interface SessionCanvasDeps {
  /**
   * Whether an app id names an installed app whose screens run right now, from
   * the extension manager's records. Unset (no extensions on this server)
   * refuses every "opened by" mark.
   */
  appScreenRuns?: (extensionId: string) => boolean;
}

/**
 * Where a document the person opens records it was resolved: the session's own
 * agent folder, or for a chat with no agent recorded (a schedule's run, say)
 * the folder the server knows the chat runs in. Read from the server's own
 * rows and the runtime's live binding, never from the request.
 *
 * The same placement an agent's own open records (`applyToSessionCanvas`, which
 * records the turn's folder), so a file the person opens can be saved through
 * the same folder and boundary checks. Without it the row records no folder and
 * every save of it is refused (DOR-4844). It is recorded for every kind of
 * document, as the agent's open records it, though only a file's is ever saved.
 *
 * A session the server cannot place, or a database this process cannot read,
 * records nothing: a missing folder only ever refuses a save, so failing to
 * read one must never invent one. A row opened that way is filled in the next
 * time the person opens the same file.
 *
 * @param sessionId - The validated session id.
 * @returns The placement, or `undefined` to record no folder.
 */
async function sessionTreeOf(sessionId: string): Promise<CanvasTreePlacement | undefined> {
  let folder: string | null;
  try {
    folder =
      (await runtimeRegistry.getSessionAgentPath(sessionId)) ?? (await knownSessionCwd(sessionId));
  } catch {
    return undefined;
  }
  if (!folder) return undefined;
  return { resolvedCwd: folder, sourceLabel: null, treeKind: null, aheadOfMain: null };
}

/** The canvas, once the doors found that this server has one. */
function canvasService(): CanvasService {
  const canvas = peekCanvasService();
  if (!canvas) throw new Error('This server has no canvas.');
  return canvas;
}

/**
 * The canvas doors' work, which the session routes hand to the capability mount
 * (`setChatCanvasControl`).
 *
 * @param deps - See {@link SessionCanvasDeps}. A test that builds the routes
 *   bare passes none.
 * @returns The work.
 */
export function chatCanvasControl(deps: SessionCanvasDeps = {}): ChatCanvasControl {
  return {
    available: () => peekCanvasService() !== undefined,
    list: (chatId) => canvasService().list(sessionScope(chatId)),
    read: (chatId, documentId) => canvasService().get(sessionScope(chatId), documentId),
    open: async (chatId, request) => {
      if (!namesAKnownSession(chatId)) return 'unknown-chat';
      const { content, openedBy } = request;
      if (openedBy && !deps.appScreenRuns?.(openedBy.extensionId)) return 'app-not-running';
      // A widget an app opened may only link out; its other actions act for
      // the person. The window refuses it first; this is the second check.
      if (openedBy && content.type === 'widget' && appWidgetIsRefused(content.definition)) {
        return 'app-widget';
      }
      const tree = await sessionTreeOf(chatId);
      return canvasService().open(sessionScope(chatId), SESSION_OWNER_AUTHOR, content, {
        ...(request.pinned !== undefined ? { pinned: request.pinned } : {}),
        ...(request.channel ? { channel: request.channel } : {}),
        ...(openedBy ? { openedByExtensionId: openedBy.extensionId } : {}),
        ...(tree ? { tree } : {}),
      });
    },
    // Applied in this order, each part optional, so a caller that only wants to
    // pin something does not have to re-send its content.
    update: (chatId, documentId, change) => {
      const canvas = canvasService();
      const scope = sessionScope(chatId);
      let document = canvas.get(scope, documentId);
      if (change.content !== undefined) {
        document = canvas.update(scope, SESSION_OWNER_AUTHOR, documentId, change.content);
      }
      if (change.pinned !== undefined) document = canvas.pin(scope, documentId, change.pinned);
      if (change.activate === true) document = canvas.activate(scope, documentId);
      if (!document) {
        // Reached only when the change asked for nothing AND the document is gone.
        throw new RoomError('CANVAS_DOCUMENT_NOT_FOUND', 'No such document on this canvas');
      }
      return document;
    },
    close: (chatId, documentId) => {
      canvasService().close(sessionScope(chatId), documentId);
    },
    setEditing: (chatId, documentId, editing) =>
      canvasService().heartbeat(sessionScope(chatId), SESSION_OWNER_AUTHOR, documentId, editing),
  };
}

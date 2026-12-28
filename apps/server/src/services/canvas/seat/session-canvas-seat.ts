/**
 * The canvas a chat's browser seat writes (specs `canvas-agent-seat` §1.2 and
 * `computer-side-starts-alone` §5.11): the space side's half of `control_ui`.
 * The seat runs on the computer and asks through the turn port, so it reads no
 * canvas code; the scope, the author and the document are decided here.
 *
 * @module services/canvas/seat/session-canvas-seat
 */
import type { CanvasSeat, CanvasSeatWrite } from '@dorkos/shared/space-turn-port';
import type { ServerPrincipalProof } from '../../core/connections-lease/index.js';
import { logger } from '../../../lib/logger.js';
import { noteCanvasWrite, peekCanvasService } from '../index.js';
import { SESSION_AGENT_AUTHOR, roomScope, sessionScope } from '../scopes.js';

type SeatWrite = Parameters<CanvasSeat['write']>[0];

/** Put one command on the chat's own canvas, through the single writer. */
function applyToSessionCanvas(write: SeatWrite): CanvasSeatWrite | null {
  const canvas = peekCanvasService();
  // A boot that has not reached the rooms subsystem has no canvas service.
  // `null` means "fall through", not "failed".
  if (!canvas) return null;
  const { sessionId, cwd, command, principal } = write;
  const content = canvas.contentForCommand(command);
  return canvas.apply({
    scope: sessionScope(sessionId),
    authorId: SESSION_AGENT_AUTHOR,
    command,
    // The boundary's own proof, checked again where it is used (`resolveOpener`).
    principal: principal as ServerPrincipalProof | undefined,
    // A session has one directory, and a file document records it so the agent
    // can read the document back through the same boundary check the file route
    // makes. No labels: there is only one tree and one reader.
    ...(content !== null && cwd !== undefined
      ? { tree: { resolvedCwd: cwd, sourceLabel: null, treeKind: null, aheadOfMain: null } }
      : {}),
    // A session HAS a front document per view, unlike a room, so a bare
    // `update_canvas` lands where it always has: on the document the person is
    // looking at in the view this content belongs to.
    defaultTarget: 'active-in-view',
  });
}

/**
 * The words of a refusal the canvas raised for the agent to read (a document
 * that is gone, one somebody else is typing in), or `undefined` for a fault
 * whose message names internals. The canvas raises the rooms' `RoomError`, told
 * by its name: importing the class would be one more import of the rooms here.
 */
function canvasRefusalMessage(err: unknown): string | undefined {
  return err instanceof Error && err.name === 'RoomError' ? err.message : undefined;
}

/**
 * {@link applyToSessionCanvas}, with a thrown fault turned into a sentence: a
 * database that is busy, locked or read-only happens, and the model must read a
 * refusal it can act on rather than have its turn die on a stack trace. The
 * driver's own message names internals, so it goes to the log only.
 */
function applySafely(write: SeatWrite): CanvasSeatWrite | null {
  try {
    return applyToSessionCanvas(write);
  } catch (err) {
    logger.warn('[canvas] a session canvas write faulted', {
      sessionId: write.sessionId,
      action: write.command.action,
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      applied: false,
      reason: canvasRefusalMessage(err) ?? 'Your canvas could not be reached just now.',
    };
  }
}

/** The seat's canvas on a server that holds the canvas itself. */
export const canvasSeat: CanvasSeat = {
  write(write) {
    const applied = applySafely(write);
    if (applied?.applied) {
      noteCanvasWrite({
        scope: sessionScope(write.sessionId),
        documentId: applied.documentId,
        rev: applied.rev,
        writer: SESSION_AGENT_AUTHOR,
        sessionId: write.sessionId,
        action: write.command.action,
      });
    }
    return applied;
  },
  noteRoomWrite: ({ roomId, ...write }) => noteCanvasWrite({ scope: roomScope(roomId), ...write }),
  documentOf(sessionId, documentId) {
    const canvas = peekCanvasService();
    const scope = sessionScope(sessionId);
    const document = canvas?.get(scope, documentId);
    if (!canvas || !document) return undefined;
    return { content: document.content, folder: canvas.resolvedTreeOf(scope, documentId) };
  },
};

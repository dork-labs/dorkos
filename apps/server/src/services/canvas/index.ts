/**
 * The canvas: the table every document on this machine sits on, whether a room
 * shares it or one person owns it (specs `room-canvas`, `canvas-agent-seat`).
 *
 * **Its own service domain, and that is the point.** A canvas that serves two
 * scopes is not a rooms concern — leaving it under `services/rooms/` would have
 * `services/session/` importing from `services/rooms/` to answer a question with
 * nothing to do with rooms. `RoomCanvasService` stays where it is and keeps the
 * room's own policy: membership, the archived refusal, the per-turn ceiling and
 * the ledger.
 *
 * **The rename listener is wired HERE, at module scope**, the way
 * `message-dispatcher.ts` wires its own. A listener registered only at boot
 * could be absent from a test or direct service caller, losing the session
 * rename that carries the canvas. There is nothing to configure or tear down,
 * so there is nothing for a root to decide.
 *
 * **A chat that is gone is told by both composition roots** (the server's and
 * the harness's), through {@link wireChatRemoval}: the runtimes' chat list read
 * says so (spec `space-computer-contract` §6.2), and this domain reads no turn
 * code to hear it.
 *
 * @module server/services/canvas
 */
import { onDurableSessionRekey } from '../session/turn-identity/durable-rekey.js';
import { logger } from '../../lib/logger.js';
import { CanvasService } from './canvas-service.js';
import { sessionScope } from './scopes.js';
import { forgetCanvasWrite } from './canvas-read-marks.js';

export {
  CanvasDocumentStore,
  toCanvasDocument,
  type CanvasDocumentInsert,
  type CanvasDocumentRow,
} from './canvas-document-store.js';
export {
  canvasDocumentId,
  canvasSourceKey,
  canvasSourcePath,
  canvasTitle,
} from './document-key.js';
export {
  SESSION_AGENT_AUTHOR,
  SESSION_OWNER_AUTHOR,
  parseScope,
  roomIdForScope,
  roomScope,
  sessionScope,
  type CanvasScope,
} from './scopes.js';
export { publishSessionCanvas, sessionCanvasViewers } from './session-channel.js';
export {
  canvasContentSource,
  canvasReadMark,
  canvasOwnCleanWords,
  canvasRecordedWrite,
  noteCanvasWrite,
  resetCanvasWriteMarks,
  setCanvasFilePlace,
  setCanvasWriterHolds,
  setCanvasWriterRecord,
  setCanvasWriterSources,
  withCanvasReadMark,
} from './canvas-read-marks.js';
export {
  canvasContentRefusal,
  canvasPlacementRefusal,
  canvasSourceRefusal,
  readCanvasFileText,
  type CanvasFileText,
  type OutsideFolderRefusal,
  type OwnPageRewrite,
  type CanvasFolders,
} from '../core/protected-paths/canvas-file-access.js';
export { setOwnPageResolver, type OwnPageResolver } from '../../lib/own-page-resolver.js';
export {
  CANVAS_EDIT_HEARTBEAT_MS,
  CanvasService,
  NOTHING_ON_THE_CANVAS_MESSAGE,
  NO_DEFAULT_DOCUMENT_MESSAGE,
  OPEN_CANVAS_NEEDS_CONTENT_MESSAGE,
  documentBeingEditedMessage,
  frontOfViewIds,
  type CanvasApplyResult,
  type CanvasChannels,
  type CanvasDefaultTarget,
  type CanvasDeps,
  type CanvasFrame,
  type CanvasLedgerEntry,
  type CanvasOpenOptions,
  type CanvasTreePlacement,
  MAX_CANVAS_DOCUMENTS,
} from './canvas-service.js';
export { CANVAS_VERBS } from '@dorkos/shared/canvas-commands';
export { CANVAS_EDIT_TTL_MS } from './canvas-editor-policy.js';

/** The one canvas service this process serves every scope from. */
let active: CanvasService | null = null;

/**
 * Register the canvas service at bootstrap, beside `setRoomService`.
 *
 * One instance per process, because "one writer" is a claim about the table and
 * two instances over one database would each publish only half of it.
 *
 * @param service - The wired service.
 */
export function setCanvasService(service: CanvasService): void {
  active = service;
  // Every way a document leaves the table (a person's close, eviction) forgets its clean write.
  service.onRemoved((scope, documentId) => forgetCanvasWrite(scope, documentId));
}

/**
 * The active canvas service, or `undefined` when this process has none.
 *
 * There is no throwing twin, deliberately. Every reader here is one that must
 * DEGRADE rather than fail: a snapshot decoration on a host that never stood a
 * canvas up answers with an empty table, and `control_ui` falls through to the
 * event it always pushed. A getter that threw would turn "no canvas here" into
 * a broken session stream.
 *
 * @returns The service, or `undefined`.
 */
export function peekCanvasService(): CanvasService | undefined {
  return active ?? undefined;
}

// Wired on import rather than from the composition root, for the reason the
// module doc gives: both shells import this domain, and only one of them runs
// `index.ts`. It is a no-op until a service is registered.
onDurableSessionRekey((oldId, newId) => {
  try {
    active?.rekeyScope(sessionScope(oldId), sessionScope(newId));
  } catch (err) {
    // Lifecycle persists blocked recovery evidence before refusing a move. Keep
    // unrelated participants running; protected document queues remain fenced.
    logger.warn('[canvas] could not carry a canvas across a session rename', {
      oldSessionId: oldId,
      newSessionId: newId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
let chatRemovalWired = false;

/**
 * Hear each chat that is gone, so its canvas is swept as an orphan. A
 * composition root calls it with the chat list's removal feed; a second call
 * changes nothing, so a root that boots twice in one process hears each once.
 *
 * @param onRemoved - Subscribe a listener to the removal feed.
 */
export function wireChatRemoval(onRemoved: (listener: (sessionId: string) => void) => void): void {
  if (chatRemovalWired) return;
  chatRemovalWired = true;
  onRemoved((sessionId) => active?.noteSessionOrphaned(sessionId));
}

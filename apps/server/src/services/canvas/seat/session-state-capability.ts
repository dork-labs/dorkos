/**
 * The canvas half of the browser seat's `get_ui_state` in a one-on-one chat
 * (spec `computer-side-starts-alone` §5.11): an internal capability, with no
 * MCP, CLI or HTTP surface, that the browser seat reaches only as an inner call
 * through the tools port.
 *
 * It reads the calling session's canvas table: its documents, which of them is
 * the front of its view, and how many windows are watching. The session is the
 * verified context's, never an argument.
 *
 * @module services/canvas/seat/session-state-capability
 */
import { z } from 'zod';
import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';
import { frontOfViewIds, peekCanvasService, sessionScope } from '../index.js';

/** The internal capability's id. */
export const READ_SESSION_STATE = 'canvas.read_session_state';

/** One document as `get_ui_state` lists it. */
export interface SessionStateDocument {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly author: string;
  readonly pinned: boolean;
  readonly active: boolean;
}

/** What the inner read answers: no canvas in this process, or the table. */
export type SessionStateRead =
  | { readonly kind: 'no-canvas' }
  | {
      readonly kind: 'state';
      readonly viewers: number;
      readonly documents: readonly SessionStateDocument[];
    };

/**
 * Read the calling session's canvas table.
 *
 * @param sessionId - The calling session, from the verified context.
 */
function readSessionState(sessionId: string): SessionStateRead {
  const canvas = peekCanvasService();
  if (!canvas) return { kind: 'no-canvas' };
  const scope = sessionScope(sessionId);
  const documents = canvas.list(scope);
  // The same helper the writer's LRU reads, so "the front document of this
  // view" is one rule over one table rather than two copies that can disagree.
  const frontOfView = frontOfViewIds(documents);
  return {
    kind: 'state',
    viewers: canvas.viewers(scope),
    documents: documents.map((document) => ({
      id: document.id,
      type: document.contentType,
      title: document.title,
      author: document.authorId,
      pinned: document.pinned,
      active: frontOfView.has(document.id),
    })),
  };
}

/** `canvas.read_session_state`: the browser seat's read of its own session's table. */
export const readSessionStateCapability = defineCapability({
  id: READ_SESSION_STATE,
  title: 'Read the calling session’s canvas table',
  description:
    'Internal: the browser seat’s read of its own session’s canvas. ' +
    'Reached only from inside get_ui_state.',
  tier: 'observe',
  area: null,
  areaNote: "the agent's own window seat, read for get_ui_state",
  input: z.object({}),
  output: z.unknown(),
  surfaces: {},
  invoke: async (_deps, _input, context) => {
    // Only the tools port sets `subCallOf`; no surface copies it from a request (§5.11).
    if (context.subCallOf === undefined) {
      throw new CapabilityToolError({
        code: 'INTERNAL_CAPABILITY',
        error: `${READ_SESSION_STATE} is reached only from inside another DorkOS tool.`,
      });
    }
    if (context.sessionId === undefined) return { kind: 'no-canvas' };
    return readSessionState(context.sessionId);
  },
});

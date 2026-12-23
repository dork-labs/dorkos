/**
 * The canvas half of the browser seat's `read_canvas_document` (spec
 * `computer-side-starts-alone` §5.11): an internal capability, with no MCP, CLI
 * or HTTP surface, that the browser seat reaches only as an inner call through
 * the tools port.
 *
 * It reads one document off the calling session's canvas: its row, the folder
 * its file or page resolves in, and, for a file document, the file's text off
 * disk through the same boundary check and byte cap as the file route. The
 * session is the verified context's, never an argument. It also names the read
 * mark the outer tool's answer carries (fewer-asks §6), as plain data, because
 * a mark does not survive the port.
 *
 * @module services/canvas/seat/session-document-capability
 */
import { z } from 'zod';
import type { CanvasDocument } from '@dorkos/shared/room-schemas';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { canvasReadMark } from '../canvas-read-marks.js';
import {
  SESSION_AGENT_AUTHOR,
  canvasSourcePath,
  peekCanvasService,
  readCanvasFileText,
  sessionScope,
} from '../index.js';
import { readSessionStateCapability } from './session-state-capability.js';

/** The internal capability's id. */
export const READ_SESSION_DOCUMENT = 'canvas.read_session_document';

/** The tool the read mark names: the outer tool the agent called. */
const OUTER_TOOL = 'ui.read_canvas_document';

/**
 * What the inner read answers: no canvas, no such document, or the document.
 * `file` is set for a file document; `tree` is the folder its file or page
 * resolves in, when the row records one.
 */
export type SessionDocumentRead =
  | { readonly kind: 'no-canvas' }
  | { readonly kind: 'missing' }
  | {
      readonly kind: 'document';
      readonly document: CanvasDocument;
      readonly tree: string | null;
      readonly file?: Awaited<ReturnType<typeof readCanvasFileText>>;
      readonly readMark: ReturnType<typeof canvasReadMark>;
    };

/**
 * Read one document off the calling session's canvas.
 *
 * @param documentId - The document.
 * @param sessionId - The calling session, from the verified context.
 */
async function readSessionDocument(
  documentId: string,
  sessionId: string
): Promise<SessionDocumentRead> {
  const canvas = peekCanvasService();
  if (!canvas) return { kind: 'no-canvas' };
  const scope = sessionScope(sessionId);
  const document = canvas.get(scope, documentId);
  if (!document) return { kind: 'missing' };
  const tree = canvas.resolvedTreeOf(scope, document.id);
  const filePath = canvasSourcePath(document.content);
  const readMark = canvasReadMark(document, SESSION_AGENT_AUTHOR, OUTER_TOOL);
  if (filePath === null) return { kind: 'document', document, tree, readMark };
  const file = await readCanvasFileText(tree, filePath, { documentPath: filePath });
  return { kind: 'document', document, tree, file, readMark };
}

const readSessionDocumentCapability = defineCapability({
  id: READ_SESSION_DOCUMENT,
  title: 'Read a document on the calling session’s canvas',
  description:
    'Internal: the browser seat’s read of one document on its own session’s canvas. ' +
    'Reached only from inside read_canvas_document.',
  tier: 'observe',
  area: null,
  areaNote: "the agent's own window seat, read for read_canvas_document",
  input: z.object({ documentId: z.string().min(1) }),
  output: z.unknown(),
  surfaces: {},
  invoke: async (_deps, input, context) => {
    // Only the tools port sets `subCallOf`; no surface copies it from a request (§5.11).
    if (context.subCallOf === undefined) {
      throw new CapabilityToolError({
        code: 'INTERNAL_CAPABILITY',
        error: `${READ_SESSION_DOCUMENT} is reached only from inside another DorkOS tool.`,
      });
    }
    if (context.sessionId === undefined) return { kind: 'no-canvas' };
    return readSessionDocument(input.documentId, context.sessionId);
  },
});

/** The canvas's internal capabilities for the browser seat (§5.11). */
export const canvasSeatDomain: CapabilityDomain = {
  name: 'canvas',
  assertDeps: () => undefined,
  capabilities: [readSessionDocumentCapability, readSessionStateCapability],
};

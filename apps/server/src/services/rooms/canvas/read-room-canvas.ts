/**
 * What `rooms.read_canvas` answers with (moved out of `room-capabilities.ts`, which keeps the
 * capability).
 *
 * It marks the reader's turn itself (`self` in `DORKOS_TOOL_READS`), with the sources of the
 * documents it returned, by the room-read rule (`room-canvas-sources.ts`). The list passes on every
 * document's: a title is whoever wrote the document's words.
 *
 * @module services/rooms/canvas/read-room-canvas
 */
import { sanitizeIdentity } from '@dorkos/shared/untrusted-text';
import type { CanvasDocument } from '@dorkos/shared/room-schemas';
import { canvasSourcePath, readCanvasFileText, type CanvasFileText } from '../../canvas/index.js';
import {
  markCallerTurnWithSources,
  type CallerTurn,
} from '../../core/capabilities/mark-caller-turn.js';
import { roomCanvasSources } from './room-canvas-sources.js';
import { RoomError } from '../room-errors.js';
import type { RoomService } from '../room-service.js';
import type { callerViewer } from '../service/room-caller-author.js';
import { defuseFile, defuseUntrusted, UNTRUSTED_NOTE } from '../service/room-entry-projection.js';

const TOOL = 'rooms.read_canvas';

/**
 * What `read_canvas` answers with — the list, or one document under the §8.1
 * reader rule — tagged with where its words came from.
 *
 * **The rule, stated once and enforced here:** a canvas document never lets a
 * member read a tree they could not already read. Otherwise "open a document"
 * would be a cross-tree read primitive with a friendlier name. So a document
 * whose file lives somewhere this reader cannot reach comes back as its
 * metadata plus one plain sentence, and never as content — checked on the
 * READER at read time, so it holds for a member who joined after the document
 * was opened.
 *
 * Membership is asked first, by the service, and refuses a non-member exactly as
 * it refuses a room that does not exist.
 *
 * @param rooms - The rooms service.
 * @param input - The room, and the document when one was named.
 * @param called - Who is asking, resolved server-side, with their room viewer.
 * @param caller - The verified call: the turn its read marks, and where it is working.
 * @returns The list, or the document.
 */
export async function readRoomCanvas(
  rooms: RoomService,
  input: { roomId: string; documentId?: string },
  called: ReturnType<typeof callerViewer>,
  caller: CallerTurn & { cwd?: string }
): Promise<unknown> {
  const marked = (documents: readonly CanvasDocument[]) =>
    markCallerTurnWithSources(
      caller,
      roomCanvasSources(rooms, input.roomId, documents, called.author.id, TOOL),
      'rooms.read_canvas'
    );
  // Membership, asked the same way every other read here asks it.
  rooms.requireMembership(input.roomId, called.viewer);
  const canvas = rooms.canvas;
  if (input.documentId === undefined) {
    const documents = canvas.list(input.roomId);
    const list = {
      note: UNTRUSTED_NOTE,
      viewers: canvas.viewers(input.roomId),
      documents: documents.map((document) => ({
        documentId: document.id,
        type: document.contentType,
        title: sanitizeIdentity(document.title) ?? 'Untitled',
        author: authorLabel(rooms, document.authorId),
        pinned: document.pinned,
        lastChangedAt: document.lastTouchedAt,
      })),
    };
    marked(documents);
    return list;
  }
  const document = canvas.get(input.roomId, input.documentId);
  if (!document) {
    throw new RoomError('CANVAS_DOCUMENT_NOT_FOUND', 'No such document on this room’s canvas');
  }
  const answer = await readOneDocument(rooms, input.roomId, document, called, caller.cwd);
  marked([document]);
  return answer;
}

/**
 * One document's answer, under the reader rule above.
 *
 * @param rooms - The rooms service.
 * @param roomId - The room.
 * @param document - The document, found on this room's canvas.
 * @param called - Who is asking.
 * @param callerCwd - Where they are working, when the surface carries it.
 */
async function readOneDocument(
  rooms: RoomService,
  roomId: string,
  document: CanvasDocument,
  called: ReturnType<typeof callerViewer>,
  callerCwd: string | undefined
): Promise<object> {
  const canvas = rooms.canvas;
  // **The agent's face goes on the tab here, and only from here** (§9.4, E16a).
  // It is a consequence of a turn that is really running really reading this
  // document — not of anything the model chose to say — so it is gated on a live
  // claim, and it is taken off again when that turn ends. An agent reading the
  // canvas with no turn in hand (a person driving it from a shell, an external
  // MCP client) shows nothing, which is right: nobody is waiting on it.
  if (rooms.activeTurn(roomId, called.author.id)) {
    canvas.noteAgentRead(roomId, called.author.id, document.id);
  }
  const metadata = {
    note: UNTRUSTED_NOTE,
    documentId: document.id,
    type: document.contentType,
    title: sanitizeIdentity(document.title) ?? 'Untitled',
    author: authorLabel(rooms, document.authorId),
    pinned: document.pinned,
    ...(document.treeKind !== undefined
      ? { tree: document.treeKind, aheadOfMain: document.aheadOfMain ?? null }
      : {}),
    openedAt: document.openedAt,
    lastChangedAt: document.lastTouchedAt,
  };
  if (!canvas.mayReadContent(document, callerCwd)) {
    return {
      ...metadata,
      content: null,
      reason:
        `This file is in ${metadata.author}'s project, which you cannot read from here. ` +
        'Ask them to share it, or open your own copy.',
    };
  }
  // **A file document is read off DISK, not out of the row** (spec §7). The row
  // records which file this tab is, and the file has very likely changed since
  // it was opened — handing back the blob would answer with the past and call it
  // the present. It goes through the same boundary check and the same byte cap
  // the file route uses, so nothing here widens what a caller can reach.
  const filePath = canvasSourcePath(document.content);
  if (filePath !== null) {
    return { ...metadata, ...defuseFile(await readFileBacked(rooms, document, filePath)) };
  }
  return { ...metadata, content: defuseUntrusted(document.content) };
}

/**
 * Read a file-backed room canvas document's CURRENT text, in the directory the
 * ROW recorded, never one derived here: the boundary the check ran against at
 * open time is the one it runs against now. A `session:` document cannot reach
 * this path, since `read_canvas` resolves its room first, so a null room id is a
 * wiring fault answered as a plain sentence.
 *
 * @param rooms - The rooms service, for the directory the row recorded.
 * @param document - The document.
 * @param filePath - The path the document names.
 * @returns `content` and, on any refusal, the sentence saying why there is none.
 */
async function readFileBacked(
  rooms: RoomService,
  document: CanvasDocument,
  filePath: string
): Promise<CanvasFileText> {
  const cwd =
    document.roomId === null ? null : rooms.canvas.resolvedTreeOf(document.roomId, document.id);
  return readCanvasFileText(cwd, filePath, { roomId: document.roomId, documentId: document.id });
}

/**
 * How a member is named in a canvas answer — their handle when they have one.
 *
 * Sanitized like every other label this seam hands back: it lands in text
 * another model reads.
 *
 * @param rooms - The rooms service, for its author registry.
 * @param authorId - The member to name.
 * @returns A short label.
 */
function authorLabel(rooms: RoomService, authorId: string): string {
  const author = rooms.authorRegistry.getById(authorId);
  const name = author?.handle ?? rooms.nameForAgents(authorId);
  return (name ? sanitizeIdentity(name) : undefined) ?? 'Somebody';
}

/**
 * What `rooms.read_canvas` answers with (moved out of `room-capabilities.ts`, which keeps the
 * capability).
 *
 * It marks the reader's turn itself (`self` in `DORKOS_TOOL_READS`) with the sources of the
 * documents it returned, by the room-read rule (spec `fewer-asks` §8.2.1, as
 * `service/room-read-sources.ts` judges posts): a room's canvas is its members' words, so a read
 * passes on the room's sources ({@link roomCanvasPassedOn}). The list passes on every document's: a
 * title is whoever wrote the document's words.
 *
 * - A document whose words came from outside carries that source, in any room: a page (web), an
 *   app's screen (that server), a picture from the web, a file in temp, Downloads or a room's
 *   attachments (`canvas/canvas-read-marks.ts`, {@link canvasContentSource}). A kind the canvas
 *   does not know is unknown.
 * - A document a mini app opened is the app's words: the room's stranger source.
 * - The reader's own words, every version written from its own chats that held none, pass on
 *   nothing in any room; never a file's, whose text is read off disk now.
 * - Any other document in a room anyone outside the team is in, or an archived one, passes on the
 *   room's stranger source.
 * - In a team-only room a document is judged by who wrote its current version, as a post is: the
 *   owner's words pass on nothing; an agent the owner made passes on its writing chat's sources
 *   (nothing when it held none, unknown when they were not recorded); anyone else, member now or
 *   not, passes on the room's stranger source.
 *
 * A room whose team cannot be read, or a check that throws, is unknown: never clean.
 *
 * @module services/rooms/canvas/read-room-canvas
 */
import { sanitizeIdentity } from '@dorkos/shared/untrusted-text';
import type { CanvasDocument } from '@dorkos/shared/room-schemas';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { PassedOn } from '../../core/capabilities/mark-caller-turn.js';
import {
  canvasContentSource,
  canvasOwnCleanWords,
  canvasRecordedWrite,
  canvasSourcePath,
  readCanvasFileText,
  type CanvasFileText,
} from '../../canvas/index.js';
import { RoomError } from '../room-errors.js';
import type { RoomService } from '../room-service.js';
import type { RoomFilesService } from '../repo/room-files.js';
import type { CanvasDiffReviewDeps } from './canvas-diff-review.js';
import type { callerViewer } from '../service/room-caller-author.js';
import { defuseFile, defuseUntrusted, UNTRUSTED_NOTE } from '../service/room-entry-projection.js';
import { markCanvasRead } from '../service/room-read-marks.js';
import { passedOnTogether } from '../service/room-read-sources.js';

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
  caller: Parameters<typeof markCanvasRead>[0] & { cwd?: string }
): Promise<unknown> {
  const marked = (documents: readonly CanvasDocument[]) =>
    markCanvasRead(caller, roomCanvasPassedOn(rooms, input.roomId, documents, called.author.id));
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

/** A room's stranger source: never one connected account's, so it always asks. */
const ROOM: ReadMarkSource = Object.freeze({ kind: 'room', tool: 'rooms' });

/** Words whose source nobody kept, or a room nobody could judge. */
const UNKNOWN: ReadMarkSource = Object.freeze({ kind: 'unknown', tool: 'rooms' });

/** Who is the team in a team-only room now, `null` when it is not one, `undefined` unreadable. */
function teamOf(rooms: RoomService, roomId: string) {
  try {
    return rooms.teamForReads(roomId);
  } catch {
    return undefined;
  }
}

/** A document as the read judges it. */
type JudgedDocument = Pick<
  CanvasDocument,
  'scope' | 'id' | 'rev' | 'content' | 'openedBy' | 'lastTouchedBy'
>;

/** Whether a document's words are its writer's, not a page's, a file's, an app's or a kind unknown. */
function isWritersWords(rooms: RoomService, roomId: string, document: JudgedDocument): boolean {
  if (document.openedBy !== undefined) return false;
  const folder = rooms.canvas.resolvedTreeOf(roomId, document.id);
  const content = canvasContentSource(document, TOOL, folder);
  return content.from === 'writer' && !content.file;
}

/** The sources one document passes on. */
function documentSources(
  rooms: RoomService,
  roomId: string,
  document: JudgedDocument,
  reader: string,
  team: ((authorId: string) => boolean) | null | undefined
): readonly ReadMarkSource[] {
  // A relative path is judged in the tree the row resolved it against, as its read reads it.
  const folder = rooms.canvas.resolvedTreeOf(roomId, document.id);
  const content = canvasContentSource(document, TOOL, folder);
  if (content.from === 'outside') return [content.source];
  if (document.openedBy !== undefined) return [ROOM];
  const recorded = canvasRecordedWrite(document);
  // A file's text is read off disk now, so it is never the reader's own words written clean.
  if (!content.file && canvasOwnCleanWords(document, reader)) return [];
  if (team === undefined) return [UNKNOWN];
  if (team === null) return [ROOM];
  const writer = recorded?.writer ?? document.lastTouchedBy;
  // The team is the owner and the agents the owner made (`roomTeamOf`): any other writer is outside.
  if (!team(writer)) return [ROOM];
  if (rooms.authorRegistry.getMany([writer]).get(writer)?.kind !== 'agent') return [];
  // A version no write recorded (one from before a restart) kept no sources.
  return recorded?.sources ?? [UNKNOWN];
}

/**
 * The sources of the documents a canvas read returned, one of each, and what the chats that wrote
 * them kept in their saved records, which speaks for a source this process no longer knows.
 *
 * @param rooms - The rooms service, for who is the team and its author records.
 * @param roomId - The room whose canvas was read.
 * @param documents - The documents whose words the read returned.
 * @param reader - The reader's author id in that room.
 * @internal Exported for testing.
 */
export function roomCanvasPassedOn(
  rooms: RoomService,
  roomId: string,
  documents: readonly JudgedDocument[],
  reader: string
): PassedOn {
  try {
    const team = teamOf(rooms, roomId);
    return passedOnTogether(
      documents.map((document) => {
        const saved = canvasRecordedWrite(document)?.saved;
        // Only for the writer's words: a document's own content is judged for what it is.
        const spokenFor = saved !== undefined && isWritersWords(rooms, roomId, document);
        const sources = documentSources(rooms, roomId, document, reader, team);
        return {
          sources: sources.map((source) => ({
            source,
            carried: spokenFor && source.kind === 'unknown' ? ('recorded' as const) : true,
          })),
          saved: saved ?? [],
        };
      })
    );
  } catch {
    return { sources: [{ source: UNKNOWN, carried: true }], saved: [] };
  }
}

/**
 * What the worktree-diff review reads through (`canvas-diff-review.ts`), from the room's own
 * services: shared by `rooms.read_canvas_diff` and `rooms.update_canvas_diff`,
 * so the read and the write see one table. Here because this module already reads a document's
 * source path.
 *
 * The document is what the table holds, not what the review wants: the "this is not a review"
 * refusal belongs with the rule, in the module that owns it.
 *
 * @param services - The room service, its files and where it keeps working copies.
 * @param services.rooms - The canvas table and the trees its documents were resolved against.
 * @param services.files - The room's own `main`.
 * @param services.worktreesPath - Where a room keeps its members' working copies, or `null`.
 */
export function canvasDiffReviewDeps(services: {
  rooms: Pick<RoomService, 'canvas'>;
  files: () => Pick<RoomFilesService, 'read'>;
  worktreesPath: (roomId: string) => string | null;
}): CanvasDiffReviewDeps {
  const { rooms, files, worktreesPath } = services;
  return {
    document: (roomId, documentId) => {
      const document = rooms.canvas.get(roomId, documentId);
      if (!document) return null;
      return {
        contentType: document.content.type,
        sourcePath: canvasSourcePath(document.content) ?? '',
      };
    },
    resolvedTree: (roomId, documentId) => rooms.canvas.resolvedTreeOf(roomId, documentId),
    worktreesPath,
    mainCopy: async (roomId, sourcePath) => {
      try {
        const file = await files().read(roomId, sourcePath);
        return file.body.kind === 'text' ? file.body.text : null;
      } catch {
        // `main` does not have this file, which is the ordinary case for work that ADDS one.
        // The caller draws it against an empty base.
        return null;
      }
    },
  };
}

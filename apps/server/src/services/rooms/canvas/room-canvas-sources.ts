/**
 * Where the words a `rooms.read_canvas` read returned came from (the room-read rule, spec
 * `fewer-asks` §8.2.1, as `service/room-read-sources.ts` judges posts): a room's canvas is its
 * members' words, so a read passes on the room's sources, and the turn that read it is marked from
 * them alone.
 *
 * - A document whose words came from outside carries that source, in any room: a page (web), an
 *   app's screen (that server), a picture from the web, a file in temp, Downloads or a room's
 *   attachments (`canvas/canvas-read-marks.ts`, {@link canvasContentSource}). A kind the canvas
 *   does not know is unknown.
 * - A document a mini app opened is the app's words: the room's stranger source.
 * - The reader's own words, its current version written from a chat that held none, pass on
 *   nothing in any room, as they always have.
 * - Any other document in a room anyone outside the team is in, or an archived one, passes on the
 *   room's stranger source.
 * - In a team-only room a document is judged by who wrote its current version, as a post is: the
 *   owner's words pass on nothing; an agent the owner made passes on its writing chat's sources
 *   (nothing when it held none, unknown when they were not recorded); anyone else, member now or
 *   not, passes on the room's stranger source.
 *
 * A room whose team cannot be read, or a check that throws, is unknown: never clean.
 *
 * @module services/rooms/canvas/room-canvas-sources
 */
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { CanvasDocument } from '@dorkos/shared/room-schemas';
import { canvasContentSource, canvasRecordedWrite } from '../../canvas/index.js';
import type { RoomService } from '../room-service.js';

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
type ReadDocument = Pick<
  CanvasDocument,
  'scope' | 'id' | 'rev' | 'content' | 'openedBy' | 'lastTouchedBy'
>;

/** The sources one document passes on. */
function documentSources(
  rooms: RoomService,
  document: ReadDocument,
  reader: string,
  team: ((authorId: string) => boolean) | null | undefined,
  tool: string
): readonly ReadMarkSource[] {
  const content = canvasContentSource(document, tool);
  if (content.from === 'outside') return [content.source];
  if (document.openedBy !== undefined) return [ROOM];
  const recorded = canvasRecordedWrite(document);
  if (recorded?.writer === reader && recorded.sources?.length === 0) return [];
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
 * The sources of the documents a canvas read returned, one of each.
 *
 * @param rooms - The rooms service, for who is the team and its author records.
 * @param roomId - The room whose canvas was read.
 * @param documents - The documents whose words the read returned.
 * @param reader - The reader's author id in that room.
 * @param tool - The read, for the sources it names.
 */
export function roomCanvasSources(
  rooms: RoomService,
  roomId: string,
  documents: readonly ReadDocument[],
  reader: string,
  tool: string
): readonly ReadMarkSource[] {
  try {
    const team = teamOf(rooms, roomId);
    const sources = documents.flatMap((document) =>
      documentSources(rooms, document, reader, team, tool)
    );
    return [...new Map(sources.map((source) => [JSON.stringify(source), source])).values()];
  } catch {
    return [UNKNOWN];
  }
}

/**
 * The membership family keeps an author id (member checks G8a PR 5, the architect's and
 * Security's ruling): membership is a fact about an author, not a power of a viewer. So every id
 * handed to it must be a viewer's own author, never an id from a request, a body or a header.
 * This row lists every call inside the rooms with where its id comes from; a new call, or a
 * call whose id changes, turns it red, and its source is then read before it is added here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOMS = fileURLToPath(new URL('../', import.meta.url));

/** Every non-test source file under `services/rooms/`, as a path from there. */
function sources(dir = ''): string[] {
  return readdirSync(`${ROOMS}${dir}`, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(`${path}/`);
    return /\.ts$/u.test(entry.name) && !/\.test\.ts$/u.test(entry.name) ? [path] : [];
  });
}

/** The facade's viewer, handed down: a `RoomService` method that takes a `RoomViewer`. */
const FACADE = 'the facade viewer’s authorId';
/** The author the room route door's ladder resolved, the one its viewer is made for. */
const ROUTE = 'the route door’s author, its viewer’s authorId';

/** Each call of the family on `visibility` with a bare id, and where that id comes from. */
const ID_SOURCES: Readonly<Record<string, string>> = {
  'canvas/room-canvas-service.ts requireMembership(roomId, authorId) #1': `${ROUTE} (ui-control's targeted apply: the author its viewer is made for)`,
  'canvas/room-canvas-service.ts requireMembership(roomId, authorId) #2': `${ROUTE} (POST /:id/canvas/viewing)`,
  'canvas/room-canvas-service.ts requireMembership(roomId, authorId) #3': `${ROUTE} (the canvas writes)`,
  'follow/room-follow-service.ts requireMembership(roomId, followerId) #1': `${ROUTE} (PUT /:id/follow)`,
  'follow/room-follow-service.ts requireMembership(roomId, leaderId) #1':
    'the leader a follow names: a yes/no fact, after the follower passed (Security)',
  'follow/room-follow-service.ts requireMembership(roomId, leaderId) #2': `${ROUTE} (POST /:id/follow/view: the leader is the caller)`,
  'manage/room-member-directory.ts requireMemberRoom(roomId, viewerAuthorId) #1': `${FACADE} (describeRoom)`,
  'manage/room-updates.ts requireMemberRoom(roomId, viewer.authorId) #1': `${FACADE} (archiveRoomFromTool)`,
  'messages/room-reads.ts requireHistoryFloor(roomId, viewerAuthorId) #1': `${FACADE} (readHistory)`,
  'messages/room-reads.ts requireHistoryFloor(roomId, viewerAuthorId) #2': `${FACADE} (readEntry)`,
  'messages/room-reads.ts requireHistoryFloor(roomId, viewerAuthorId) #3': `${FACADE} (exportRoom)`,
  'messages/room-search.ts requireHistoryFloor(roomId, viewerAuthorId) #1': `${FACADE} (searchHistory)`,
  'room-service.ts requireMembership(roomId, viewer.authorId) #1': FACADE,
  'room-service.ts assertCanReadFiles(roomId, viewer.authorId) #1': FACADE,
  'room-service.ts assertCanWriteFiles(roomId, viewer.authorId) #1': FACADE,
  'service/room-collaborators.ts requireMembership(roomId, authorId) #1':
    'the audiences’ gate, which room-core calls with viewer.authorId',
};

describe('the ids the membership family is handed', () => {
  it('come from a viewer’s own author at every call, the follow leader aside', () => {
    // Purpose: fails if a call of the family appears, or takes an id from somewhere else.
    const calls =
      /\bvisibility\.(requireMembership|requireHistoryFloor|requireMemberRoom|assertCanReadFiles|assertCanWriteFiles)\(\s*([^,()]+),\s*([\w.]+)\s*\)/gu;
    const seen = new Map<string, number>();
    const found: string[] = [];
    for (const path of sources()) {
      if (path === 'service/room-visibility.ts') continue;
      for (const [, name, room, id] of readFileSync(`${ROOMS}${path}`, 'utf8').matchAll(calls)) {
        const key = `${path} ${name}(${room!.trim()}, ${id})`;
        const n = (seen.get(key) ?? 0) + 1;
        seen.set(key, n);
        found.push(`${key} #${n}`);
      }
    }
    expect(found.sort()).toEqual(Object.keys(ID_SOURCES).sort());
  });
});

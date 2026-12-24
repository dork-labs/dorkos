/**
 * A room's own files, read on the capability mount (DOR-4978): one folder of
 * `main`, and one file as text. Each was a hand route in `routes/room-files.ts`
 * and answers every caller what that route did.
 *
 * **Gated exactly as reading the room's history is**, through
 * `RoomService.assertCanReadFiles`: a caller who is not on the roster gets the
 * `ROOM_NOT_FOUND` a room that does not exist gets, and a member agent may
 * read. Membership is asked before "does this room have files", so nobody
 * learns which rooms are project rooms by probing ids. Both resolve the room
 * routes' own caller first (`http.roomCaller`), then check the query, as the
 * hand routes did: an unverifiable agent token answers 401 before a malformed
 * query answers 400.
 *
 * Both serve `main`'s commit, never the checkout on disk.
 *
 * @module services/rooms/doors/room-file-read-doors
 */
import { z } from 'zod';
import {
  RoomFileContentQuerySchema,
  RoomFileContentResponseSchema,
  RoomFileListResponseSchema,
  RoomFilesQuerySchema,
} from '@dorkos/shared/room-files';
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { getRoomFilesService } from '../index.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import { roomCallerOf } from './room-door-caller.js';

/** `:id` on both reads: the room, by its id. */
const roomId = z.string().describe('The room, by its id.');

/** What both reads may refuse past the caller, as the hand routes documented it. */
const FILE_READ_ERRORS = {
  404: {
    description:
      'No such room, or the caller is not a member of it (`room_not_found`), the same answer for both; or no such path in the commit (`room_file_not_found`).',
  },
  409: {
    description:
      'The room has no files of its own, or room files are switched off on this install (`room_has_no_repo`); or this machine has no git (`room_repo_git_unavailable`).',
  },
} as const;

/** The room file reads, composed beside the rooms domain wherever it is. */
export const roomFileReadDoors = [
  defineCapability({
    id: 'rooms.list_files',
    title: "List one folder of a room's own files",
    description:
      "Serves the room's git repo **as of the commit `main` points at**, never the checkout on disk, so a half-written edit or a merge in flight is not something a reader can see. `commit` says which snapshot this listing is. `path` is a folder relative to the repo root and defaults to it; `..`, an absolute path, a backslash, a control character, a doubled slash and leading or trailing whitespace are refused (400) before git is asked anything. **The server never rewrites a path**, so every `path` in a listing can be handed straight to the content route. Folders come first, then files, each in code-unit order. Each entry carries the last commit that touched it from one bounded walk of the room's history; `lastCommit: null` means \"not known here\". A symlink is listed as a `symlink` and never followed. Filenames, commit subjects and author names are written by the room's members: render them as untrusted text.",
    tier: 'observe',
    area: null,
    areaNote: 'reading',
    input: RoomFilesQuerySchema.extend({ roomId }),
    output: RoomFileListResponseSchema,
    surfaces: {
      http: {
        method: 'get',
        path: '/api/rooms/{id}/files',
        params: { id: 'roomId' },
        roomCaller: true,
      },
    },
    httpErrors: {
      400: {
        description:
          'The path could have meant somewhere else (`room_file_path_invalid`), or names something that is not a folder (`room_file_not_readable`).',
      },
      ...FILE_READ_ERRORS,
    },
    invoke: async (deps, input, context) => {
      const caller = roomCallerOf(context, 'rooms.list_files');
      requireRoomDeps(deps).assertCanReadFiles(input.roomId, caller.viewer());
      return getRoomFilesService().list(input.roomId, input.path);
    },
  }),
  defineCapability({
    id: 'rooms.read_file',
    title: "Read one file from a room's files",
    description:
      'Gated identically to `GET /api/rooms/{id}/files`, and read from the same commit. The file is named by the `path` query parameter, because a repo path holds slashes. **Three honest answers**: `text` carries the contents exactly as committed; `binary` is a file with a `NUL` byte in it, whose bytes are never decoded into a string; `too-large` is a file over `rooms.repo.maxFileBytes`, checked against the size git already knows. `size` is always the real size. A folder, a symlink and a submodule are each refused 400 `room_file_not_readable`, so a link in the tree naming a path outside the room cannot be read through this. The contents are member-written: render them as untrusted text.',
    tier: 'observe',
    area: null,
    areaNote: 'reading',
    input: RoomFileContentQuerySchema.extend({ roomId }),
    output: RoomFileContentResponseSchema,
    surfaces: {
      http: {
        method: 'get',
        path: '/api/rooms/{id}/files/content',
        params: { id: 'roomId' },
        roomCaller: true,
      },
    },
    httpErrors: {
      400: {
        description:
          'The path could have meant somewhere else (`room_file_path_invalid`), or names a folder, a link or another repository (`room_file_not_readable`).',
      },
      ...FILE_READ_ERRORS,
    },
    invoke: async (deps, input, context) => {
      const caller = roomCallerOf(context, 'rooms.read_file');
      requireRoomDeps(deps).assertCanReadFiles(input.roomId, caller.viewer());
      return getRoomFilesService().read(input.roomId, input.path);
    },
  }),
];

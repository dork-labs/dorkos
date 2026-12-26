/**
 * A person changing a room's own files, on the capability mount:
 *
 * | Capability                          | Path                                         |
 * | ----------------------------------- | -------------------------------------------- |
 * | `rooms.save_file`                   | `PUT /api/rooms/{id}/files/content`          |
 * | `rooms.update_file`                 | `PATCH /api/rooms/{id}/files`                |
 * | `rooms.delete_file`                 | `DELETE /api/rooms/{id}/files`               |
 * | `rooms.create_file_from_attachment` | `POST /api/rooms/{id}/files/from-attachment` |
 * | `rooms.repair_files`                | `POST /api/rooms/{id}/repo/main/repair`      |
 *
 * Each was a hand route in `routes/room-files.ts` and answers every caller what
 * that route did. Uploading stays there: a multipart body is not JSON.
 *
 * **The hand routes' order, kept.** The room routes' own caller first
 * (`http.roomCaller`), so an unverifiable agent token answers 401 before a
 * malformed body answers 400. Then the input, then the room: a caller who is
 * not on the roster gets the `404 room_not_found` an unknown room gets, and
 * only then is an agent told it is a person's (`403`).
 *
 * **Never from the network**, as before: the central network list refuses a
 * write to these paths before routing (`file-writes` in
 * `services/core/auth/sessions/network-level.ts`), and no capability here
 * declares a network mode, so `/invoke` refuses it too.
 *
 * **Audit:** each call leaves one row naming the actor and the room, a refused
 * call too, through the room controls' writer (`deps.roomControlAudit`). Never
 * a file's name or content, and no error's own words
 * (`repo/room-write-refusals.ts`).
 *
 * @module services/rooms/doors/room-file-write-doors
 */
import { z } from 'zod';
import {
  RoomFileChangeResponseSchema,
  RoomFileConflictResponseSchema,
  RoomFileDeleteRequestSchema,
  RoomFileFromAttachmentRequestSchema,
  RoomFileMoveRequestSchema,
  RoomFileSaveRequestSchema,
  RoomFileSaveResponseSchema,
  type RoomFileChangeResponse,
} from '@dorkos/shared/room-files';
import { ProblemSchema } from '@dorkos/shared/problem';
import { RoomMainRepairRequestSchema, RoomMainRepairResultSchema } from '@dorkos/shared/room-repo';
import {
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import {
  getAttachmentRowStore,
  getRoomAttachmentStore,
  getRoomFileEditor,
  getRoomRepoService,
} from '../index.js';
import { InvalidRoomAttachmentIdError } from '../attachments/room-attachment-store.js';
import { recordedRoomWrite, type RoomWriteRow } from '../manage/room-control-capabilities.js';
import type { RoomFileActor, RoomFileChangeOutcome } from '../repo/room-file-editor.js';
import { refusingSafely, RoomFileChangedError } from '../repo/room-write-refusals.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import { RoomError } from '../room-errors.js';
import { roomCallerOf } from './room-door-caller.js';

/** `:id` on every write: the room, by its id. */
const roomId = z.string().describe('The room, by its id.');

/** What every write here shares: no permission area, because the room refuses an agent itself. */
const FILE_WRITE = {
  tier: 'act',
  area: null,
  areaNote: 'a person’s own room; the room refuses an agent itself',
} as const;

/** What the three writes that answer a {@link RoomFileChangeResponse} may refuse. */
const FILE_CHANGE_ERRORS = {
  400: {
    description:
      'A path that could mean somewhere else, names the room’s own git directory, or puts a file inside a file (`room_file_path_invalid`); something that is not a file where a file was meant, or a name that differs only in capitals from one the room has (`room_file_not_readable`).',
  },
  403: {
    description: 'The caller is an agent; only people change a room’s files (`person_only`).',
  },
  404: {
    description:
      'No such room, or the caller is not a member of it (`room_not_found`), the same answer for both; or no such file or folder (`room_file_not_found`).',
  },
  409: {
    description:
      'A path changed since the person read it: `file_changed`, the ONLY code that carries `conflict`. Or the room already holds that path (`room_file_exists`, naming it), or one of the room-state refusals a save gives (`main_checkout_dirty`, `file_too_large`, `repo_cap_exceeded`, `room_archived`, `room_has_no_repo`, `room_repos_disabled`, `room_repo_git_unavailable`). Switch on `code`.',
    schema: z.union([RoomFileConflictResponseSchema, ProblemSchema]),
  },
} as const;

/** What every file write says about a busy room. */
const BUSY =
  'While another write holds the room’s queue it waits its turn, and is refused 429 `merge_in_flight` if the wait runs out.';

/**
 * Who is changing a room's files, as the file editor needs to know them.
 *
 * `signedIn` is whether a login session made this request: the context names an
 * account only when the session gate proved one, which it does only with login
 * on. It decides whose name the commit carries (spec `agent-home-desk` §7.1).
 */
function fileActor(context: CapabilityHandlerContext, id: string): RoomFileActor {
  return {
    viewer: roomCallerOf(context, id).viewer(),
    signedIn: context.userId !== undefined,
  };
}

/** Run one write, recorded, with only a safe error let out. */
function roomWrite<T>(
  deps: CapabilityDeps,
  id: string,
  row: RoomWriteRow,
  run: () => Promise<T>
): Promise<T> {
  return refusingSafely(id, () => recordedRoomWrite(deps.roomControlAudit, row, run));
}

/** A file change's answer, or the conflict that stopped it as the refusal it is. */
function changed(outcome: RoomFileChangeOutcome): RoomFileChangeResponse {
  if (outcome.status === 'conflict') {
    throw new RoomFileChangedError(
      outcome.conflict,
      'Somebody changed these files after you opened them. Nothing changed.'
    );
  }
  return outcome.result;
}

/** `rooms.save_file`: a person saving one file, as one commit. */
const saveFileDoor = defineCapability({
  ...FILE_WRITE,
  id: 'rooms.save_file',
  title: "Save one of a room's files",
  description: `Writes one file into the room's own copy and commits it, **as one commit authored by the person who saved it**. The file is named in the body rather than the URL, so a save and a read spell a path the same way. **People only**: a member AGENT is refused 403 \`person_only\`, because it has a working copy of its own and \`merge_to_room_main\` to bring work back through. Membership is asked first, so a non-member gets the same 404 an unknown room gets. **Optimistic locking is about the FILE**: \`baseCommit\` is the commit the editor read it at, and the save is refused 409 \`file_changed\` only if THAT PATH changed since, not merely because the room moved on. That refusal carries \`conflict\` (the commit \`main\` is at now, and who last touched the file), which is what a reload / keep-mine choice is drawn from; sending the conflict's own commit back as \`baseCommit\` is how a person overwrites deliberately. Saving text that is byte-for-byte what the file already held commits nothing and answers \`committed: false\`. A save that commits posts one quiet entry in the room (\`body.fileChange\`, \`kind: 'edit'\` or \`'add'\`) that addresses nobody and wakes no agent. With login on, the commit is authored as the signed-in person (\`person-<authorId>@dorkos.local\`); with login off, as the operator. Missing folders above the file are created. **Two ceilings, two answers**: the request body limit is 1 MB, below the default file cap, so a very large save is refused 413 \`request_too_large\` by the request parser, where a save that fits the request and not the room is refused 409 \`file_too_large\`. ${BUSY}`,
  input: RoomFileSaveRequestSchema.extend({ roomId }),
  output: RoomFileSaveResponseSchema,
  surfaces: {
    http: {
      method: 'put',
      path: '/api/rooms/{id}/files/content',
      params: { id: 'roomId' },
      roomCaller: true,
    },
  },
  httpErrors: {
    400: {
      description:
        'The path could have meant somewhere else or names the room’s own git directory (`room_file_path_invalid`), names something that is not a file or differs only in capitals from one the room has (`room_file_not_readable`), or the contents would not be text (`room_file_not_text`).',
    },
    403: {
      description: 'The caller is an agent; only people save a room’s files (`person_only`).',
    },
    404: {
      description:
        'No such room, or the caller is not a member of it (`room_not_found`), the same answer for both.',
    },
    409: {
      description:
        'The file changed while it was being edited (`file_changed`, and ONLY that code carries `conflict`), or the room’s state refused the save (`main_checkout_dirty`, `file_too_large`, `repo_cap_exceeded`, `room_archived`, `room_has_no_repo`, `room_repos_disabled`, `room_repo_git_unavailable`). Switch on `code`, never on the presence of a field.',
      schema: z.union([RoomFileConflictResponseSchema, ProblemSchema]),
    },
    413: {
      description:
        'The request body is over the server’s 1 MB limit (`request_too_large`). That limit is below the room’s own file cap, so a very large save meets this one first.',
    },
  },
  invoke: async (deps, input, context) => {
    const actor = fileActor(context, 'rooms.save_file');
    return roomWrite(
      deps,
      'rooms.save_file',
      {
        action: 'rooms.file_saved',
        operation: 'modify',
        roomId: input.roomId,
        summary: 'Saved one of a room’s files',
      },
      async () => {
        const outcome = await getRoomFileEditor().save(input.roomId, actor, {
          path: input.path,
          baseCommit: input.baseCommit,
          text: input.text,
        });
        if (outcome.status === 'conflict') {
          throw new RoomFileChangedError(
            outcome.conflict,
            'Somebody changed this file while you edited it. Nothing was saved.'
          );
        }
        return outcome.result;
      }
    );
  },
});

/** `rooms.update_file`: rename or move one file or folder, as one commit. */
const updateFileDoor = defineCapability({
  ...FILE_WRITE,
  id: 'rooms.update_file',
  title: "Rename or move one of a room's files or folders",
  description: `One commit, \`Rename <from> to <to>\` (a folder is written with a trailing \`/\`), authored as the person, and one quiet room entry (\`kind: 'rename'\`). \`baseCommit\` is required: every file under \`from\` must be unchanged since it, or 409 \`file_changed\` with the conflict. \`to\` must not exist (409 \`room_file_exists\`); missing folders above it are created, and a folder segment that differs only in capitals from one the room has is refused, naming the real one. A file keeps its executable bit. A link or another repository inside a moved folder is refused rather than carried. A rename that only changes capitals is allowed. ${BUSY}`,
  input: RoomFileMoveRequestSchema.extend({ roomId }),
  output: RoomFileChangeResponseSchema,
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/rooms/{id}/files',
      params: { id: 'roomId' },
      roomCaller: true,
    },
  },
  httpErrors: FILE_CHANGE_ERRORS,
  invoke: async (deps, input, context) => {
    const actor = fileActor(context, 'rooms.update_file');
    return roomWrite(
      deps,
      'rooms.update_file',
      {
        action: 'rooms.file_moved',
        operation: 'modify',
        roomId: input.roomId,
        summary: 'Renamed or moved one of a room’s files',
      },
      async () =>
        changed(
          await getRoomFileEditor().move(input.roomId, actor, {
            from: input.from,
            to: input.to,
            baseCommit: input.baseCommit,
          })
        )
    );
  },
});

/** `rooms.delete_file`: delete one file or folder, as one commit. */
const deleteFileDoor = defineCapability({
  ...FILE_WRITE,
  id: 'rooms.delete_file',
  title: "Delete one of a room's files or folders",
  description: `One commit, \`Delete <path>\` (a folder with a trailing \`/\`), authored as the person, and one quiet room entry (\`kind: 'delete'\`). \`baseCommit\` is required, and every file under \`path\` must be unchanged since it, or 409 \`file_changed\`: nobody deletes a file they have not seen. The room's history keeps what was deleted: it is a commit, so an agent or git can bring it back. \`path\` and \`baseCommit\` ride in the query, since a DELETE body is one proxies may drop. ${BUSY}`,
  input: RoomFileDeleteRequestSchema.extend({ roomId }),
  output: RoomFileChangeResponseSchema,
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/rooms/{id}/files',
      params: { id: 'roomId' },
      roomCaller: true,
    },
  },
  httpErrors: FILE_CHANGE_ERRORS,
  invoke: async (deps, input, context) => {
    const actor = fileActor(context, 'rooms.delete_file');
    return roomWrite(
      deps,
      'rooms.delete_file',
      {
        action: 'rooms.file_deleted',
        operation: 'remove',
        roomId: input.roomId,
        summary: 'Deleted one of a room’s files',
      },
      async () =>
        changed(
          await getRoomFileEditor().remove(input.roomId, actor, {
            path: input.path,
            baseCommit: input.baseCommit,
          })
        )
    );
  },
});

/** The attachments route's own answer: another room's id reads as one that never existed. */
const noSuchAttachment = () => new RoomError('ATTACHMENT_NOT_FOUND', 'No such file.');

/** `rooms.create_file_from_attachment`: keep a chat attachment as one of the room's files. */
const createFileFromAttachmentDoor = defineCapability({
  ...FILE_WRITE,
  id: 'rooms.create_file_from_attachment',
  title: "Keep a chat attachment as one of the room's files",
  description: `Copies a file somebody attached to a message in THIS room into the room's files, under \`name\` (the attachment's own name when omitted) in \`dir\`. One commit, \`Add <path> from the chat\`, authored as the person, and one quiet room entry (\`kind: 'from-attachment'\`). The attachment must be on a posted message in this room: another room's attachment, an unposted upload and an unknown id are all 404 \`attachment_not_found\`, the attachments route's own answer. A name the folder already holds is 409 \`room_file_exists\`. ${BUSY}`,
  input: RoomFileFromAttachmentRequestSchema.extend({ roomId }),
  output: RoomFileChangeResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/files/from-attachment',
      params: { id: 'roomId' },
      roomCaller: true,
    },
  },
  httpErrors: {
    ...FILE_CHANGE_ERRORS,
    404: {
      description:
        'No such room, or the caller is not a member of it (`room_not_found`), or no such attachment on a message in this room (`attachment_not_found`).',
    },
  },
  invoke: async (deps, input, context) => {
    const actor = fileActor(context, 'rooms.create_file_from_attachment');
    const rooms = requireRoomDeps(deps);
    return roomWrite(
      deps,
      'rooms.create_file_from_attachment',
      {
        action: 'rooms.file_kept_from_chat',
        operation: 'create',
        roomId: input.roomId,
        summary: 'Kept a chat attachment as one of a room’s files',
      },
      async () => {
        const editor = getRoomFileEditor();
        // The write gate before the attachment is looked up: a caller who may not
        // change this room's files learns nothing about its attachments.
        editor.assertCanChange(input.roomId, actor);
        const row = getAttachmentRowStore().get(input.roomId, input.attachmentId);
        if (
          !row ||
          row.entryId === null ||
          !rooms.canReadAttachment(input.roomId, actor.viewer, row)
        ) {
          throw noSuchAttachment();
        }
        return changed(
          await editor.saveAttachment(input.roomId, actor, {
            dir: input.dir,
            name: input.name ?? row.name,
            baseCommit: input.baseCommit,
            bytes: await attachmentBytes(input.roomId, row),
          })
        );
      }
    );
  },
});

/** One attachment's bytes, or the answer for none when they are gone or its id is not one. */
async function attachmentBytes(
  room: string,
  row: { id: string; extension: string }
): Promise<Buffer> {
  try {
    const stored = await getRoomAttachmentStore().get(
      room,
      row.id,
      row.extension,
      'application/octet-stream'
    );
    if (!stored) throw noSuchAttachment();
    const chunks: Buffer[] = [];
    for await (const chunk of stored.stream) chunks.push(Buffer.from(chunk as Buffer));
    return Buffer.concat(chunks);
  } catch (err) {
    if (err instanceof InvalidRoomAttachmentIdError) throw noSuchAttachment();
    throw err;
  }
}

/** The shared repair request with its room, which checks the input. */
const CheckedRepair: z.ZodType<{
  roomId: string;
  action: 'commit' | 'discard';
  paths?: string[] | undefined;
}> = z.discriminatedUnion('action', [
  RoomMainRepairRequestSchema.options[0].extend({ roomId }),
  RoomMainRepairRequestSchema.options[1].extend({ roomId }),
]);

/**
 * The repair's input: the shared request checks it, so a refusal's issues are the
 * request's own, and the flat object after it is what the API document describes.
 */
const RepairInput = CheckedRepair.pipe(
  z.object({
    roomId,
    action: z
      .enum(['commit', 'discard'])
      .describe('`commit` keeps every change, as one commit by you; `discard` drops `paths`.'),
    paths: z
      .array(z.string().min(1))
      .min(1)
      .max(500)
      .optional()
      .describe('For `discard`, which needs it: the files to drop, as the status names them.'),
  })
);

/** `rooms.repair_files`: keep or discard changes made to a room's files outside DorkOS. */
const repairFilesDoor = defineCapability({
  ...FILE_WRITE,
  id: 'rooms.repair_files',
  title: 'Deal with changes somebody made outside DorkOS',
  description: `A room’s own copy has one writer and it is DorkOS, so anything uncommitted in it came from outside (a person with a terminal), and while it is there, every merge and every save in the room refuses \`main_checkout_dirty\`. This is the way out. \`{"action":"commit"}\` keeps everything as one commit authored by you; \`{"action":"discard","paths":[…]}\` throws away exactly the files named, and every one of them has to be a path \`GET /api/rooms/{id}/repo/status\` is reporting as changed right now. Anything else is 404, so a screen drawn ten minutes ago cannot delete something that arrived since. Committing keeps work and loses nothing, which is why it needs no list; discarding is the only irreversible act on this surface, which is why it demands one. **Operator-only** (403 \`operator_only\`). A room’s copy that is on some other branch is refused rather than fixed: DorkOS does not check out over work it did not put there. \`clean\` in the answer says whether the room is unstuck: discarding some of the changes and not others leaves it paused. ${BUSY}`,
  input: RepairInput,
  output: RoomMainRepairResultSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/repo/main/repair',
      params: { id: 'roomId' },
      roomCaller: true,
    },
  },
  httpErrors: {
    400: {
      description: 'Neither action was named, or a discard named no files (`invalid_request`).',
    },
    403: {
      description: 'The caller is not the person who owns this install (`operator_only`).',
    },
    404: {
      description:
        'No such room (`room_not_found`), or a named path is not one of the changes waiting (`room_file_not_found`).',
    },
    409: {
      description:
        'The room has no files (`room_has_no_repo`), its copy is on another branch (`main_checkout_dirty`), or room files are switched off (`room_repos_disabled`).',
    },
  },
  invoke: async (deps, input, context) => {
    const viewer = roomCallerOf(context, 'rooms.repair_files').viewer();
    return roomWrite(
      deps,
      'rooms.repair_files',
      {
        action: 'rooms.files_repaired',
        operation: 'modify',
        roomId: input.roomId,
        summary: 'Dealt with changes made to a room’s files outside DorkOS',
      },
      async () =>
        getRoomRepoService().repairMainCheckout(
          input.roomId,
          viewer,
          // The checked input is the request plus its room; this drops the room.
          RoomMainRepairRequestSchema.parse(input)
        )
    );
  },
});

/** A person's writes to a room's own files, composed beside the reads. */
export const roomFileWriteDoors = [
  saveFileDoor,
  updateFileDoor,
  deleteFileDoor,
  createFileFromAttachmentDoor,
  repairFilesDoor,
];

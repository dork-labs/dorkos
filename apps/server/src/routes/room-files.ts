/**
 * A room's own files (spec `project-rooms`, spec `agent-home-desk` §7.1): giving
 * a room files, reading its `main`, a person changing them (a save, an upload,
 * a move, a delete, keeping an attachment), dealing with changes DorkOS did not
 * make, and merging an agent's work.
 *
 * Mounted by `routes/rooms.ts`, so every path here starts at the room. Every
 * route asks who is calling first, through {@link roomRoute}. Listing a folder
 * and reading one file as text are `rooms.list_files` and `rooms.read_file` on
 * the capability mount (DOR-4978, `services/rooms/doors/room-file-read-doors.ts`).
 *
 * @module routes/room-files
 */
import { randomBytes } from 'node:crypto';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import { Hono, type Context } from 'hono';
import {
  ROOM_FILE_CHANGED_CODE,
  ROOM_UPLOAD_FILES_FIELD,
  ROOM_UPLOAD_MAX_FILES,
  RoomFileContentQuerySchema,
  RoomFileDeleteRequestSchema,
  RoomFileFromAttachmentRequestSchema,
  RoomFileMoveRequestSchema,
  RoomFileSaveRequestSchema,
  RoomFileUploadFieldsSchema,
  type RoomFileConflict,
} from '@dorkos/shared/room-files';
import { RoomMainRepairRequestSchema } from '@dorkos/shared/room-repo';
import { MergeRoomRepoRequestSchema } from '@dorkos/shared/room-schemas';
import {
  getAttachmentRowStore,
  getRoomAttachmentStore,
  getRoomFileEditor,
  getRoomFilesService,
  getRoomMergeService,
  getRoomRepoService,
  getRoomService,
  RoomError,
} from '../services/rooms/index.js';
import { announceFilesSetUp } from '../services/rooms/repo/room-setup-capability.js';
import {
  readRoomRepoConfig,
  ROOM_REPO_EXISTS_CODE,
  type RoomFileActor,
} from '../services/rooms/repo/index.js';
import { InvalidRoomAttachmentIdError } from '../services/rooms/attachments/room-attachment-store.js';
import { describeBytes } from '../services/rooms/repo/room-file-ops.js';
import type { ApiEnv } from '../http/api-chain.js';
import type { RoomViewer } from '../services/core/member-checks/member-gate.js';
import { problem, readJsonBody } from '@dorkos/http-kit';
import { readQuery } from '../http/request-query.js';
import { parseUploadForm, UploadLimitError, type UploadForm } from '../http/uploads.js';
import { logger } from '../lib/logger.js';
import { parseOrRefuse, resolveRoomCaller, roomErrorResponse, roomRoute } from './room-route.js';

const router = new Hono<ApiEnv>();

/**
 * POST /:id/repo — give this room files of its own (spec `project-rooms` §3.2).
 *
 * Creates the room's home directory, an empty git repo whose branch is `main`,
 * and a first `ROOM.md` committed as the person who asked. Takes no body:
 * there is nothing to configure, only a thing to do — and an empty POST reads
 * as no body at all, so asking for one would refuse every honest caller (the
 * same reasoning `POST /:id/halt` writes down).
 *
 * **Any member may ask, an agent included** (DOR-3468). A caller presenting a
 * token this machine cannot verify is refused 401 by `resolveCaller` before this
 * handler runs. The `set_up_room_files` tool does the same thing an agent's way.
 *
 * **A room the caller cannot see answers 404**, so an agent probing room ids
 * cannot tell "exists, not yours" from "no such room" (DOR-1429's order, argued
 * on `PATCH /:id`).
 *
 * **Idempotent.** A room that already has files answers 409
 * `room_repo_exists` carrying the binding it already had, so a client that lost
 * the answer to its first call can carry on with the second. That is the one
 * refusal here with a payload, which is why it is not a `RoomError`.
 *
 * With `config.rooms.repo.enabled` off, 409 `ROOM_REPOS_DISABLED` — the
 * install-level fact, checked before the room is looked up.
 */
router.post('/:id/repo', (c) =>
  roomRoute(c, 'POST /:id/repo', async (caller) => {
    const person = caller();
    const roomId = c.req.param('id');
    const result = await getRoomRepoService().enable(roomId, caller.viewer());
    if (!result.created) {
      return problem(c, ROOM_REPO_EXISTS_CODE, {
        detail: 'This room already has files of its own.',
        extensions: { repo: result.repo },
      });
    }
    announceFilesSetUp(getRoomService(), roomId, person.displayName);
    return c.json({ repo: result.repo }, 201);
  })
);

/**
 * GET /:id/files/raw — one picture out of this room's `main`, as its bytes, for
 * the room's file viewer (DOR-4179).
 *
 * Gated identically to `GET /:id/files/content`, and named the same way. Only
 * pictures a browser shows and never runs (`roomImageContentType`): an SVG can
 * carry script, so it is refused 400 `ROOM_FILE_NOT_READABLE` and stays text.
 * Served the way `GET /api/files/raw` serves media: the type from the name,
 * `nosniff` so the bytes are never read as anything else, and a sandbox that
 * keeps them from ever acting as a page.
 */
router.get('/:id/files/raw', (c) =>
  roomRoute(c, 'GET /:id/files/raw', async (caller) => {
    // Caller first, as `rooms.read_file` on the mount: an unverifiable agent
    // token answers 401 before a malformed query answers 400.
    caller();
    const query = parseOrRefuse(c, RoomFileContentQuerySchema, readQuery(c));
    if (query instanceof Response) return query;
    getRoomService().assertCanReadFiles(c.req.param('id'), caller.viewer());
    const image = await getRoomFilesService().readImage(c.req.param('id'), query.path);
    return c.body(new Uint8Array(image.bytes), 200, {
      'Content-Type': image.contentType,
      'Content-Length': String(image.bytes.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      // The same path holds another picture after the next merge, so a cached
      // copy is checked every time rather than trusted.
      'Cache-Control': 'private, no-cache',
    });
  })
);

/**
 * PUT /:id/files/content — a person saving one file (spec §3.10).
 *
 * **The write twin of the read above, and it names its file the same way**: the
 * path rides in the body rather than in the URL, so one repo path means one
 * thing on both verbs and neither end has to encode slashes.
 *
 * **People only.** An agent in a project room has a working copy of its own and
 * `merge_to_room_main` to bring work back through; a second write path into the
 * integration tree would be one-writer undone and a way onto `main` that the
 * merge validation never sees. A member agent is refused 403 `PEOPLE_ONLY` —
 * not a 404, because it is a member of a room it can see and there is nothing
 * left to hide. Membership is still asked first, so a non-member learns nothing.
 *
 * **Optimistic locking, on the FILE.** `baseCommit` is the commit the editor
 * read the file at. The save is refused only if THAT PATH changed since — not
 * because `main` moved, which it does every time anybody merges anything. A
 * refusal is 409 `file_changed` and carries `conflict`: the commit `main` is at
 * now and who last touched the file, which is what the reload / keep-mine
 * choice is drawn from. Nothing is written on that path.
 *
 * Every other refusal is the same one a merge would give, for the same reason:
 * `MAIN_CHECKOUT_DIRTY` while something outside DorkOS has written in the
 * room's own copy, `FILE_TOO_LARGE` and `REPO_CAP_EXCEEDED` against the room's
 * frozen caps. **Only `file_changed` carries a payload** — every other refusal
 * here is the ordinary `{ error, code }`, so a client switches on the code and
 * never on whether a field is there.
 *
 * The 1 MB request body limit is smaller than the default file cap, so a very
 * large save never reaches the room's cap: the JSON body stage refuses it and
 * the error handler answers **413 `request_too_large`**. That used to be a 500 with
 * no code, which told a person nothing about the one thing they could act on.
 */
router.put('/:id/files/content', (c) =>
  roomRoute(c, 'PUT /:id/files/content', async (caller) => {
    // Caller first, for the reason `GET /:id/files` above writes down.
    const actor = fileActor(c, caller.viewer());
    const body = parseOrRefuse(c, RoomFileSaveRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    const outcome = await getRoomFileEditor().save(c.req.param('id'), actor, {
      path: body.path,
      baseCommit: body.baseCommit,
      text: body.text,
    });
    if (outcome.status === 'conflict') {
      return problem(c, ROOM_FILE_CHANGED_CODE, {
        detail: 'Somebody changed this file while you edited it. Nothing was saved.',
        extensions: { conflict: outcome.conflict },
      });
    }
    return c.json(outcome.result);
  })
);

/**
 * Who is changing a room's files, as the file editor needs to know them.
 *
 * `signedIn` is whether a login session made this request — the chain sets
 * `user` only from the session gate, which only runs with login on. It decides
 * whose name the commit carries (spec `agent-home-desk` §7.1): the signed-in
 * person's, or the operator's.
 *
 * @param c - The Hono context, for the session the gate resolved.
 * @param caller - The resolved caller.
 */
function fileActor(c: Context<ApiEnv>, viewer: RoomViewer): RoomFileActor {
  return { viewer, signedIn: c.get('user') !== undefined };
}

/**
 * Answer a file change that lost the race — the same 409 `file_changed` body
 * the save answers, so one client handler covers every operation.
 *
 * @param c - The Hono context.
 * @param conflict - What moved.
 */
function fileConflict(c: Context, conflict: RoomFileConflict): Response {
  return problem(c, ROOM_FILE_CHANGED_CODE, {
    detail: 'Somebody changed these files after you opened them. Nothing changed.',
    extensions: { conflict },
  });
}

/**
 * POST /:id/files — a person uploading files into one folder of the
 * room's files (spec `agent-home-desk` §7.1).
 *
 * Multipart: `files` (at most {@link ROOM_UPLOAD_MAX_FILES}), plus `dir`,
 * `baseCommit` and `replace` (a JSON list of the names this upload may
 * overwrite). **One commit for the whole upload**, authored as the person, and
 * one quiet room entry.
 *
 * **Refused before a byte is read** when the caller may not change this room's
 * files — the same gate, in the same order, as a save. Only then is the body
 * read, with **disk storage** into a staging folder of this request's own
 * under `<dorkHome>/.temp/room-uploads/` (memory storage would hold up to twenty
 * times the room's file cap in RAM), each file capped at the room's own frozen
 * `maxFileBytes`. The staging folder is removed when the request settles,
 * whatever happened. Uploads are bytes: binary files are fine, and nothing that
 * arrives this way can be a symlink.
 */
router.post('/:id/files', async (c) => {
  const roomId = c.req.param('id');
  let stagingDir: string | null = null;
  let viewer: (() => RoomViewer) | undefined;
  // The answer is decided first and SENT last, after the staging folder is
  // gone: a client that sees the response can rely on nothing of its upload
  // being left on disk.
  let reply: () => Response;
  try {
    const resolved = resolveRoomCaller(c);
    viewer = resolved.viewer;
    const actor = fileActor(c, resolved.viewer());
    const editor = getRoomFileEditor();
    const prepared = await editor.prepareUpload(roomId, actor);
    stagingDir = prepared.stagingDir;

    let form: UploadForm | undefined;
    try {
      form = await parseUploadForm(c, {
        field: ROOM_UPLOAD_FILES_FIELD,
        maxCount: ROOM_UPLOAD_MAX_FILES,
        disk: { directory: prepared.stagingDir, filename: () => randomBytes(16).toString('hex') },
        // UTF-8 names: a person's file called `résumé.pdf` is not latin-1.
        paramCharset: 'utf8',
        limits: { fileSize: prepared.maxFileBytes, files: ROOM_UPLOAD_MAX_FILES, fields: 10 },
      });
    } catch (err) {
      throw uploadError(err, prepared.maxFileBytes);
    }
    // A body that is not multipart carries its fields as the JSON stage read them.
    const rawFields = form ? form.fields : (readJsonBody(c) ?? {});
    const files = form?.files ?? [];
    const fields = RoomFileUploadFieldsSchema.safeParse(rawFields);
    if (!fields.success) {
      const refusal = parseOrRefuse(c, RoomFileUploadFieldsSchema, rawFields) as Response;
      reply = () => refusal;
    } else {
      const outcome = await editor.upload(roomId, actor, {
        dir: fields.data.dir,
        baseCommit: fields.data.baseCommit,
        replace: fields.data.replace,
        files: files.map((file) => ({
          name: file.originalname,
          content: { file: file.path!, size: file.size },
        })),
      });
      reply =
        outcome.status === 'conflict'
          ? () => fileConflict(c, outcome.conflict)
          : () => c.json(outcome.result);
    }
  } catch (err) {
    // A person closing the tab mid-upload is not a server fault, and there is
    // nobody left to answer: a note, not an error, and no response.
    if (isAbortedUpload(err)) {
      logger.info('[rooms] an upload was abandoned before it finished', {
        roomId,
        reason: err instanceof Error ? err.message : String(err),
      });
      reply = () => {
        c.env.outgoing.destroy();
        return new Response(null, { headers: RESPONSE_ALREADY_SENT.headers });
      };
    } else {
      const settled = viewer;
      reply = () => roomErrorResponse(c, err, 'POST /:id/files', settled);
    }
  }
  if (stagingDir) await getRoomFileEditor().discardUpload(stagingDir);
  return reply();
});

/**
 * Whether an upload failed because the client went away — the body parser's
 * words for an aborted or closed request (`http/uploads.ts`).
 *
 * @param err - What the upload failed with.
 */
function isAbortedUpload(err: unknown): boolean {
  return (
    err instanceof Error && (err.message === 'Request aborted' || err.message === 'Request closed')
  );
}

/**
 * Turn an upload limit into the room's own refusal.
 *
 * @param err - What the body parser reported.
 * @param maxFileBytes - The room's per-file cap, for the sentence.
 */
function uploadError(err: unknown, maxFileBytes: number): unknown {
  if (!(err instanceof UploadLimitError)) return err;
  if (err.code === 'LIMIT_FILE_SIZE') {
    return new RoomError(
      'FILE_TOO_LARGE',
      `A file in that upload is larger than this room’s limit for one file, ${describeBytes(maxFileBytes)}.`
    );
  }
  if (
    err.code === 'LIMIT_FILE_COUNT' ||
    (err.code === 'LIMIT_UNEXPECTED_FILE' && err.field === ROOM_UPLOAD_FILES_FIELD)
  ) {
    return new RoomError(
      'ROOM_UPLOAD_TOO_MANY_FILES',
      `One upload can carry at most ${ROOM_UPLOAD_MAX_FILES} files.`
    );
  }
  return new RoomError(
    'ROOM_FILE_PATH_INVALID',
    // The parser's own words stay out: they are a library's raw text.
    `That upload couldn’t be read. Send the files as the '${ROOM_UPLOAD_FILES_FIELD}' field.`
  );
}

/**
 * PATCH /:id/files — rename or move one file or folder (spec
 * `agent-home-desk` §7.1).
 *
 * One commit, `Rename <from> to <to>`, authored as the person. Every path under
 * `from` must be unchanged since `baseCommit` (else 409 `file_changed` with the
 * conflict), and `to` must not exist (409 `ROOM_FILE_EXISTS`). Missing folders
 * above `to` are created; a folder segment that differs only in capitals from
 * one the room has is refused, naming the real one.
 */
router.patch('/:id/files', (c) =>
  roomRoute(c, 'PATCH /:id/files', async (caller) => {
    const actor = fileActor(c, caller.viewer());
    const body = parseOrRefuse(c, RoomFileMoveRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    const outcome = await getRoomFileEditor().move(c.req.param('id'), actor, body);
    if (outcome.status === 'conflict') return fileConflict(c, outcome.conflict);
    return c.json(outcome.result);
  })
);

/**
 * DELETE /:id/files?path=&baseCommit= — delete one file or folder (spec
 * `agent-home-desk` §7.1).
 *
 * The path and the lock (`baseCommit`) ride in the query: a DELETE body is one
 * proxies are free to drop. One commit, `Delete <path>`; every
 * path under `path` must be unchanged since `baseCommit`. The room's history
 * keeps what was deleted.
 */
router.delete('/:id/files', (c) =>
  roomRoute(c, 'DELETE /:id/files', async (caller) => {
    const actor = fileActor(c, caller.viewer());
    const body = parseOrRefuse(c, RoomFileDeleteRequestSchema, readQuery(c));
    if (body instanceof Response) return body;
    const outcome = await getRoomFileEditor().remove(c.req.param('id'), actor, body);
    if (outcome.status === 'conflict') return fileConflict(c, outcome.conflict);
    return c.json(outcome.result);
  })
);

/**
 * POST /:id/files/from-attachment — keep a file somebody attached to a message
 * in this room as one of the room's files (spec `agent-home-desk` §7.1).
 *
 * **The attachment must be on a message in THIS room.** Anything else — another
 * room's id, an unposted upload, an id that never existed — is the attachments
 * route's own answer, 404 `ATTACHMENT_NOT_FOUND`, so this route cannot be used to
 * learn about files elsewhere. The write gate is asked first, so a non-member
 * learns nothing either. One commit, `Add <path> from the chat`; a name the
 * folder already holds is 409 `ROOM_FILE_EXISTS`.
 */
router.post('/:id/files/from-attachment', (c) =>
  roomRoute(c, 'POST /:id/files/from-attachment', async (caller) => {
    const roomId = c.req.param('id');
    const notFound = () => problem(c, 'attachment_not_found', { detail: 'No such file.' });
    try {
      const viewer = caller.viewer();
      const body = parseOrRefuse(c, RoomFileFromAttachmentRequestSchema, readJsonBody(c));
      if (body instanceof Response) return body;
      const actor = fileActor(c, viewer);
      const editor = getRoomFileEditor();
      // The write gate before the attachment is looked up: a caller who may not
      // change this room's files learns nothing about its attachments.
      editor.assertCanChange(roomId, actor);

      const row = getAttachmentRowStore().get(roomId, body.attachmentId);
      if (
        !row ||
        row.entryId === null ||
        !getRoomService().canReadAttachment(roomId, viewer, row)
      ) {
        return notFound();
      }
      const stored = await getRoomAttachmentStore().get(
        roomId,
        row.id,
        row.extension,
        'application/octet-stream'
      );
      if (!stored) return notFound();
      const chunks: Buffer[] = [];
      for await (const chunk of stored.stream) chunks.push(Buffer.from(chunk as Buffer));

      const outcome = await editor.saveAttachment(roomId, actor, {
        dir: body.dir,
        name: body.name ?? row.name,
        baseCommit: body.baseCommit,
        bytes: Buffer.concat(chunks),
      });
      if (outcome.status === 'conflict') return fileConflict(c, outcome.conflict);
      return c.json(outcome.result);
    } catch (err) {
      if (err instanceof InvalidRoomAttachmentIdError) return notFound();
      throw err;
    }
  })
);

/**
 * POST /:id/repo/main/repair — deal with changes DorkOS did not make (§3.10).
 *
 * The way out of `MAIN_CHECKOUT_DIRTY`. While the room's own copy holds
 * anything uncommitted, every merge and every save in that room refuses; this
 * is how a person ends that — keep those changes as a commit authored by them,
 * or discard exactly the files they name.
 *
 * **Operator-only** (403 `OPERATOR_ONLY`): it is somebody's unsaved work, and
 * deciding its fate is not an agent's call. A room the caller cannot see
 * answers 404 first, before the operator gate, exactly as `POST /:id/repo`
 * does.
 *
 * A discard names its files and they must be files the room is reporting as
 * changed right now — anything else is 404 `ROOM_FILE_NOT_FOUND`, so a screen
 * drawn ten minutes ago cannot delete something that arrived since.
 */
router.post('/:id/repo/main/repair', (c) =>
  roomRoute(c, 'POST /:id/repo/main/repair', async (caller) => {
    const viewer = caller.viewer();
    const body = parseOrRefuse(c, RoomMainRepairRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return c.json(await getRoomRepoService().repairMainCheckout(c.req.param('id'), viewer, body));
  })
);

/**
 * POST /:id/repo/merge — bring an agent's work into the room's `main`
 * (spec §3.6).
 *
 * The HTTP half of `merge_to_room_main`, over the same service and therefore the
 * same queue, the same refusals and the same one merge entry. It exists because
 * the tool cannot serve the person: spec §5 Q2 puts the OWNER on the list of who
 * may merge, and the owner has no branch of their own — so they name one
 * (`worktree`), which is refused `OPERATOR_ONLY` for anybody else.
 *
 * Every refusal is a 409 except `MERGE_IN_FLIGHT`, which is the canonical 429:
 * the caller waited its turn in the room's merge queue and the room is still
 * busy, so asking again is genuinely the remedy.
 */
router.post('/:id/repo/merge', (c) =>
  roomRoute(c, 'POST /:id/repo/merge', async (caller) => {
    try {
      const viewer = caller.viewer();
      const body = parseOrRefuse(c, MergeRoomRepoRequestSchema, readJsonBody(c));
      if (body instanceof Response) return body;
      const result = await getRoomMergeService().merge(c.req.param('id'), viewer, {
        summary: body.summary,
        ...(body.worktree !== undefined ? { worktree: body.worktree } : {}),
      });
      return c.json(result, 200);
    } catch (err) {
      // A 429 that says "come back" without saying when is a client's own guess
      // about a backoff. The room's merge queue has a real number for it, so it
      // is sent: the wait the NEXT caller would get, rounded up to the second
      // the header is allowed to carry.
      if (err instanceof RoomError && err.code === 'MERGE_IN_FLIGHT') {
        c.header('Retry-After', String(Math.ceil(readRoomRepoConfig().mergeQueueWaitMs / 1000)));
      }
      throw err;
    }
  })
);

export default router;

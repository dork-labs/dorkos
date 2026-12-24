/**
 * What a room's files look like on the wire (spec `project-rooms` §3.9).
 *
 * A project room keeps its files in a git repo DorkOS owns, and this is the
 * read-only view of it: one directory at a time, each entry carrying who last
 * touched it, plus a single file's contents.
 *
 * **Everything here describes a COMMIT, never a working directory.** The server
 * reads `main`'s tip through git's own plumbing, so a half-written edit sitting
 * in the checkout is not something a reader can see, and a `.git` directory is
 * not something a path can reach — it is not in the tree. `commit` on every
 * response says exactly which snapshot was read, which is also what a later
 * write will check itself against.
 *
 * **The bodies are member-written content.** Nothing in a listing or a file is
 * authored by DorkOS, so a client renders it as untrusted text — the same
 * treatment a message body gets — and never as a document with an origin.
 *
 * @module room-files
 */
import { z } from 'zod';
import { ProblemSchema } from './problem.js';

/**
 * What a directory entry IS.
 *
 * A `symlink` is listed rather than followed, and that is the whole reason it
 * is a kind of its own: a link in the tree can name anything, including a path
 * outside the repo, so the reader shows it as a link and refuses to serve what
 * it points at. `submodule` is the same posture for a gitlink — a pointer at
 * another repository, which this API has nothing to say about.
 */
export const RoomFileKindSchema = z.enum(['file', 'dir', 'symlink', 'submodule']);

/** What a directory entry is. See {@link RoomFileKindSchema}. */
export type RoomFileKind = z.infer<typeof RoomFileKindSchema>;

/**
 * The last commit that touched one path — a room's answer to "who changed
 * this, and when".
 *
 * `author` is the name on the commit, which for a room repo is a person's
 * profile name or an agent's, and is member-written text like any other label.
 */
export const RoomFileCommitSchema = z.object({
  /** The full commit sha. */
  sha: z.string(),
  /** The name on the commit. Untrusted text; render it as a label, never as markup. */
  author: z.string(),
  /** When it was authored, ISO 8601 with an offset. */
  at: z.string(),
  /** The commit's subject line. Untrusted text. */
  subject: z.string(),
});

/** The last commit that touched a path. See {@link RoomFileCommitSchema}. */
export type RoomFileCommit = z.infer<typeof RoomFileCommitSchema>;

/** One entry in a room directory listing. */
export const RoomFileEntrySchema = z.object({
  /** The entry's own name, with no directory in it. */
  name: z.string(),
  /**
   * Its path from the repo root, `/`-separated and never leading with one.
   *
   * **Hand this straight back to the content route.** The server never rewrites
   * a path — no trimming, no case folding, no unicode normalisation — so what a
   * listing mints is exactly what a read accepts, and a name that ends in a
   * space stays a name that ends in a space.
   */
  path: z.string(),
  /** What it is. See {@link RoomFileKindSchema}. */
  kind: RoomFileKindSchema,
  /**
   * The blob's size in bytes. `0` for a directory and for a submodule, which
   * have no bytes of their own; a symlink's size is the length of the path it
   * names, which is all a link stores.
   */
  size: z.number().int().nonnegative(),
  /**
   * Who last touched this entry, or `null` when nobody in the searched window
   * did.
   *
   * `null` is an honest "not known here", not "never changed": provenance comes
   * from one bounded walk of the room's history, so an entry untouched for
   * longer than that window answers `null` rather than costing a git process of
   * its own.
   */
  lastCommit: RoomFileCommitSchema.nullable(),
});

/** One entry in a room directory listing. See {@link RoomFileEntrySchema}. */
export type RoomFileEntry = z.infer<typeof RoomFileEntrySchema>;

/** `GET /api/rooms/{id}/files` — the directory to list, defaulting to the root. */
export const RoomFilesQuerySchema = z.object({
  /**
   * The directory, relative to the repo root. Omitted or empty means the root.
   *
   * Refused before git is asked anything: `..`, an absolute path, a backslash,
   * a control character, a doubled slash, and leading or trailing whitespace.
   * The last one is a refusal rather than a repair because a filename may
   * legitimately end in a space, and trimming the REQUEST would answer with a
   * different file's contents. One trailing `/` is fine — `docs/` is `docs`.
   */
  path: z.string().optional(),
});

/** The query `GET /api/rooms/{id}/files` takes. See {@link RoomFilesQuerySchema}. */
export type RoomFilesQuery = z.infer<typeof RoomFilesQuerySchema>;

/** One directory of a room's files. */
export const RoomFileListResponseSchema = z.object({
  /** The directory that was listed, `''` for the repo root. */
  path: z.string(),
  /**
   * The commit this listing was read from, or `null` when the repo has no
   * commits at all.
   */
  commit: z.string().nullable(),
  /**
   * Directories first, then files, each group in code-unit order.
   *
   * Byte order, deliberately not the machine's locale: one room lists the same
   * way on every computer, so a client diffing two listings never sees a
   * phantom move. Every capital therefore sorts ahead of every lowercase.
   */
  entries: z.array(RoomFileEntrySchema),
});

/** One directory of a room's files. See {@link RoomFileListResponseSchema}. */
export type RoomFileListResponse = z.infer<typeof RoomFileListResponseSchema>;

/** `GET /api/rooms/{id}/files/content` — which file to read. */
export const RoomFileContentQuerySchema = z.object({
  /**
   * The file, relative to the repo root. Required — there is no default file.
   *
   * Use a `path` a listing gave you: it is accepted verbatim, and the same
   * refusals the listing route applies apply here.
   */
  path: z.string().min(1),
});

/** The query the content route takes. See {@link RoomFileContentQuerySchema}. */
export type RoomFileContentQuery = z.infer<typeof RoomFileContentQuerySchema>;

/**
 * The pictures `GET /api/rooms/{id}/files/raw` serves, by extension (DOR-4179).
 *
 * Only types a browser shows and never runs. SVG is left out on purpose: it is a
 * document that can carry script, so a room's viewer treats it as text.
 */
const ROOM_IMAGE_CONTENT_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};

/**
 * The content type a room file is served as a picture with, or `null` when it is
 * not one of the pictures the room viewer shows.
 *
 * @param path - The file's path in the room.
 */
export function roomImageContentType(path: string): string | null {
  const dot = path.lastIndexOf('.');
  if (dot < 0 || dot < path.lastIndexOf('/')) return null;
  return ROOM_IMAGE_CONTENT_TYPES[path.slice(dot + 1).toLowerCase()] ?? null;
}

/**
 * How a file was answered.
 *
 * Three outcomes rather than one plus two errors, because "too big to show" and
 * "not text" are facts about the file that a reader should render, not failures
 * of the request. Only `text` carries bytes: a binary file's contents are never
 * decoded into a string, which is what stops a reader treating arbitrary bytes
 * as characters.
 */
export const RoomFileBodySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    /** Always `utf-8`; a file that is not valid UTF-8 answers as `binary`. */
    encoding: z.literal('utf-8'),
    /** The file's contents, exactly as committed. */
    text: z.string(),
  }),
  z.object({
    kind: z.literal('binary'),
  }),
  z.object({
    kind: z.literal('too-large'),
    /** The ceiling that was applied, so the reader can say how far over it is. */
    maxBytes: z.number().int().positive(),
  }),
]);

/** How a file was answered. See {@link RoomFileBodySchema}. */
export type RoomFileBody = z.infer<typeof RoomFileBodySchema>;

/** One file from a room's repo. */
export const RoomFileContentResponseSchema = z.object({
  /** The file's path from the repo root. */
  path: z.string(),
  /** The commit it was read from. */
  commit: z.string(),
  /** Its size in bytes, whether or not the bytes were sent. */
  size: z.number().int().nonnegative(),
  /** Who last touched it, or `null`. See {@link RoomFileEntrySchema}. */
  lastCommit: RoomFileCommitSchema.nullable(),
  /** The contents, or why they are not here. See {@link RoomFileBodySchema}. */
  body: RoomFileBodySchema,
});

/** One file from a room's repo. See {@link RoomFileContentResponseSchema}. */
export type RoomFileContentResponse = z.infer<typeof RoomFileContentResponseSchema>;

/**
 * A commit id as a request carries it: hex only, 7 to 40 characters.
 *
 * **Shaped like a commit id, or refused before it can be one.** The value
 * becomes an ARGUMENT to git, and a string beginning with `-` is an option
 * rather than a commit.
 */
const CommitIdSchema = z.string().regex(/^[0-9a-f]{7,40}$/, 'that is not a commit id');

/**
 * `PUT /api/rooms/{id}/files/content` — a person saving one file (spec
 * `project-rooms` §3.10).
 *
 * One save is one commit, authored as the person who typed it. The whole file
 * is sent, not a patch: the editor holds the text it opened and the text it has
 * now, and a diff computed on the way out is a diff the server would have to
 * trust.
 *
 * **The request body limit applies first, and answers differently.** The server
 * accepts 1 MB of JSON, which is well under a room's own `maxFileBytes` — so a
 * very large save never reaches the room's cap at all. It is refused **413
 * `request_too_large`**, by the request parser rather than by the room, while
 * a save that fits the request and not the room is refused 409
 * `FILE_TOO_LARGE`. Two ceilings, two answers; an editor that means to explain
 * itself has to read both.
 */
export const RoomFileSaveRequestSchema = z.object({
  /**
   * The file, relative to the repo root — the `path` a listing or a read gave
   * you, verbatim.
   *
   * The write refuses everything the read refuses, plus any path that names the
   * repository's own `.git` directory in any of its spellings: a read answers
   * out of a commit, where `.git` cannot appear, while a write lands in a real
   * checkout where it is a real door.
   */
  path: z.string().min(1),
  /**
   * The commit the editor's copy came from — the `commit` on the read that
   * opened it, or `null` when the file is being created in a repo that has no
   * commits yet.
   *
   * This is the whole of the optimistic lock. The server does not ask whether
   * `main` has moved (it moves whenever anybody merges, which has nothing to do
   * with this file); it asks whether THIS PATH changed between `baseCommit` and
   * `main`'s tip. If it did, the save is refused with `file_changed` and
   * nothing is written.
   *
   * **Shaped like a commit id, or refused before it can be one.** The value
   * becomes an ARGUMENT to git, and a string beginning with `-` is an option
   * rather than a commit. Hex only, so nothing else is ever tried.
   */
  baseCommit: CommitIdSchema.nullable(),
  /**
   * The file's whole new contents, as text.
   *
   * Text only: a string carrying a `NUL` is refused rather than committed,
   * because the read path would answer it as `binary` and the person would have
   * saved a file they can no longer open.
   */
  text: z.string(),
});

/** What a save sends. See {@link RoomFileSaveRequestSchema}. */
export type RoomFileSaveRequest = z.infer<typeof RoomFileSaveRequestSchema>;

/** What a completed save answers. */
export const RoomFileSaveResponseSchema = z.object({
  /** The file that was saved, exactly as it was asked for. */
  path: z.string(),
  /**
   * The commit `main` points at now — the new one, or the one that was already
   * there when the save changed nothing.
   *
   * Hand it back as the next save's `baseCommit`, which is what lets somebody
   * keep editing without re-reading the file.
   */
  commit: z.string(),
  /** The saved file's size in bytes. */
  size: z.number().int().nonnegative(),
  /**
   * Whether a commit was actually made.
   *
   * `false` when the text sent was byte-for-byte what the file already held.
   * Saving an unchanged file is a normal thing for a person to do and is not an
   * error, but it is not history either — so nothing is committed and the
   * answer says so.
   */
  committed: z.boolean(),
  /** Who last touched the file after the save. See {@link RoomFileCommitSchema}. */
  lastCommit: RoomFileCommitSchema.nullable(),
});

/** What a completed save answers. See {@link RoomFileSaveResponseSchema}. */
export type RoomFileSaveResponse = z.infer<typeof RoomFileSaveResponseSchema>;

/**
 * The most files one upload may carry (spec `agent-home-desk` §7.1).
 *
 * Twenty, because an upload is one commit and one room entry, and a person
 * dropping more than that at once is moving a project rather than adding files
 * to a room. More is refused `ROOM_UPLOAD_TOO_MANY_FILES`.
 */
export const ROOM_UPLOAD_MAX_FILES = 20;

/** The multipart field an upload's files ride in. */
export const ROOM_UPLOAD_FILES_FIELD = 'files';

/**
 * `POST /api/rooms/{id}/files` — the text fields beside the files.
 *
 * Multipart carries every field as a string, so each one is parsed from its
 * string form here: `baseCommit` empty (or absent) means "I read no commit",
 * and `replace` is a JSON list of the file NAMES the person has agreed to
 * overwrite.
 */
export const RoomFileUploadFieldsSchema = z.object({
  /**
   * The folder to upload into, relative to the repo root; empty for the root.
   * Missing folders are created.
   */
  dir: z.string().default(''),
  /**
   * The commit the person's view of the folder came from. Only the files named
   * in `replace` are locked against it; a new file needs no lock.
   */
  baseCommit: z
    .union([CommitIdSchema, z.literal('')])
    .optional()
    .transform((value) => (value ? value : null)),
  /**
   * The names — not paths — of files this upload may overwrite, as a JSON array.
   *
   * Any upload whose name the folder already holds and that is not listed here
   * is refused `ROOM_FILE_EXISTS`, which is what lets the app ask "replace, or
   * keep both?" instead of overwriting somebody's file.
   */
  replace: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === '') return [] as string[];
      try {
        const parsed: unknown = JSON.parse(value);
        if (Array.isArray(parsed) && parsed.every((name) => typeof name === 'string')) {
          return parsed as string[];
        }
      } catch {
        // Reported below with every other wrong shape.
      }
      ctx.addIssue({ code: 'custom', message: '`replace` must be a JSON list of file names' });
      return z.NEVER;
    }),
});

/** The parsed upload fields. See {@link RoomFileUploadFieldsSchema}. */
export type RoomFileUploadFields = z.infer<typeof RoomFileUploadFieldsSchema>;

/** `PATCH /api/rooms/{id}/files` — rename or move one file or folder. */
export const RoomFileMoveRequestSchema = z.object({
  /** The file or folder to move, as a listing named it. */
  from: z.string().min(1),
  /** Where it goes. Must not exist; missing folders above it are created. */
  to: z.string().min(1),
  /**
   * The commit the person's view came from — required. Every path under `from`
   * must be unchanged since, or the move is refused `file_changed`: a move only
   * makes sense over files the person has seen.
   */
  baseCommit: CommitIdSchema,
});

/** What a move sends. See {@link RoomFileMoveRequestSchema}. */
export type RoomFileMoveRequest = z.infer<typeof RoomFileMoveRequestSchema>;

/** `DELETE /api/rooms/{id}/files` — delete one file or folder. */
export const RoomFileDeleteRequestSchema = z.object({
  /** The file or folder to delete, as a listing named it. */
  path: z.string().min(1),
  /**
   * The commit the person's view came from — required. Every path under
   * `path` must be unchanged since, or the delete is refused `file_changed`:
   * nobody deletes a file they have not seen.
   */
  baseCommit: CommitIdSchema,
});

/** What a delete sends. See {@link RoomFileDeleteRequestSchema}. */
export type RoomFileDeleteRequest = z.infer<typeof RoomFileDeleteRequestSchema>;

/**
 * `POST /api/rooms/{id}/files/from-attachment` — keep a file somebody attached
 * to a message in this room as one of the room's files.
 */
export const RoomFileFromAttachmentRequestSchema = z.object({
  /** The attachment, which must be on a message in THIS room. */
  attachmentId: z.string().min(1),
  /** The folder to save it into; empty for the root. */
  dir: z.string().default(''),
  /** The file name to save it under; the attachment's own name when omitted. */
  name: z.string().min(1).optional(),
  /** The commit the person's view of the folder came from. */
  baseCommit: CommitIdSchema.nullable(),
});

/** What a save-from-the-chat sends. See {@link RoomFileFromAttachmentRequestSchema}. */
export type RoomFileFromAttachmentRequest = z.infer<typeof RoomFileFromAttachmentRequestSchema>;

/**
 * What an upload, a move, a delete and a save-from-the-chat answer.
 *
 * One shape for all four, because each is one commit that touched some paths.
 */
export const RoomFileChangeResponseSchema = z.object({
  /**
   * The commit `main` points at now — the new one, or the one already there
   * when the change turned out to change nothing (an upload identical to the
   * file it replaced). Hand it back as the next change's `baseCommit`.
   */
  commit: z.string(),
  /** Every file path the change wrote or removed, in byte order. */
  paths: z.array(z.string()),
  /** The commit that made the change, or `null` when nothing was committed. */
  lastCommit: RoomFileCommitSchema.nullable(),
});

/** What a file change answers. See {@link RoomFileChangeResponseSchema}. */
export type RoomFileChangeResponse = z.infer<typeof RoomFileChangeResponseSchema>;

/**
 * The code a save is refused with when the file moved under the editor.
 *
 * A constant rather than a string in two places, because it is the one refusal
 * the client must act on rather than only describe: it opens the reload /
 * keep-mine choice, and a typo in either end would silently turn that into a
 * generic error toast.
 */
export const ROOM_FILE_CHANGED_CODE = 'file_changed';

/** What the room knows about a save that lost the race. */
export const RoomFileConflictSchema = z.object({
  /** The file that was being saved. */
  path: z.string(),
  /**
   * The commit `main` points at now.
   *
   * Re-read the file at this commit to see what landed, or send it back as
   * `baseCommit` to overwrite deliberately — which is the "keep mine" half of
   * the choice, and is a decision a person makes rather than one the server
   * makes for them.
   */
  commit: z.string(),
  /**
   * The commit that touched the file after the editor opened it, or `null` when
   * the walk could not attribute it.
   *
   * It is what lets the conflict be described in words a person can act on —
   * who changed it, when, and what they said they were doing.
   */
  lastCommit: RoomFileCommitSchema.nullable(),
});

/** What the room knows about a save that lost the race. See {@link RoomFileConflictSchema}. */
export type RoomFileConflict = z.infer<typeof RoomFileConflictSchema>;

/**
 * The 409 problem document a `file_changed` refusal carries: the problem's own
 * members (`detail` is the sentence to show) and the `conflict` extension.
 */
export const RoomFileConflictResponseSchema = ProblemSchema.extend({
  /** Always {@link ROOM_FILE_CHANGED_CODE}. */
  code: z.literal(ROOM_FILE_CHANGED_CODE),
  /** What changed under the editor. See {@link RoomFileConflictSchema}. */
  conflict: RoomFileConflictSchema,
});

/** The 409 problem a `file_changed` refusal carries. See {@link RoomFileConflictResponseSchema}. */
export type RoomFileConflictResponse = z.infer<typeof RoomFileConflictResponseSchema>;

/**
 * The two copies of one file behind a room's worktree diff — what
 * `GET /api/rooms/{id}/canvas/documents/{documentId}/diff` answers (spec
 * `canvas-agent-seat` §8).
 *
 * **A room route rather than the ordinary file API**, because a member's
 * working copy lives under the DorkOS data directory and the raw file surfaces
 * are confined to the operator's project boundary on purpose. The caller names
 * a room and a DOCUMENT; the tree and the path both come off that row, so there
 * is no directory and no path for a caller to choose.
 */
export const RoomCanvasDiffReviewSchema = z.object({
  /** The file, relative to both trees. */
  path: z.string().describe('The file, relative to both copies.'),
  /**
   * The room's own `main` copy.
   *
   * The empty string for a file the branch ADDS, which is the ordinary case for
   * new work and is not an error: the honest comparison is "nothing, then this".
   */
  base: z.string().describe('The room’s own copy, or the empty string for a file this work adds.'),
  /** The member's working copy, as it is on disk right now. */
  current: z.string().describe('The member’s working copy, as it is on disk right now.'),
  /**
   * SHA-256 of `current` — the fingerprint a later write is conditional on, so
   * a file the agent changed in between comes back a conflict rather than being
   * overwritten.
   */
  currentHash: z.string().describe('SHA-256 of `current`; a write must carry it back.'),
});

/** The two copies of one file behind a room's worktree diff. See {@link RoomCanvasDiffReviewSchema}. */
export type RoomCanvasDiffReview = z.infer<typeof RoomCanvasDiffReviewSchema>;

/**
 * What `PUT /api/rooms/{id}/canvas/documents/{documentId}/diff` answers.
 *
 * **A conflict is control flow, not a failure**, exactly as it is on the
 * session diff: the file moved underneath the review, so the answer carries
 * what it holds now and the screen recomputes instead of clobbering an agent
 * that carried on working.
 */
export const RoomCanvasDiffWriteResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    /** SHA-256 of what was written. */
    hash: z.string(),
  }),
  z.object({
    ok: z.literal(false),
    conflict: z.object({
      /** SHA-256 of what the file holds now. */
      currentHash: z.string(),
      /** What it holds now, so the review can be recomputed against it. */
      currentContent: z.string(),
    }),
  }),
]);

/** What a review write answers. See {@link RoomCanvasDiffWriteResultSchema}. */
export type RoomCanvasDiffWriteResult = z.infer<typeof RoomCanvasDiffWriteResultSchema>;

/** What a review write sends. */
export const RoomCanvasDiffWriteRequestSchema = z.object({
  /** The whole file, as the review leaves it. */
  content: z.string(),
  /** The hash the diff was computed against. */
  expectedHash: z.string().min(1),
});

/** What a review write sends. See {@link RoomCanvasDiffWriteRequestSchema}. */
export type RoomCanvasDiffWriteRequest = z.infer<typeof RoomCanvasDiffWriteRequestSchema>;

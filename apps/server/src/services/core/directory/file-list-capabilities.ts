/**
 * The file browser's two lists as capabilities the mount serves (DOR-4978, ADR
 * 261123-170830), on the paths the app always used:
 *
 * - `files.list`: `GET /api/files`, every file under a folder for the `@`
 *   picker, cut off at the lister's limit (`truncated`).
 * - `files.list_tree`: `GET /api/files/tree`, one level of a folder (or a few,
 *   `depth`) for the file explorer.
 *
 * Neither hand route asked who was calling, so neither is person-only: an agent
 * and a key read them as they could before, now also through `dorkos call`, and
 * an agent gets no MCP tool for them. Every path keeps the hand routes' checks:
 * `cwd` inside the folders DorkOS may use, and the tree's `path` confined to
 * `cwd` by `resolveWithinCwd` (a `..` walk or a symlinked parent is refused).
 * They refuse with the hand routes' codes and sentences (`file-refusals.ts`).
 *
 * @module services/core/directory/file-list-capabilities
 */
import fs from 'node:fs/promises';
import { z } from 'zod';
import {
  FileListQuerySchema,
  FileListResponseSchema,
  FileTreeResponseSchema,
  type FileEntry,
} from '@dorkos/shared/schemas';

import { validateBoundary } from '../../../lib/boundary.js';
import { resolveWithinCwd } from '../../../lib/file-route-guards.js';
import { logger } from '../../../lib/logger.js';
import { CapabilityToolError, defineCapability } from '../capabilities/capability-definition.js';
import { errnoOf, FILE_SENTENCES as S, fileRefusal, pathCheckRefusal } from './file-refusals.js';
import { boundaryToolError } from './path-refusal.js';

/** The lister the lists read: what `files.list` and `files.list_tree` ask of the folder. */
export interface FileLister {
  /** Every file under a folder, cut off at the lister's limit. */
  listFiles(cwd: string): Promise<z.infer<typeof FileListResponseSchema>>;
  /** One level (or `depth` levels) of `baseDir`, paths relative to `cwd`. */
  listTree(baseDir: string, cwd: string, depth: number, showHidden: boolean): Promise<FileEntry[]>;
}

/** Set by the running server; absent, each list answers that it failed. */
let lister: FileLister | undefined;

/**
 * Teach the lists where to list. Handed over rather than imported, so this
 * domain reaches no other code (the import boundary, DOR-4924).
 *
 * @param next - The lister; `undefined` leaves the lists answering that they failed.
 */
export function setFileLister(next: FileLister | undefined): void {
  lister = next;
}

/** The lister, or a fault the list's catch answers as its own failure. */
function listerOf(): FileLister {
  if (!lister) throw new Error('The file lister is not wired.');
  return lister;
}

/** Why the lists have no permission area. */
const AREA_NOTE = 'listing a folder inside the folders DorkOS may use, as the file browser does';

/**
 * The tree's query as the capability takes it: `showHidden` stays the literal
 * `'true'` or `'false'`, because a capability's input must be describable as
 * JSON Schema and a transform is not. Only the literal `'true'` shows hidden
 * entries, as `FileTreeQuerySchema` reads it.
 */
const FileTreeInputSchema = z.object({
  cwd: z.string().min(1).describe('The chat’s working folder.'),
  path: z
    .string()
    .optional()
    .describe('The folder to list, relative to `cwd`; its top by default.'),
  depth: z.coerce
    .number()
    .int()
    .min(1)
    .max(8)
    .optional()
    .describe('How many levels to list; 1 (the default) is the folder’s own entries.'),
  showHidden: z
    .enum(['true', 'false'])
    .optional()
    .describe('`true` also lists dotfiles and entries `.gitignore` hides.'),
});

/** `files.list`: every file under a folder, for the `@` picker. */
export const filesListCapability = defineCapability({
  id: 'files.list',
  title: 'List the files in a folder',
  description:
    'Every file under `cwd`, as paths relative to it, for the `@` file picker. Cut off at the ' +
    'lister’s limit: `truncated` says so, and `total` is how many it found.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: FileListQuerySchema,
  output: FileListResponseSchema,
  httpErrors: {
    403: { description: '`outside_boundary`: `cwd` is outside the folders DorkOS may use' },
    500: { description: '`internal_error`: the files could not be listed' },
  },
  surfaces: { http: { method: 'get', path: '/api/files' } },
  invoke: async (_deps, { cwd }) => {
    try {
      return await listerOf().listFiles(await validateBoundary(cwd));
    } catch (err) {
      const refused = boundaryToolError(err);
      if (refused) throw refused;
      logger.error('[files] GET / failed', { err, cwd });
      throw fileRefusal('FILE_LIST_FAILED', S.listFailed);
    }
  },
});

/** `files.list_tree`: one level of a folder, for the file explorer. */
export const filesListTreeCapability = defineCapability({
  id: 'files.list_tree',
  title: 'List one level of a folder',
  description:
    'The entries of the folder at `path` under `cwd` (its top by default), `depth` levels deep. ' +
    'Dotfiles and entries `.gitignore` hides are left out unless `showHidden` is `true`.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: FileTreeInputSchema,
  output: FileTreeResponseSchema,
  httpErrors: {
    400: {
      description:
        '`invalid_request` (a path with a NUL byte or one that cannot be followed) or ' +
        '`not_a_folder` (the path is a file)',
    },
    403: { description: '`outside_boundary`: the path leaves the working directory' },
    404: { description: '`not_found`: no folder at that path' },
  },
  surfaces: { http: { method: 'get', path: '/api/files/tree' } },
  invoke: async (_deps, { cwd, path: relPath, depth, showHidden }) => {
    let validatedCwd: string;
    let resolved: string;
    try {
      ({ validatedCwd, resolved } = await resolveWithinCwd(cwd, relPath ?? '.'));
    } catch (err) {
      throw pathCheckRefusal(err, 'GET /tree', { cwd, path: relPath });
    }
    try {
      const stat = await fs.stat(resolved);
      if (!stat.isDirectory()) throw fileRefusal('FILE_PATH_IS_FILE', S.fileNotFolder);
      const entries = await listerOf().listTree(
        resolved,
        validatedCwd,
        depth ?? 1,
        showHidden === 'true'
      );
      return { entries };
    } catch (err) {
      if (err instanceof CapabilityToolError) throw err;
      const code = errnoOf(err);
      if (code === 'ENOENT') throw fileRefusal('FILE_FOLDER_MISSING', S.folderMissing);
      if (code === 'ENOTDIR') throw fileRefusal('FILE_PATH_IS_FILE', S.fileNotFolder);
      logger.error('[files] GET /tree failed', { err, resolved });
      throw fileRefusal('FILE_LIST_FAILED', S.treeFailed);
    }
  },
});

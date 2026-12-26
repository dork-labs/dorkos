/**
 * The folder picker as capabilities (ADR 261123-170830): browse the folders
 * inside the boundary (`GET /api/directory`), the default working directory
 * (`GET /api/directory/default`) and making a folder (`POST /api/directory`),
 * served by the capability mount.
 *
 * The two reads are of what the boundary already lets every caller reach, so
 * they sit on the `observe` tier with no permission area, and agents reach them
 * through `dorkos call`. Making a folder changes this computer, so it is a
 * person's only (DOR-4978): behind the person bar on every door, with no MCP
 * surface. A network sign-in is refused it before the mount, by the network level's
 * refused-route list, as on the hand route.
 *
 * @module services/core/directory/directory-capabilities
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { PersonBarCopy } from '@dorkos/shared/capabilities';
import { BrowseDirectoryQuerySchema, BrowseDirectoryResponseSchema } from '@dorkos/shared/schemas';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';
import { AGENT_NAME_REGEX } from '@dorkos/shared/validation';

import {
  getBoundary,
  resolveAgentsRoot,
  rootModePrivateDirectory,
  validateBoundary,
  validateBoundaryOrDorkHome,
} from '../../../lib/boundary.js';
import { logger } from '../../../lib/logger.js';
import { DEFAULT_CWD } from '../../../lib/resolve-root.js';
import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import { pageInOwnOrder } from '../../../lib/paging/keyset-page.js';
import { boundaryToolError } from './path-refusal.js';
import { DIRECTORY_SENTENCES } from './file-refusals.js';

/** The folder, `showHidden`, and the page's `cursor` and `limit`. */
const BrowseDirectoryPageQuerySchema = BrowseDirectoryQuerySchema.extend(PageQuerySchema.shape);

/** A refusal for a folder the system answered with an errno, or `null` for another failure. */
function folderToolError(err: unknown): CapabilityToolError | null {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOENT') {
    return new CapabilityToolError({ error: 'That folder doesn’t exist.', code: 'FOLDER_MISSING' });
  }
  if (code === 'EACCES') {
    return new CapabilityToolError({
      error: 'DorkOS isn’t allowed to read that folder.',
      code: 'FOLDER_NOT_READABLE',
    });
  }
  return null;
}

/** Reading the folder failed for a reason that is not the caller's. */
function unreadable(): CapabilityToolError {
  return new CapabilityToolError({
    error: 'Couldn’t read that folder. Try again.',
    code: 'FOLDER_UNREADABLE',
  });
}

/**
 * The folders in one folder inside the boundary, and the way up when there is
 * one. Hidden folders are left out unless asked for.
 *
 * @param input - The folder (the boundary's root when absent) and `showHidden`.
 */
async function browseDirectory(input: z.infer<typeof BrowseDirectoryPageQuerySchema>) {
  const boundary = getBoundary();
  const targetPath = input.path || boundary;

  let resolved: string;
  try {
    // Widened to validateBoundaryOrDorkHome (not validateBoundary) so browsing
    // {dorkHome}/agents/* resolves under a boundary-scoped install (e.g.
    // DORKOS_BOUNDARY=/workspace in a container), as the session routes do (DOR-437).
    resolved = await validateBoundaryOrDorkHome(targetPath);
  } catch (err: unknown) {
    const refusal = boundaryToolError(err) ?? folderToolError(err);
    if (refusal) throw refusal;
    logger.error('[directory] browse validateBoundary failed', { err, targetPath });
    throw unreadable();
  }

  let dirents: import('fs').Dirent[];
  try {
    dirents = (await fs.readdir(resolved, { withFileTypes: true })) as import('fs').Dirent[];
  } catch (err: unknown) {
    const refusal = folderToolError(err);
    if (refusal) throw refusal;
    if ((err as NodeJS.ErrnoException).code === 'ENOTDIR') {
      throw new CapabilityToolError({
        error: 'That path is a file, not a folder.',
        code: 'PATH_IS_A_FILE',
      });
    }
    logger.error('[directory] browse readdir failed', { err, resolved });
    throw unreadable();
  }

  // Dirents are direct children of the already canonical folder. No child
  // lookups are needed to omit the one private directory before paging.
  const volumeRoot = boundary === path.parse(boundary).root;
  const privateDir = volumeRoot ? await rootModePrivateDirectory() : undefined;
  const entries = dirents
    .filter((d) => d.isDirectory())
    .filter((d) => input.showHidden || !d.name.startsWith('.'))
    .map((d) => ({ name: d.name, path: path.join(resolved, d.name), isDirectory: true }))
    .filter((d) => d.path !== privateDir)
    .sort((a, b) => a.name.localeCompare(b.name));

  // The agents root gets the same "navigate up" treatment as the boundary
  // (DOR-437): an up-button that stays live up to that root and stops there,
  // never one that offers a breadcrumb the next request refuses.
  const agentsRoot = await resolveAgentsRoot();
  const parent = path.dirname(resolved);
  const hasParent =
    parent !== resolved &&
    (volumeRoot
      ? await validateBoundaryOrDorkHome(parent).then(
          () => true,
          () => false
        )
      : parent === boundary ||
        parent.startsWith(boundary + path.sep) ||
        parent === agentsRoot ||
        parent.startsWith(agentsRoot + path.sep));

  // A page at a time, A to Z as the folder always came (DOR-4982). The list is
  // bound to the folder and `showHidden`, so a cursor from another folder is
  // refused; every reader sees the same folders, so it is plain.
  const page = pageInOwnOrder(
    `directory:${input.showHidden}:${resolved}`,
    entries,
    (entry) => entry.name,
    input,
    invalidCursor
  );
  return {
    path: resolved,
    entries: page.items,
    parent: hasParent ? parent : null,
    nextCursor: page.nextCursor,
  };
}

/**
 * `directory.browse`: the folders in one folder inside the boundary.
 *
 * @internal Exported for testing.
 */
export const directoryBrowseCapability = defineCapability({
  id: 'directory.browse',
  title: 'Browse folders',
  description:
    'List the folders inside one folder DorkOS may use, sorted by name, with the folder above ' +
    'when it is still inside. Pass `path` (an absolute folder; the boundary root when left ' +
    'out) and `showHidden` to include folders whose name starts with a dot. Files are not ' +
    'listed. A page at a time: pass `nextCursor` back as `cursor`, with the same `path` and ' +
    '`showHidden`, for the next page; a folder made or removed while paging can repeat or be missed.',
  tier: 'observe',
  area: null,
  areaNote: 'reading folder names inside the boundary',
  input: BrowseDirectoryPageQuerySchema,
  output: BrowseDirectoryResponseSchema.extend({ nextCursor: nextCursorOutput }),
  surfaces: { http: { method: 'get', path: '/api/directory' } },
  invoke: async (_deps, input) => browseDirectory(input),
});

/** `directory.default`: the server's default working directory. */
const directoryDefaultCapability = defineCapability({
  id: 'directory.default',
  title: 'Get the default folder',
  description:
    'The folder new chats start in when none is named: the server’s default working ' +
    'directory, already clamped to the folders DorkOS may use.',
  tier: 'observe',
  area: null,
  areaNote: 'reading one folder path',
  input: z.object({}),
  output: z.object({ path: z.string() }),
  surfaces: { http: { method: 'get', path: '/api/directory/default' } },
  // The CLI-resolved, boundary-validated default (lib/resolve-root.js), not the
  // raw process.cwd(): the two differ whenever the process starts outside the
  // boundary, and routes that enforce it would refuse the raw one.
  invoke: async () => ({ path: DEFAULT_CWD }),
});

/** What the person bar says when it refuses to make a folder. */
const CREATE_BAR = {
  code: 'person_only',
  subject: 'folders',
  agent: 'Nothing was made. Only a person makes a folder here, in DorkOS.',
} as const satisfies PersonBarCopy;

/** A folder-making refusal, from the fixed table (`FILE_TOOL_REFUSALS`). */
function createRefusal(code: string, error: string): CapabilityToolError {
  return new CapabilityToolError({ code, error });
}

/** The folder to make a new one in, and the new folder's name. */
const CreateDirectoryInputSchema = z.object({
  parentPath: z.string().min(1).describe('The folder to make it in, inside the boundary.'),
  folderName: z
    .string()
    .min(1)
    .describe('The new folder’s name: lowercase letters, numbers and hyphens.'),
});

/** Make one folder inside the boundary, as the hand route did: never over an existing one. */
async function createDirectory({
  parentPath,
  folderName,
}: z.infer<typeof CreateDirectoryInputSchema>) {
  if (!AGENT_NAME_REGEX.test(folderName)) {
    throw createRefusal('DIRECTORY_NAME_INVALID', DIRECTORY_SENTENCES.nameInvalid);
  }

  let resolvedParent: string;
  try {
    resolvedParent = await validateBoundary(parentPath);
  } catch (err: unknown) {
    const boundary = boundaryToolError(err);
    if (boundary) throw boundary;
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw createRefusal('DIRECTORY_PARENT_MISSING', DIRECTORY_SENTENCES.parentMissing);
    }
    if (code === 'EACCES') {
      throw createRefusal('FOLDER_NOT_READABLE', 'DorkOS isn’t allowed to read that folder.');
    }
    logger.error('[directory] create validateBoundary failed', { err, parentPath });
    throw createRefusal('DIRECTORY_NOT_MADE', DIRECTORY_SENTENCES.notMade);
  }

  const newDirPath = path.join(resolvedParent, folderName);
  let exists = true;
  try {
    await fs.access(newDirPath);
  } catch {
    // Expected: the folder is not there yet.
    exists = false;
  }
  if (exists) throw createRefusal('DIRECTORY_EXISTS', DIRECTORY_SENTENCES.exists);

  try {
    await fs.mkdir(newDirPath, { recursive: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // A file sits where the parent, or a folder above it, should be.
    if (code === 'ENOTDIR' || code === 'EEXIST') {
      throw createRefusal('DIRECTORY_PARENT_MISSING', DIRECTORY_SENTENCES.parentMissing);
    }
    logger.error('[directory] create mkdir failed', { err, newDirPath });
    throw createRefusal('DIRECTORY_NOT_MADE', DIRECTORY_SENTENCES.notMade);
  }
  return { path: newDirPath };
}

/** `directory.create`: make a folder inside the boundary. A person's only. */
const directoryCreateCapability = defineCapability({
  id: 'directory.create',
  title: 'Make a folder',
  description:
    'Make one folder, named in lowercase letters, numbers and hyphens, inside a folder DorkOS ' +
    'may use. Refused when something with that name is already there. Only a person.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s own folders on this computer; agents are refused',
  input: CreateDirectoryInputSchema,
  output: z.object({ path: z.string().describe('The folder made.') }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/directory',
      success: 201,
      audience: 'person',
      callerBar: 'person',
      personCopy: CREATE_BAR,
    },
  },
  invoke: async (_deps, input) => createDirectory(input),
});

/** The folder picker; on every server, since every server has a boundary. */
export const directoryDomain: CapabilityDomain = {
  name: 'directory',
  capabilities: [directoryBrowseCapability, directoryDefaultCapability, directoryCreateCapability],
};

/**
 * The docs in one space as capabilities (DOR-2982, moved onto the mount in
 * DOR-4978), so the editor can resolve wiki links and fill the `[[` menu:
 *
 * - `documents.list_docs`, `GET /api/documents/index?cwd=<dir>`: every doc
 *   reached from a working directory.
 * - `documents.find_doc`, `GET /api/documents/lookup?cwd=<dir>&target=<typed>&from=<path>`:
 *   one target, looked for beyond the index's limits, for a link the truncated
 *   index could not place.
 *
 * `cwd` is the working directory the canvas already reads files from, checked
 * against the same directory boundary as the files routes through
 * `resolveDocSpace`, so these list nothing the files routes could not. Both are
 * behind the Docs experiment (`http.experiment: 'docs.enabled'`): while it is
 * off, both doors answer the `/api` 404 before the query is read. Every other
 * answer carries `Cache-Control: no-store`, as the hand routes' did.
 *
 * @module services/docs/doors/doc-link-capabilities
 */
import {
  DocIndexQuerySchema,
  DocIndexSchema,
  DocResolveQuerySchema,
  DocResolveSchema,
} from '@dorkos/shared/doc-links';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { BoundaryError } from '../../../lib/boundary.js';
import { logger } from '../../../lib/logger.js';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
  type CapabilityHttpError,
} from '../../core/capabilities/capability-definition.js';
import { DocPathError, resolveDocSpace, type DocSpace } from '../doc-space.js';
import { buildDocIndex, DOC_INDEX_LIMITS } from '../links/doc-index.js';
import { resolveDocTarget, DOC_RESOLVE_LIMITS } from '../links/doc-resolve.js';

/**
 * The tool code for a path the boundary refused, each with the hand route's problem in the
 * mount's table (`routes/capability-refusals.ts`), as `core/directory/path-refusal.ts` names them.
 */
const BOUNDARY_CODES: Readonly<Record<string, string>> = {
  NULL_BYTE: 'PATH_NULL_BYTE',
  OUTSIDE_BOUNDARY: 'PATH_OUTSIDE_BOUNDARY',
};

/** The tool code for a `cwd` that is not an existing folder. */
const FOLDER_MISSING = 'DOCS_FOLDER_MISSING';

/** The tool code for a read that failed for a reason that is not the caller's. */
const UNREADABLE = 'DOCS_UNREADABLE';

/** The refusals both reads document, in the hand routes' words. */
function docErrors(invalid: string, failed: string) {
  return {
    400: {
      description: invalid,
      says: {
        [FOLDER_MISSING]: {
          code: 'invalid_request',
          detail: 'Docs need an existing folder. Pick another one.',
        },
      },
    },
    403: { description: '`outside_boundary`: `cwd` is outside the directory boundary' },
    500: {
      description: failed,
      says: { [UNREADABLE]: { code: 'internal_error', detail: 'Couldn’t list the docs here.' } },
    },
  } as const satisfies Record<number, CapabilityHttpError>;
}

/** Both reads' path options: behind the Docs experiment, and never kept by a cache. */
function docsSurface(path: string): HttpSurface {
  return { method: 'get', path, experiment: 'docs.enabled', noStore: true };
}

/**
 * Run one read over the space `cwd` names, turning a refused or missing folder
 * into its refusal and any other failure into the plain 500.
 *
 * @param route - The path, for the log.
 * @param cwd - The working directory.
 * @param read - The read, over the resolved space.
 */
async function inSpace<T>(
  route: string,
  cwd: string,
  read: (space: DocSpace) => Promise<T>
): Promise<T> {
  try {
    return await read(await resolveDocSpace(cwd));
  } catch (err) {
    if (err instanceof BoundaryError) {
      const code = BOUNDARY_CODES[err.code] ?? 'FOLDER_NOT_READABLE';
      throw new CapabilityToolError({ error: err.message, code });
    }
    if (err instanceof DocPathError) {
      throw new CapabilityToolError({
        error: 'Docs need an existing folder.',
        code: FOLDER_MISSING,
      });
    }
    logger.error(`[docs] GET ${route} failed`, { err, cwd });
    throw new CapabilityToolError({ error: 'Couldn’t list the docs here.', code: UNREADABLE });
  }
}

/** `documents.list_docs`: every doc reached from a working directory. */
const listDocsCapability = defineCapability({
  id: 'documents.list_docs',
  title: 'List the docs in a space',
  description:
    'Every `.md` file under `cwd`, with its path (relative, forward slashes), title ' +
    '(frontmatter `title:`, else the first `# ` heading, else the file name) and slug (the ' +
    'file name without `.md`, lowercased, spaces as `-`), sorted by path. Wiki links and the ' +
    '`[[` menu resolve against it with the rules in `@dorkos/shared/doc-links`. Dot-folders, ' +
    'dependency and build folders and symlinks are skipped. The walk goes breadth first and ' +
    `stops at ${DOC_INDEX_LIMITS.maxDocs} docs, ${DOC_INDEX_LIMITS.maxFolders} folders, ` +
    `${DOC_INDEX_LIMITS.maxDepth} levels deep or ${DOC_INDEX_LIMITS.budgetMs} ms, and then ` +
    'answers `truncated: true`; a target the truncated list cannot place is asked about at ' +
    '`/api/documents/lookup`. `root` is the space folder with symlinks resolved. Part of the ' +
    'Docs experiment (`docs.enabled`).',
  tier: 'observe',
  area: null,
  areaNote: 'reading doc names inside the boundary, as the files routes do',
  input: DocIndexQuerySchema,
  output: DocIndexSchema,
  surfaces: { http: docsSurface('/api/documents/index') },
  httpErrors: docErrors(
    '`invalid_request`: `cwd` is missing, not absolute, or not an existing folder',
    '`internal_error`: the docs could not be listed'
  ),
  invoke: async (_deps, { cwd }) => inSpace('/index', cwd, buildDocIndex),
});

/** `documents.find_doc`: the doc one wiki-link target names, looked for through the whole space. */
const findDocCapability = defineCapability({
  id: 'documents.find_doc',
  title: 'Find the doc a wiki-link target names',
  description:
    'Looks for one target through the whole space, with the same rules as the index, for a ' +
    'link the truncated index could not place. The walk stops at ' +
    `${DOC_RESOLVE_LIMITS.maxDocs} docs, ${DOC_RESOLVE_LIMITS.maxFolders} folders, ` +
    `${DOC_RESOLVE_LIMITS.maxDepth} levels deep or ${DOC_RESOLVE_LIMITS.budgetMs} ms; ` +
    '`complete: false` then says a `null` doc may not be missing. `from` is the linking ' +
    "doc's path, so the nearest of several matches wins. Part of the Docs experiment " +
    '(`docs.enabled`).',
  tier: 'observe',
  area: null,
  areaNote: 'reading doc names inside the boundary, as the files routes do',
  input: DocResolveQuerySchema,
  output: DocResolveSchema,
  surfaces: { http: docsSurface('/api/documents/lookup') },
  httpErrors: docErrors(
    '`invalid_request`: `cwd` or `target` is missing, or `cwd` is not an existing folder',
    '`internal_error`: the docs could not be looked through'
  ),
  invoke: async (_deps, { cwd, target, from }) =>
    inSpace('/lookup', cwd, (space) =>
      resolveDocTarget(space, target, from?.normalize('NFC') ?? null)
    ),
});

/** The docs in a space; on every server, since every server has a boundary. */
export const documentsDomain: CapabilityDomain = {
  name: 'documents',
  capabilities: [listDocsCapability, findDocCapability],
};

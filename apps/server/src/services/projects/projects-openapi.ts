/**
 * OpenAPI entries for the project routes (spec `flow-multiproject` §6.1),
 * projected from the same schemas the routes parse and answer with.
 *
 * @module services/projects/projects-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  ProjectListResponseSchema,
  ProjectResolveQuerySchema,
  ProjectResolveResponseSchema,
} from '@dorkos/shared/project-schemas';
import { PageQuerySchema } from '@dorkos/shared/paging';

import { problemResponse } from '../core/openapi/problem-openapi.js';
import { MAX_LOOKUP_ROOTS } from './project-registry.js';

const error = problemResponse;

/**
 * Register `GET /api/projects` and `GET /api/projects/lookup` on the OpenAPI registry.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerProjectsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/projects',
    tags: ['Projects'],
    summary: 'List the projects this machine knows',
    description:
      'Every git main checkout the server has seen as a session, agent, workspace or install ' +
      'folder whose folder exists right now, sorted by name. A root only an extension reported ' +
      'or a lookup named is not listed until it is seen. A ' +
      'project whose folder is gone is hidden, not forgotten (a drive may be unplugged). Each ' +
      "project's `name` is URL-safe, unique, and never changes once given: the folder's name, or " +
      '`name~parent` when another project already had it. `originRepo` is the `owner/name` of a ' +
      'GitHub `origin` remote, else null. A page at a time: pass `nextCursor` back as `cursor` ' +
      'for the next page. A project seen or hidden while paging can repeat or be missed.',
    request: { query: PageQuerySchema },
    responses: {
      400: error(
        '`invalid_request`: `limit` is out of range, the query has another field, or the cursor ' +
          'was not given by this list'
      ),
      200: {
        description: 'One page of the known projects',
        content: { 'application/json': { schema: ProjectListResponseSchema } },
      },
      500: error('`internal_error`: the projects could not be read'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/projects/lookup',
    operationId: 'projects.find_project',
    tags: ['Projects'],
    summary: 'Name the project a folder belongs to',
    description:
      'The git main checkout `cwd` belongs to: a linked worktree and a subfolder both map to it, ' +
      'and a bare repository is its own project. A folder in no repository answers ' +
      '`{ "project": null }`, including one that only holds several repositories. A lookup never ' +
      'marks a project as seen, so it does not add it to `GET /api/projects`. Both the folder and ' +
      "the repository it belongs to must be inside the server's directory boundary (a worktree " +
      'of an outside repository is refused). Only a person may ask: a caller that names itself ' +
      'an agent, a browser request from another site (a foreign `Origin`, or ' +
      '`Sec-Fetch-Site: cross-site`), or (with login on) a caller without a session cookie is ' +
      'refused. With login off, a local caller that is neither is trusted as the person.' +
      ` The server keeps at most ${MAX_LOOKUP_ROOTS} roots that only a lookup named, and ` +
      'forgets the least recently used one past that.',
    request: { query: ProjectResolveQuerySchema },
    responses: {
      200: {
        description: 'The project, or null',
        content: { 'application/json': { schema: ProjectResolveResponseSchema } },
      },
      400: error('`invalid_request`: `cwd` is missing or empty, or has a NUL byte'),
      403: error(
        "`outside_boundary`: `cwd`, or the repository it belongs to, is outside the server's " +
          'directory boundary; `person_only`: the caller is not a person'
      ),
      500: error('`internal_error`: the project could not be resolved'),
    },
  });
}

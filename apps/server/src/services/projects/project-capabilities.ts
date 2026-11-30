/**
 * The projects this machine knows (spec `flow-multiproject` §6.1), as a
 * capability the mount serves on the path the app always used (DOR-4978):
 * `projects.list`, `GET /api/projects`, a page at a time (DOR-4982).
 *
 * It answers the person, so it is not scoped the way `ctx.projects.list()` is
 * for an extension. The hand route asked nobody who was calling, so an agent
 * and a key read it as before, and an agent gets no MCP tool for it.
 * `GET /api/projects/lookup` stays a hand route (`routes/projects.ts`): it
 * refuses a cross-site browser request (`Sec-Fetch-Site`) before the person
 * bar, which the mount's bar does not read.
 *
 * @module services/projects/project-capabilities
 */
import { PageQuerySchema } from '@dorkos/shared/paging';
import { ProjectListResponseSchema, type ProjectInfo } from '@dorkos/shared/project-schemas';
import type { ProblemCode } from '@dorkos/shared/problem';

import { logger } from '../../lib/logger.js';
import { assertPageCursor, keysetPage, listPosition } from '../../lib/paging/keyset-page.js';
import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';
import { projectRegistry } from './project-registry.js';

/** The sentence a failed read answers, as the hand route said it. */
const LIST_FAILED = 'Couldn’t list projects. Try again.';

/** The list's tool code, with the hand route's problem code and sentence. */
export const PROJECT_TOOL_REFUSALS: Readonly<
  Record<string, { readonly code: ProblemCode; readonly detail: string }>
> = {
  PROJECTS_LIST_FAILED: { code: 'internal_error', detail: LIST_FAILED },
};

/** The list's name, bound into its cursors. Every reader sees the same projects. */
const LIST = 'projects';

/** `projects.list`: every known project whose folder exists, by name. */
const projectsListCapability = defineCapability({
  id: 'projects.list',
  title: 'List the projects this machine knows',
  description:
    'Every git main checkout the server has seen as a session, agent, workspace or install ' +
    'folder whose folder exists right now, sorted by name. A root only an extension reported ' +
    'or a lookup named is not listed until it is seen. A ' +
    'project whose folder is gone is hidden, not forgotten (a drive may be unplugged). Each ' +
    "project's `name` is URL-safe, unique, and never changes once given: the folder's name, or " +
    '`name~parent` when another project already had it. `originRepo` is the `owner/name` of a ' +
    'GitHub `origin` remote, else null. A page at a time: pass `nextCursor` back as `cursor` ' +
    'for the next page. A project seen or hidden while paging can repeat or be missed.',
  tier: 'observe',
  area: null,
  areaNote: 'reading which projects this computer knows, as the app’s project list does',
  input: PageQuerySchema.strict(),
  output: ProjectListResponseSchema,
  httpErrors: { 500: { description: '`internal_error`: the projects could not be read' } },
  surfaces: { http: { method: 'get', path: '/api/projects' } },
  invoke: async (_deps, query) => {
    // The cursor is checked before the list is read, as the hand route did.
    assertPageCursor(LIST, query.cursor, invalidCursor);
    let rows: { project: ProjectInfo; index: number }[];
    try {
      rows = (await projectRegistry.list()).map((project, index) => ({ project, index }));
    } catch (err) {
      logger.error('[projects] GET / failed', { err });
      throw new CapabilityToolError({ code: 'PROJECTS_LIST_FAILED', error: LIST_FAILED });
    }
    // In the order the list always came, A to Z by name: the key is each project's place in it.
    const page = keysetPage(
      LIST,
      rows,
      ({ project, index }) => [listPosition(index), project.root],
      query,
      invalidCursor
    );
    return { projects: page.items.map(({ project }) => project), nextCursor: page.nextCursor };
  },
});

/** The project list; on every server, as the hand route was. */
export const projectsDomain: CapabilityDomain = {
  name: 'projects',
  capabilities: [projectsListCapability],
};
